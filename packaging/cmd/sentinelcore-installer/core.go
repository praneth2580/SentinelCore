package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"sentinelcore/packaging/internal/docker"
	"sentinelcore/packaging/internal/release"
	"sentinelcore/packaging/internal/stack"
)

// Installer does the work behind both the setup page and the terminal wizard.
type Installer struct {
	Docker  docker.CLI
	Found   bool
	Project string
}

func NewInstaller(project string) *Installer {
	cli, err := docker.Find()
	return &Installer{Docker: cli, Found: err == nil, Project: project}
}

// Progress is one update from a running operation.
type Progress struct {
	Line    string       `json:"line,omitempty"`
	Message string       `json:"message,omitempty"`
	Steps   []stack.Step `json:"steps,omitempty"`
	Percent int          `json:"percent,omitempty"`
}

type Reporter func(Progress)

func (r Reporter) line(format string, args ...any) { r(Progress{Line: fmt.Sprintf(format, args...)}) }

// ---- checks ----

type Check struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	OK     bool   `json:"ok"`
	Warn   bool   `json:"warn,omitempty"`
	Detail string `json:"detail,omitempty"`
	Fix    string `json:"fix,omitempty"`
	Link   string `json:"link,omitempty"`
}

type Ports struct {
	Web    int `json:"web"`
	RTSP   int `json:"rtsp"`
	WebRTC int `json:"webrtc"`
}

func dockerInstallHelp() (string, string) {
	switch runtime.GOOS {
	case "windows":
		return "Install Docker Desktop for Windows, start it once, then check again.", "https://docs.docker.com/desktop/setup/install/windows-install/"
	case "darwin":
		return "Install Docker Desktop for Mac (or OrbStack), start it once, then check again.", "https://docs.docker.com/desktop/setup/install/mac-install/"
	}
	return "Install Docker Engine: curl -fsSL https://get.docker.com | sudo sh   then: sudo usermod -aG docker $USER   and sign out and back in.",
		"https://docs.docker.com/engine/install/"
}

