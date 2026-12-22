// scbundle builds a SentinelCore release: the container images, a signed release manifest, an
// offline update file per platform, and the installers for Windows, macOS and Linux.
//
//	scbundle keygen                      make the release signing key (once)
//	scbundle build [flags]               build a release into release/<version>/
//	scbundle verify FILE.scbundle        check an offline update file
//
// Typical local build (this computer's platform only, images kept in the local Docker):
//
//	go run ./cmd/scbundle build
//
// Publishing build (what the GitHub workflow runs):
//
//	go run ./cmd/scbundle build --push --platforms linux/amd64,linux/arm64 --prefix ghcr.io/OWNER/
package main

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"sentinelcore/packaging/internal/docker"
	"sentinelcore/packaging/internal/release"
)

func main() {
	if len(os.Args) < 2 {
		usage()
	}
	var err error
	switch os.Args[1] {
	case "keygen":
		err = keygen(os.Args[2:])
	case "build":
		err = build(os.Args[2:])
	case "verify":
		err = verify(os.Args[2:])
	default:
		usage()
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "scbundle:", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: scbundle keygen | build [flags] | verify FILE.scbundle")
	os.Exit(2)
}

func defaultKeyPath() string {
	dir, _ := os.UserConfigDir()
	return filepath.Join(dir, "sentinelcore", "release.key")
}

// repoRoot is the SentinelCore checkout (the parent of packaging/).
func repoRoot() (string, error) {
	dir, _ := os.Getwd()
	for d := dir; ; d = filepath.Dir(d) {
		if _, err := os.Stat(filepath.Join(d, "packaging", "go.mod")); err == nil {
			return d, nil
		}
		if filepath.Dir(d) == d {
			return "", errors.New("run scbundle inside the SentinelCore repository")
		}
	}
}

func keygen(args []string) error {
	fs := flag.NewFlagSet("keygen", flag.ExitOnError)
	out := fs.String("out", defaultKeyPath(), "where to write the private key")
	_ = fs.Parse(args)
	if _, err := os.Stat(*out); err == nil {
		return fmt.Errorf("%s already exists; releases signed with it would stop verifying if it were replaced", *out)
	}
	pub, priv, err := release.GenerateKey()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(*out), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(*out, []byte(priv+"\n"), 0o600); err != nil {
		return err
	}
	root, err := repoRoot()
	if err == nil {
		_ = os.WriteFile(filepath.Join(root, "packaging", "release.pub"), []byte(pub+"\n"), 0o644)
	}
	fmt.Printf("Private key: %s\n  Keep it secret and backed up. For the GitHub workflow, store its contents as the\n  repository secret SC_RELEASE_KEY.\nPublic key (also written to packaging/release.pub):\n  %s\n", *out, pub)
	return nil
}

func verify(args []string) error {
	fs := flag.NewFlagSet("verify", flag.ExitOnError)
	pub := fs.String("public-key", "", "public key (default: packaging/release.pub)")
	_ = fs.Parse(args)
	if fs.NArg() != 1 {
		return errors.New("give the .scbundle file to check")
	}
	key := *pub
	if key == "" {
		root, err := repoRoot()
		if err != nil {
			return err
		}
		data, err := os.ReadFile(filepath.Join(root, "packaging", "release.pub"))
		if err != nil {
			return err
		}
		key = strings.TrimSpace(string(data))
	}
	b, err := release.OpenBundle(fs.Arg(0), key)
	if err != nil {
		return err
	}
	if err := b.VerifyImages(nil); err != nil {
		return err
	}
	fmt.Printf("OK: SentinelCore %s for %s, signed, images intact\n", b.Manifest.Version, b.Platform)
	return nil
}

// ---- build ----

type buildOpts struct {
	root, version, prefix, repo, out, notesFile string
	platforms                                   []string
	push, offline, installers                   bool
	publicKey                                   string
}

var githubRe = regexp.MustCompile(`github\.com[:/]([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$`)

// githubRepo reads owner/name from the origin remote. The remote's URL is never printed: it may
// contain a token.
func githubRepo(root string) string {
	if r := os.Getenv("GITHUB_REPOSITORY"); r != "" {
		return r
	}
	out, err := exec.Command("git", "-C", root, "remote", "get-url", "origin").Output()
	if err != nil {
		return ""
	}
	m := githubRe.FindStringSubmatch(strings.TrimSpace(string(out)))
	if m == nil {
		return ""
	}
	return m[1] + "/" + m[2]
}

func build(args []string) error {
	root, err := repoRoot()
	if err != nil {
		return err
	}
	fs := flag.NewFlagSet("build", flag.ExitOnError)
	version := fs.String("version", "", "release version (default: the VERSION file)")
	platforms := fs.String("platforms", "", "comma-separated, e.g. linux/amd64,linux/arm64 (default: this computer's Docker)")
	prefix := fs.String("prefix", "", "image name prefix, e.g. ghcr.io/owner/ (default: none, or ghcr.io/<owner>/ with --push)")
	repo := fs.String("repo", "", "GitHub repository releases are published to, owner/name (default: from git)")
	push := fs.Bool("push", false, "push the images to the registry (needs docker login and a buildx builder)")
	offline := fs.Bool("offline", true, "make offline update files")
	installers := fs.Bool("installers", true, "build the installers")
	keyPath := fs.String("key", defaultKeyPath(), "release signing key (or set SC_RELEASE_KEY)")
	notes := fs.String("notes", "CHANGELOG.md", "release notes: the section for this version is used")
	out := fs.String("out", "", "output folder (default: release/<version>)")
	_ = fs.Parse(args)

	o := buildOpts{root: root, push: *push, offline: *offline, installers: *installers, notesFile: filepath.Join(root, *notes)}
	o.version = *version
	if o.version == "" {
		data, err := os.ReadFile(filepath.Join(root, "VERSION"))
		if err != nil {
			return errors.New("no --version and no VERSION file")
		}
		o.version = strings.TrimSpace(string(data))
	}
	if _, err := release.ParseVersion(o.version); err != nil {
		return err
	}
	o.version = strings.TrimPrefix(o.version, "v")
	o.repo = *repo
	if o.repo == "" {
		o.repo = githubRepo(root)
	}
	o.prefix = *prefix
	if o.prefix == "" && o.push {
		if o.repo == "" {
			return errors.New("--push needs --prefix or a GitHub remote")
		}
		o.prefix = "ghcr.io/" + strings.ToLower(strings.SplitN(o.repo, "/", 2)[0]) + "/"
	}
	if o.prefix != "" && !strings.HasSuffix(o.prefix, "/") {
		o.prefix += "/"
	}
	key, err := release.LoadPrivateKey(*keyPath)
	if err != nil {
		return err
	}
	o.publicKey = release.PublicKeyOf(key)
	if pubFile, err := os.ReadFile(filepath.Join(root, "packaging", "release.pub")); err == nil && strings.TrimSpace(string(pubFile)) != o.publicKey {
		return errors.New("the signing key doesn't match packaging/release.pub")
	}
	o.out = *out
	if o.out == "" {
		o.out = filepath.Join(root, "release", o.version)
	}

	cli, err := docker.Find()
	if err != nil {
		return err
	}
	ctx := context.Background()
	native, err := cli.Run(ctx, "info", "--format", "{{.OSType}}/{{.Architecture}}")
	if err != nil {
		return fmt.Errorf("docker isn't running: %w", err)
	}
	native = map[string]string{"linux/x86_64": "linux/amd64", "linux/aarch64": "linux/arm64"}[native]
	if *platforms == "" {
		o.platforms = []string{native}
	} else {
		o.platforms = strings.Split(*platforms, ",")
	}
	if !o.push && (len(o.platforms) != 1 || o.platforms[0] != native) {
		return fmt.Errorf("without --push only this computer's platform (%s) can be built into the local Docker", native)
	}
	if err := os.MkdirAll(o.out, 0o755); err != nil {
		return err
	}

	start := time.Now()
	step("SentinelCore %s for %s (images: %s)", o.version, strings.Join(o.platforms, ", "), orLocal(o.prefix))
	work, err := os.MkdirTemp("", "scbundle-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)

	images, err := buildImages(ctx, cli, o, work)
	if err != nil {
		return err
	}
	m := &release.Manifest{
		Schema: release.Schema, Version: o.version, ReleasedAt: time.Now().UTC().Truncate(time.Second),
		Notes: releaseNotes(o.notesFile, o.version), ImagePrefix: o.prefix, Images: images, Platforms: o.platforms,
		Offline: map[string]release.Offline{},
	}
	archives := map[string]string{}
	if o.offline {
		for _, p := range o.platforms {
			path, info, err := saveImages(ctx, cli, o, m, p, work)
			if err != nil {
				return err
			}
			archives[p] = path
			m.Offline[p] = info
		}
	}
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	sig := release.Sign(key, raw)
	if err := os.WriteFile(filepath.Join(o.out, "release.json"), raw, 0o644); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(o.out, "release.json.sig"), sig, 0o644); err != nil {
		return err
	}
	for p, archive := range archives {
		name := release.BundleName(o.version, p)
		step("Offline update file %s", name)
		if err := release.WriteBundle(filepath.Join(o.out, name), raw, sig, p, archive); err != nil {
			return err
		}
	}
	if o.installers {
		if err := buildInstallers(o); err != nil {
			return err
		}
	}
	if err := writeChecksums(o.out); err != nil {
		return err
	}
	step("Done in %s: %s", time.Since(start).Round(time.Second), o.out)
	entries, _ := os.ReadDir(o.out)
	for _, e := range entries {
		info, _ := e.Info()
		fmt.Printf("  %-56s %10s\n", e.Name(), humanSize(info.Size()))
	}
	return nil
}

func orLocal(prefix string) string {
	if prefix == "" {
		return "local only"
	}
	return prefix
}

func step(format string, args ...any) {
	fmt.Printf("\n\033[33m==>\033[0m "+format+"\n", args...)
}

func humanSize(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.2f GB", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	}
	return fmt.Sprintf("%.1f KB", float64(n)/1024)
}

// releaseNotes takes the "## <version>" section of the changelog.
func releaseNotes(path, version string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	var out []string
	in := false
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "## ") {
			if in {
				break
			}
			head := strings.TrimSpace(strings.TrimPrefix(line, "## "))
			in = head == version || strings.HasPrefix(head, version+" ") || strings.HasPrefix(head, "v"+version)
			continue
		}
		if in {
			out = append(out, line)
		}
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

func ldflags(o buildOpts) string {
	pkg := "sentinelcore/packaging/internal/release"
	return strings.Join([]string{"-s", "-w",
		"-X", pkg + ".Version=" + o.version,
		"-X", pkg + ".PublicKey=" + o.publicKey,
		"-X", pkg + ".ImagePrefix=" + o.prefix,
		"-X", pkg + ".Repo=" + o.repo}, " ")
}

func goBuild(o buildOpts, goos, goarch, pkg, out string) error {
	cmd := exec.Command("go", "build", "-trimpath", "-ldflags", ldflags(o), "-o", out, pkg)
	cmd.Dir = filepath.Join(o.root, "packaging")
	cmd.Env = append(os.Environ(), "GOOS="+goos, "GOARCH="+goarch, "CGO_ENABLED=0")
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	return cmd.Run()
}

type imageSpec struct {
	service, dockerfile, context string
	args, contexts               map[string]string
}

func buildImages(ctx context.Context, cli docker.CLI, o buildOpts, work string) (map[string]release.Image, error) {
	managerCtx := filepath.Join(work, "manager")
	if err := os.MkdirAll(managerCtx, 0o755); err != nil {
		return nil, err
	}
	for _, p := range o.platforms {
		arch := strings.TrimPrefix(p, "linux/")
		step("Updater program for %s", p)
		if err := goBuild(o, "linux", arch, "./cmd/scmanager", filepath.Join(managerCtx, "scmanager-linux-"+arch)); err != nil {
			return nil, err
		}
	}
	r := o.root
	specs := []imageSpec{
		{service: "postgres", dockerfile: "packaging/docker/postgres.Dockerfile", context: "packaging/docker"},
		{service: "mediamtx", dockerfile: "packaging/docker/mediamtx.Dockerfile", context: "."},
		{service: "server", dockerfile: "apps/server/Dockerfile", context: "."},
		{service: "web", dockerfile: "apps/web/Dockerfile", context: ".", args: map[string]string{
			"API_INTERNAL_URL": "http://server:4000", "MEDIAMTX_INTERNAL_URL": "http://mediamtx:8889"}},
		{service: "ai", dockerfile: "services/ai/Dockerfile", context: "services/ai", contexts: map[string]string{"models": "data/models"}},
		{service: "manager", dockerfile: "packaging/docker/manager.Dockerfile", context: managerCtx},
	}
	images := map[string]release.Image{}
	for _, s := range specs {
		ref := release.ImageRef(o.prefix, s.service, o.version)
		step("Image %s", ref)
		args := []string{"buildx", "build", "--platform", strings.Join(o.platforms, ","), "--tag", ref,
			"--file", abs(r, s.dockerfile), "--build-arg", "SENTINELCORE_VERSION=" + o.version,
			"--label", "org.opencontainers.image.source=https://github.com/" + o.repo,
			"--provenance=false"}
		keys := make([]string, 0, len(s.args))
		for k := range s.args {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			args = append(args, "--build-arg", k+"="+s.args[k])
		}
		for name, dir := range s.contexts {
			args = append(args, "--build-context", name+"="+abs(r, dir))
		}
		if o.push {
			args = append(args, "--push")
		} else {
			args = append(args, "--load")
		}
		args = append(args, abs(r, s.context))
		if err := cli.Stream(ctx, nil, func(l string) { fmt.Println("   ", l) }, args...); err != nil {
			return nil, err
		}
		img := release.Image{Tag: o.version}
		if o.push {
			out, err := cli.Run(ctx, "buildx", "imagetools", "inspect", ref, "--format", "{{json .Manifest}}")
			if err != nil {
				return nil, err
			}
			var desc struct {
				Digest string `json:"digest"`
			}
			if err := json.Unmarshal([]byte(out), &desc); err != nil || !strings.HasPrefix(desc.Digest, "sha256:") {
				return nil, fmt.Errorf("couldn't read the pushed digest of %s", ref)
			}
			img.Digest = desc.Digest
		}
		images[s.service] = img
	}
	return images, nil
}

func abs(root, p string) string {
	if filepath.IsAbs(p) {
		return p
	}
	return filepath.Join(root, p)
}

// saveImages writes every image for one platform into a gzipped archive and returns its checksum.
func saveImages(ctx context.Context, cli docker.CLI, o buildOpts, m *release.Manifest, platform, work string) (string, release.Offline, error) {
	step("Image archive for %s", platform)
	var refs []string
	for _, s := range release.Services {
		ref := m.ImageRef(s)
		if o.push {
			// Pushed images are multi-platform; fetch this platform's into the local store to save it.
			if _, err := cli.Run(ctx, "pull", "--quiet", "--platform", platform, ref); err != nil {
				return "", release.Offline{}, err
			}
		}
		refs = append(refs, ref)
	}
	name := release.ImagesEntry(platform)
	path := filepath.Join(work, name)
	f, err := os.Create(path)
	if err != nil {
		return "", release.Offline{}, err
	}
	defer f.Close()
	h := sha256.New()
	counter := &countWriter{}
	gz, _ := gzip.NewWriterLevel(io.MultiWriter(f, h, counter), gzip.BestSpeed)
	if err := cli.RunOut(ctx, gz, nil, append([]string{"save"}, refs...)...); err != nil {
		return "", release.Offline{}, err
	}
	if err := gz.Close(); err != nil {
		return "", release.Offline{}, err
	}
	fmt.Printf("    %s, %s\n", name, humanSize(counter.n))
	return path, release.Offline{File: name, SHA256: hex.EncodeToString(h.Sum(nil)), Size: counter.n}, nil
}

type countWriter struct{ n int64 }

func (c *countWriter) Write(p []byte) (int, error) { c.n += int64(len(p)); return len(p), nil }

// ---- installers ----

type target struct{ goos, goarch, name string }

func buildInstallers(o buildOpts) error {
	v := o.version
	targets := []target{
		{"windows", "amd64", "SentinelCore-Setup-" + v + "-windows-x64.exe"},
		{"windows", "arm64", "SentinelCore-Setup-" + v + "-windows-arm64.exe"},
		{"darwin", "arm64", "SentinelCore-Setup-" + v + "-macos-apple-silicon.zip"},
		{"darwin", "amd64", "SentinelCore-Setup-" + v + "-macos-intel.zip"},
		{"linux", "amd64", "sentinelcore-setup-" + v + "-linux-x64"},
		{"linux", "arm64", "sentinelcore-setup-" + v + "-linux-arm64"},
	}
	for _, t := range targets {
		step("Installer %s", t.name)
		out := filepath.Join(o.out, t.name)
		if t.goos == "darwin" {
			bin := filepath.Join(os.TempDir(), "sc-setup-"+t.goarch)
			if err := goBuild(o, t.goos, t.goarch, "./cmd/sentinelcore-installer", bin); err != nil {
				return err
			}
			err := macApp(o, bin, out)
			os.Remove(bin)
			if err != nil {
				return err
			}
			continue
		}
		if err := goBuild(o, t.goos, t.goarch, "./cmd/sentinelcore-installer", out); err != nil {
			return err
		}
	}
	// The one-line installer for servers, pointed at this repository's releases.
	script, err := os.ReadFile(filepath.Join(o.root, "packaging", "install.sh"))
	if err != nil {
		return err
	}
	script = bytes.ReplaceAll(script, []byte("__REPO__"), []byte(o.repo))
	return os.WriteFile(filepath.Join(o.out, "install.sh"), script, 0o755)
}

// macApp wraps the installer in "SentinelCore Setup.app", so it opens with a double-click.
func macApp(o buildOpts, bin, out string) error {
	exe, err := os.ReadFile(bin)
	if err != nil {
		return err
	}
	icon, err := os.ReadFile(filepath.Join(o.root, "apps", "web", "public", "icons", "icon-512.png"))
	if err != nil {
		return err
	}
	plist := `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>SentinelCore Setup</string>
  <key>CFBundleDisplayName</key><string>SentinelCore Setup</string>
  <key>CFBundleIdentifier</key><string>io.sentinelcore.setup</string>
  <key>CFBundleExecutable</key><string>SentinelCore Setup</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>` + o.version + `</string>
  <key>CFBundleVersion</key><string>` + o.version + `</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`
	f, err := os.Create(out)
	if err != nil {
		return err
	}
	defer f.Close()
	zw := zip.NewWriter(f)
	add := func(name string, mode os.FileMode, data []byte) error {
		h := &zip.FileHeader{Name: name, Method: zip.Deflate, Modified: time.Now()}
		h.SetMode(mode)
		w, err := zw.CreateHeader(h)
		if err != nil {
			return err
		}
		_, err = w.Write(data)
		return err
	}
	app := "SentinelCore Setup.app/Contents/"
	for _, e := range []struct {
		name string
		mode os.FileMode
		data []byte
	}{
		{app + "Info.plist", 0o644, []byte(plist)},
		{app + "MacOS/SentinelCore Setup", 0o755, exe},
		{app + "Resources/icon.icns", 0o644, icns(icon)},
	} {
		if err := add(e.name, e.mode, e.data); err != nil {
			return err
		}
	}
	return zw.Close()
}

// icns makes a macOS icon file holding one 512x512 PNG.
func icns(png []byte) []byte {
	var b bytes.Buffer
	b.WriteString("icns")
	_ = binary.Write(&b, binary.BigEndian, uint32(8+8+len(png)))
	b.WriteString("ic09")
	_ = binary.Write(&b, binary.BigEndian, uint32(8+len(png)))
	b.Write(png)
	return b.Bytes()
}

func writeChecksums(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var lines []string
	for _, e := range entries {
		if e.IsDir() || e.Name() == "SHA256SUMS" {
			continue
		}
		f, err := os.Open(filepath.Join(dir, e.Name()))
		if err != nil {
			return err
		}
		h := sha256.New()
		_, err = io.Copy(h, f)
		f.Close()
		if err != nil {
			return err
		}
		lines = append(lines, hex.EncodeToString(h.Sum(nil))+"  "+e.Name())
	}
	return os.WriteFile(filepath.Join(dir, "SHA256SUMS"), []byte(strings.Join(lines, "\n")+"\n"), 0o644)
}