// Checks reports whether this computer can run SentinelCore. Platform is "linux/amd64" or similar
// when Docker answered.
func (in *Installer) Checks(ctx context.Context, ports *Ports) (checks []Check, platform string) {
	fix, link := dockerInstallHelp()
	if !in.Found {
		return []Check{{ID: "docker", Label: "Docker is installed", Detail: "Docker wasn't found on this computer.", Fix: fix, Link: link}}, ""
	}
	checks = append(checks, Check{ID: "docker", Label: "Docker is installed", OK: true})

	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	out, err := in.Docker.Run(ctx, "info", "--format", "{{.OSType}}/{{.Architecture}}|{{.MemTotal}}|{{.ServerVersion}}")
	if err != nil {
		c := Check{ID: "daemon", Label: "Docker is running", Detail: "Docker didn't answer."}
		switch {
		case strings.Contains(out, "permission denied"):
			c.Detail = "You don't have permission to use Docker."
			c.Fix = "Run: sudo usermod -aG docker $USER   then sign out and back in (or run this installer with sudo)."
		case runtime.GOOS == "linux":
			c.Fix = "Start it: sudo systemctl enable --now docker"
		default:
			c.Fix = "Start Docker Desktop and wait until it says it's running, then check again."
		}
		return append(checks, c), ""
	}
	parts := strings.Split(out, "|")
	osArch := parts[0]
	checks = append(checks, Check{ID: "daemon", Label: "Docker is running", OK: true, Detail: "Version " + valueAt(parts, 2)})

	platform = normalisePlatform(osArch)
	switch platform {
	case "linux/amd64", "linux/arm64":
		checks = append(checks, Check{ID: "platform", Label: "This computer is supported", OK: true, Detail: platformName(platform)})
	case "":
		checks = append(checks, Check{ID: "platform", Label: "This computer is supported", Detail: "Docker reports " + osArch + ".",
			Fix: "Docker Desktop must use Linux containers: right-click its icon and choose Switch to Linux containers."})
	default:
		checks = append(checks, Check{ID: "platform", Label: "This computer is supported", Detail: "Docker reports " + osArch + ".",
			Fix: "SentinelCore runs on 64-bit Intel/AMD and 64-bit ARM (such as a Raspberry Pi 4 or 5 with a 64-bit system)."})
	}

	if v, err := in.Docker.Run(ctx, "compose", "version", "--short"); err != nil || !composeRecentEnough(v) {
		checks = append(checks, Check{ID: "compose", Label: "Docker Compose 2.20 or newer", Detail: strings.TrimSpace("Found " + v),
			Fix: "Update Docker (Docker Desktop includes Compose; on Linux install the docker-compose-plugin package)."})
	} else {
		checks = append(checks, Check{ID: "compose", Label: "Docker Compose 2.20 or newer", OK: true, Detail: "Version " + v})
	}

	if mem, _ := strconv.ParseInt(valueAt(parts, 1), 10, 64); mem > 0 && mem < 2<<30 {
		checks = append(checks, Check{ID: "memory", Label: "Enough memory", OK: true, Warn: true,
			Detail: fmt.Sprintf("Docker can use %.1f GB. 4 GB or more is recommended, especially with several cameras.", float64(mem)/(1<<30))})
	}

	if ports != nil {
		for _, p := range []struct {
			name string
			port int
			udp  bool
		}{{"the portal", ports.Web, false}, {"camera streams (RTSP)", ports.RTSP, false}, {"live video (WebRTC)", ports.WebRTC, true}} {
			c := Check{ID: "port-" + strconv.Itoa(p.port), Label: fmt.Sprintf("Port %d is free, for %s", p.port, p.name), OK: portFree(p.port, p.udp)}
			if !c.OK {
				c.Detail = "Another program is using it."
				c.Fix = "Choose a different port in the settings."
			}
			checks = append(checks, c)
		}
	}
	return checks, platform
}

func valueAt(parts []string, i int) string {
	if i < len(parts) {
		return parts[i]
	}
	return ""
}

func normalisePlatform(osArch string) string {
	switch osArch {
	case "linux/x86_64", "linux/amd64":
		return "linux/amd64"
	case "linux/aarch64", "linux/arm64":
		return "linux/arm64"
	}
	if strings.HasPrefix(osArch, "linux/") {
		return osArch
	}
	return ""
}

func platformName(p string) string {
	if p == "linux/arm64" {
		return "64-bit ARM"
	}
	return "64-bit Intel/AMD"
}

var composeVersionRe = regexp.MustCompile(`(\d+)\.(\d+)`)

func composeRecentEnough(v string) bool {
	m := composeVersionRe.FindStringSubmatch(v)
	if m == nil {
		return false
	}
	major, _ := strconv.Atoi(m[1])
	minor, _ := strconv.Atoi(m[2])
	return major > 2 || major == 2 && minor >= 20
}

func portFree(port int, udp bool) bool {
	if udp {
		c, err := net.ListenPacket("udp", fmt.Sprintf(":%d", port))
		if err != nil {
			return false
		}
		c.Close()
		return true
	}
	l, err := net.Listen("tcp", fmt.Sprintf(":%d", port))
	if err != nil {
		return false
	}
	l.Close()
	return true
}

// DefaultPorts picks the usual ports, or the next free ones.
func DefaultPorts() Ports {
	pick := func(start int, udp bool) int {
		for p := start; p < start+50; p++ {
			if portFree(p, udp) {
				return p
			}
		}
		return start
	}
	return Ports{Web: pick(3000, false), RTSP: pick(8554, false), WebRTC: pick(8189, true)}
}

// ---- the existing installation ----

type Existing struct {
	Version string `json:"version"`
	Running bool   `json:"running"`
	WebPort int    `json:"web_port"`
	Manager string `json:"-"`
}

// FindExisting looks for an installation with this name. Nil when there's none.
func (in *Installer) FindExisting(ctx context.Context) *Existing {
	if !in.Found {
		return nil
	}
	if _, err := in.Docker.Run(ctx, "volume", "inspect", in.Project+"_config"); err != nil {
		return nil
	}
	ex := &Existing{}
	out, _ := in.Docker.Run(ctx, "ps", "--all", "--filter", "label=com.docker.compose.project="+in.Project,
		"--format", `{{.Label "com.docker.compose.service"}}|{{.Image}}|{{.State}}|{{.Ports}}`)
	for _, line := range strings.Split(out, "\n") {
		f := strings.Split(line, "|")
		if len(f) < 4 {
			continue
		}
		switch f[0] {
		case "updater":
			ex.Manager = f[1]
			if i := strings.LastIndex(f[1], ":"); i > 0 {
				ex.Version = f[1][i+1:]
			}
		case "web":
			ex.Running = f[2] == "running"
			if m := regexp.MustCompile(`:(\d+)->3000/tcp`).FindStringSubmatch(f[3]); m != nil {
				ex.WebPort, _ = strconv.Atoi(m[1])
			}
		}
	}
	if ex.Manager == "" {
		// Containers were removed ("uninstall, keep data"); the settings and data are still here.
		ex.Version = in.versionFromConfig(ctx)
		if ex.Version == "" {
			// An empty config volume left by an install that never finished: nothing to keep.
			return nil
		}
		if ex.Version != "" {
			ex.Manager = release.ImageRef(release.ImagePrefix, "manager", ex.Version)
			if !in.Docker.ImageExists(ctx, ex.Manager) {
				ex.Manager = ""
			}
		}
	}
	return ex
}

// versionFromConfig reads SENTINELCORE_VERSION from the config volume with any local manager image.
func (in *Installer) versionFromConfig(ctx context.Context) string {
	out, err := in.Docker.Run(ctx, "images", "--format", "{{.Repository}}:{{.Tag}}")
	if err != nil {
		return ""
	}
	for _, ref := range strings.Fields(out) {
		if strings.Contains(ref, "sentinelcore-manager:") {
			env, err := in.Docker.Run(ctx, "run", "--rm", "--entrypoint", "cat", "--volume", in.Project+"_config:/config:ro", ref, "/config/.env")
			if err != nil {
				continue
			}
			for _, line := range strings.Split(env, "\n") {
				if v, ok := strings.CutPrefix(line, "SENTINELCORE_VERSION="); ok {
					return strings.TrimSpace(v)
				}
			}
		}
	}
	return ""
}

// ---- images ----

// Source says where a release comes from: an offline update file, or GitHub.
type Source struct {
	Kind string `json:"kind"` // "file" or "online"
	Path string `json:"path,omitempty"`
}

type prepared struct {
	manifest       *release.Manifest
	raw, signature []byte
}

// prepare puts a release's images on this computer and checks them against the signed manifest.
func (in *Installer) prepare(ctx context.Context, src Source, platform string, report Reporter) (*prepared, error) {
	if src.Kind == "file" {
		report(Progress{Message: "Checking the offline file"})
		b, err := release.OpenBundle(src.Path, "")
		if err != nil {
			return nil, err
		}
		if b.Platform != platform {
			return nil, fmt.Errorf("this file is for %s; this computer needs the %s file", platformName(b.Platform), platformName(platform))
		}
		last := -1
		if err := b.VerifyImages(func(done, total int64) {
			if pct := int(done * 100 / total); pct != last && pct%5 == 0 {
				last = pct
				report(Progress{Message: "Checking the offline file", Percent: pct})
			}
		}); err != nil {
			return nil, err
		}
		report(Progress{Message: "Loading SentinelCore " + b.Manifest.Version + " into Docker", Percent: -1})
		images, _, err := b.Images()
		if err != nil {
			return nil, err
		}
		defer images.Close()
		if err := in.Docker.Stream(ctx, images, func(l string) { report.line("%s", l) }, "load"); err != nil {
			return nil, err
		}
		return &prepared{b.Manifest, b.Raw, b.Signature}, nil
	}

	if release.Repo == "" {
		return nil, errors.New("this installer wasn't built with a download address; use an offline file")
	}
	report(Progress{Message: "Looking up SentinelCore " + release.Version})
	m, raw, sig, err := release.FetchManifest(ctx, release.ManifestURL(release.Repo, release.Version), "")
	if err != nil {
		return nil, err
	}
	if !m.Online() {
		return nil, errors.New("this release can only be installed from its offline file")
	}
	for i, svc := range release.Services {
		ref := m.ImageRef(svc)
		report(Progress{Message: fmt.Sprintf("Downloading SentinelCore (%d of %d)", i+1, len(release.Services)), Percent: i * 100 / len(release.Services)})
		if err := in.Docker.Stream(ctx, nil, func(l string) { report.line("%s", l) }, "pull", ref); err != nil {
			return nil, err
		}
		want := ref[:strings.LastIndex(ref, ":")] + "@" + m.Images[svc].Digest
		ok := false
		for _, d := range in.Docker.RepoDigests(ctx, ref) {
			ok = ok || d == want
		}
		if !ok {
			_, _ = in.Docker.Run(ctx, "rmi", ref)
			return nil, fmt.Errorf("the downloaded %s image doesn't match the signed release", svc)
		}
	}
	return &prepared{m, raw, sig}, nil
}

// hostSocket is the Docker socket's path as containers should mount it.
func (in *Installer) hostSocket(ctx context.Context) string {
	if runtime.GOOS != "linux" {
		// Docker Desktop, OrbStack and Colima all provide this path inside their Linux VM.
		return "/var/run/docker.sock"
	}
	host := os.Getenv("DOCKER_HOST")
	if host == "" {
		host, _ = in.Docker.Run(ctx, "context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
	}
	if p, ok := strings.CutPrefix(strings.TrimSpace(host), "unix://"); ok && p != "" {
		return p
	}
	return "/var/run/docker.sock"
}

// runManager runs a one-off manager container and relays its progress.
func (in *Installer) runManager(ctx context.Context, image string, stdin io.Reader, report Reporter, args ...string) error {
	run := []string{"run", "--rm", "--interactive",
		"--volume", in.hostSocket(ctx) + ":/var/run/docker.sock",
		"--volume", in.Project + "_config:/config",
		"--volume", in.Project + "_updater:/data",
		"--env", "SC_PROJECT=" + in.Project,
		image}
	var lastErr string
	pr, pw := io.Pipe()
	go func() {
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		for sc.Scan() {
			var p struct {
				Progress
				Error string `json:"error"`
			}
			if json.Unmarshal(sc.Bytes(), &p) != nil {
				report.line("%s", sc.Text())
				continue
			}
			if p.Error != "" {
				lastErr = p.Error
			}
			if p.Line != "" || p.Message != "" || p.Steps != nil {
				report(p.Progress)
			}
		}
		io.Copy(io.Discard, pr)
	}()
	err := in.Docker.RunOut(ctx, pw, stdin, append(run, args...)...)
	pw.Close()
	time.Sleep(50 * time.Millisecond)
	if lastErr != "" {
		return errors.New(lastErr)
	}
	return err
}

// ---- operations ----

type InstallRequest struct {
	AdminUsername string `json:"admin_username"`
	AdminPassword string `json:"admin_password"`
	Ports         Ports  `json:"ports"`
	TimeZone      string `json:"time_zone"`
	Source        Source `json:"source"`
}

// Install sets up SentinelCore and returns the portal's address.
func (in *Installer) Install(ctx context.Context, req InstallRequest, report Reporter) (string, error) {
	checks, platform := in.Checks(ctx, &req.Ports)
	for _, c := range checks {
		if !c.OK {
			return "", fmt.Errorf("%s: %s %s", c.Label, c.Detail, c.Fix)
		}
	}
	if in.FindExisting(ctx) != nil {
		return "", errors.New("SentinelCore is already installed on this computer")
	}
	set := stack.Settings{Project: in.Project, WebPort: req.Ports.Web, RTSPPort: req.Ports.RTSP, WebRTCPort: req.Ports.WebRTC,
		AdminUsername: req.AdminUsername, AdminPassword: req.AdminPassword, TimeZone: req.TimeZone, MediaHosts: strings.Join(LANAddresses(), ","),
		DockerSock: in.hostSocket(ctx), Version: "0.0.0"}
	if err := set.Validate(); err != nil {
		return "", err
	}
	p, err := in.prepare(ctx, req.Source, platform, report)
	if err != nil {
		return "", err
	}
	set.Version, set.ImagePrefix = p.manifest.Version, p.manifest.ImagePrefix

	report(Progress{Message: "Starting SentinelCore", Percent: -1})
	for _, v := range []string{"_config", "_updater"} {
		if _, err := in.Docker.Run(ctx, "volume", "create", "--label", "sentinelcore.project="+in.Project, in.Project+v); err != nil {
			return "", err
		}
	}
	body, _ := json.Marshal(set)
	manager := p.manifest.ImageRef("manager")
	if err := in.runManager(ctx, manager, strings.NewReader(string(body)), report, "install"); err != nil {
		// Leave nothing half-made behind, so setup can simply be run again.
		report(Progress{Message: "Undoing the unfinished install", Percent: -1})
		_ = in.runManager(context.Background(), manager, nil, func(Progress) {}, "uninstall", "--remove-data")
		for _, v := range []string{"_config", "_updater"} {
			_, _ = in.Docker.Run(context.Background(), "volume", "rm", in.Project+v)
		}
		return "", err
	}
	in.keepRelease(ctx, manager, p)
	url := fmt.Sprintf("http://localhost:%d", req.Ports.Web)
	if err := CreateShortcut(url); err != nil {
		report.line("Couldn't add a shortcut: %v", err)
	}
	return url, nil
}

// keepRelease stores the manifest with the updater, so the portal knows the release's notes.
func (in *Installer) keepRelease(ctx context.Context, manager string, p *prepared) {
	body, _ := json.Marshal(map[string]string{"manifest": string(p.raw), "signature": string(p.signature)})
	_ = in.runManager(ctx, manager, strings.NewReader(string(body)), func(Progress) {}, "save-release")
}

// Update moves an existing installation to the release in src.
func (in *Installer) Update(ctx context.Context, src Source, report Reporter) error {
	ex := in.FindExisting(ctx)
	if ex == nil {
		return errors.New("SentinelCore isn't installed")
	}
	_, platform := in.Checks(ctx, nil)
	if platform == "" {
		return errors.New("docker isn't running")
	}
	p, err := in.prepare(ctx, src, platform, report)
	if err != nil {
		return err
	}
	if release.Compare(p.manifest.Version, ex.Version) <= 0 {
		return fmt.Errorf("version %s is already installed; this is %s", ex.Version, p.manifest.Version)
	}
	manager := p.manifest.ImageRef("manager")
	in.keepRelease(ctx, manager, p)
	report(Progress{Message: "Updating to " + p.manifest.Version, Percent: -1})
	return in.runManager(ctx, manager, nil, report, "apply", "--to", p.manifest.Version, "--source", src.Kind)
}

func (in *Installer) Restart(ctx context.Context, report Reporter) error {
	ex := in.FindExisting(ctx)
	if ex == nil || ex.Manager == "" {
		return errors.New("SentinelCore isn't installed, or its images were removed; install it again")
	}
	return in.runManager(ctx, ex.Manager, nil, report, "restart")
}

// Uninstall removes SentinelCore. Without removeData, recordings, pictures, the database and the
// settings stay, and running the installer again brings everything back.
func (in *Installer) Uninstall(ctx context.Context, removeData bool, report Reporter) error {
	ex := in.FindExisting(ctx)
	if ex == nil {
		return errors.New("SentinelCore isn't installed")
	}
	if ex.Manager != "" {
		args := []string{"uninstall"}
		if removeData {
			args = append(args, "--remove-data")
		}
		if err := in.runManager(ctx, ex.Manager, nil, report, args...); err != nil {
			return err
		}
	}
	if removeData {
		for _, v := range []string{"_config", "_updater"} {
			if _, err := in.Docker.Run(ctx, "volume", "rm", in.Project+v); err != nil {
				report.line("%v", err)
			}
		}
		out, _ := in.Docker.Run(ctx, "images", "--format", "{{.Repository}}:{{.Tag}}")
		for _, ref := range strings.Fields(out) {
			if strings.Contains(ref, "sentinelcore-") && in.ownImage(ref) {
				_, _ = in.Docker.Run(ctx, "rmi", ref)
			}
		}
		report.line("Removed SentinelCore's images and data")
	}
	RemoveShortcut()
	return nil
}

func (in *Installer) ownImage(ref string) bool {
	// Only release tags: a development build ("latest") shares the names and must survive.
	if _, err := release.ParseVersion(ref[strings.LastIndex(ref, ":")+1:]); err != nil {
		return false
	}
	for _, svc := range release.Services {
		if strings.Contains(ref, release.ImagePrefix+"sentinelcore-"+svc+":") {
			return true
		}
	}
	return false
}

// LANAddresses lists this computer's IPv4 addresses that other devices may use to reach it
// (home network, Tailscale), so live video can be sent from them.
func LANAddresses() []string {
	var out []string
	ifaces, _ := net.Interfaces()
	for _, iface := range ifaces {
		name := strings.ToLower(iface.Name)
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		skip := false
		for _, p := range []string{"docker", "br-", "veth", "virbr", "vethernet", "vmnet", "vboxnet", "utun", "llw", "awdl", "cni", "flannel"} {
			if strings.HasPrefix(name, p) {
				skip = true
			}
		}
		if skip {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, a := range addrs {
			ipnet, ok := a.(*net.IPNet)
			if !ok || ipnet.IP.To4() == nil || ipnet.IP.IsLinkLocalUnicast() {
				continue
			}
			out = append(out, ipnet.IP.String())
		}
	}
	return out
}

// FindBundles lists offline update files next to the installer and in the current folder.
func FindBundles() []string {
	dirs := []string{"."}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		dirs = append(dirs, dir)
		// Inside a macOS app: look next to the app.
		if i := strings.Index(dir, ".app/Contents/MacOS"); i > 0 {
			dirs = append(dirs, filepath.Dir(dir[:i+4]))
		}
	}
	if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, filepath.Join(home, "Downloads"))
	}
	seen := map[string]bool{}
	var out []string
	for _, d := range dirs {
		matches, _ := filepath.Glob(filepath.Join(d, "sentinelcore-*"+release.BundleExt))
		for _, m := range matches {
			abs, _ := filepath.Abs(m)
			if !seen[abs] {
				seen[abs] = true
				out = append(out, abs)
			}
		}
	}
	return out
}

// HostTimeZone is this computer's IANA time zone, or "" if unknown (Windows).
func HostTimeZone() string {
	if tz := os.Getenv("TZ"); tz != "" && !strings.HasPrefix(tz, ":") {
		return tz
	}
	if data, err := os.ReadFile("/etc/timezone"); err == nil {
		return strings.TrimSpace(string(data))
	}
	if target, err := os.Readlink("/etc/localtime"); err == nil {
		if i := strings.Index(target, "zoneinfo/"); i >= 0 {
			return target[i+len("zoneinfo/"):]
		}
	}
	return ""
}
