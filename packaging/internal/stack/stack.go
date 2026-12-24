// Package stack installs, updates, rolls back and removes a SentinelCore installation. It runs in
// the manager container, which has the Docker socket, the config volume at /config and its own
// volume at /data, so every path it uses is a Linux path whatever the host computer runs.
package stack

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"sentinelcore/packaging/internal/docker"
	"sentinelcore/packaging/internal/release"
)

//go:embed compose.yml
var ComposeFile []byte

// AppServices are restarted by an update; the updater itself is replaced last.
var AppServices = []string{"postgres", "mediamtx", "server", "web", "ai"}

const (
	healthTimeout = 4 * time.Minute
	keepBackups   = 5
)

type Stack struct {
	Docker    docker.CLI
	Project   string
	ConfigDir string
	DataDir   string
}

func New(cli docker.CLI, project string) *Stack {
	return &Stack{Docker: cli, Project: project, ConfigDir: "/config", DataDir: "/data"}
}

func (s *Stack) composePath() string { return filepath.Join(s.ConfigDir, "docker-compose.yml") }
func (s *Stack) envPath() string     { return filepath.Join(s.ConfigDir, ".env") }

func (s *Stack) composeArgs(args ...string) []string {
	return append([]string{"compose", "--project-name", s.Project, "--project-directory", s.ConfigDir,
		"-f", s.composePath(), "--env-file", s.envPath()}, args...)
}

func (s *Stack) compose(ctx context.Context, args ...string) (string, error) {
	return s.Docker.Run(ctx, s.composeArgs(args...)...)
}

func (s *Stack) composeStream(ctx context.Context, log func(string), args ...string) error {
	return s.Docker.Stream(ctx, nil, log, s.composeArgs(args...)...)
}

func (s *Stack) Installed() bool {
	_, err := os.Stat(s.composePath())
	return err == nil
}

func (s *Stack) Env() (*Env, error) { return ReadEnv(s.envPath()) }

func (s *Stack) CurrentVersion() string {
	env, err := s.Env()
	if err != nil {
		return ""
	}
	return env.Get("SENTINELCORE_VERSION")
}

// ---- health ----

type psEntry struct {
	Service string `json:"Service"`
	State   string `json:"State"`
	Health  string `json:"Health"`
}

func parsePS(out string) []psEntry {
	out = strings.TrimSpace(out)
	var list []psEntry
	if strings.HasPrefix(out, "[") {
		_ = json.Unmarshal([]byte(out), &list)
		return list
	}
	// Newer Compose prints one JSON object per line.
	for _, line := range strings.Split(out, "\n") {
		var e psEntry
		if json.Unmarshal([]byte(line), &e) == nil && e.Service != "" {
			list = append(list, e)
		}
	}
	return list
}

var serviceNames = map[string]string{
	"postgres": "The database", "mediamtx": "The video server", "server": "The backend",
	"web": "The portal", "ai": "The AI engine", "updater": "The updater",
}

// healthProblem returns "" when SentinelCore is up and running the given version, or what isn't yet.
func (s *Stack) healthProblem(ctx context.Context, version string) string {
	out, err := s.compose(ctx, "ps", "--all", "--format", "json")
	if err != nil {
		return "Docker didn't list the containers: " + err.Error()
	}
	running := map[string]psEntry{}
	for _, e := range parsePS(out) {
		running[e.Service] = e
	}
	for _, svc := range AppServices {
		e, ok := running[svc]
		name := serviceNames[svc]
		switch {
		case !ok:
			return name + " hasn't started"
		case e.State == "restarting":
			return name + " keeps restarting"
		case e.State != "running":
			return name + " is " + e.State
		case e.Health == "unhealthy":
			return name + " reports a problem"
		case e.Health == "starting":
			return name + " is starting"
		}
	}
	body, err := s.compose(ctx, "exec", "-T", "server", "wget", "-qO-", "http://127.0.0.1:4000/health")
	if err != nil {
		return "The backend isn't answering yet"
	}
	var health struct {
		Status  string `json:"status"`
		Version string `json:"version"`
	}
	if json.Unmarshal([]byte(body), &health) != nil || health.Status != "ok" {
		return "The backend can't reach the database"
	}
	if version != "" && health.Version != version {
		return fmt.Sprintf("The backend is running version %s, not %s", health.Version, version)
	}
	if _, err := s.compose(ctx, "exec", "-T", "web", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:3000/login"); err != nil {
		return "The portal isn't answering yet"
	}
	return ""
}

// WaitHealthy waits until everything runs and the backend reports the expected version.
func (s *Stack) WaitHealthy(ctx context.Context, version string, timeout time.Duration, log func(string)) error {
	deadline := time.Now().Add(timeout)
	last := ""
	for {
		problem := s.healthProblem(ctx, version)
		if problem == "" {
			return nil
		}
		if problem != last {
			log(problem)
			last = problem
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("SentinelCore didn't start properly within %s: %s", humanDuration(timeout), strings.ToLower(problem[:1])+problem[1:])
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(3 * time.Second):
		}
	}
}

func (s *Stack) waitDatabase(ctx context.Context, env *Env) error {
	for i := 0; i < 60; i++ {
		if _, err := s.compose(ctx, "exec", "-T", "postgres", "pg_isready", "-U", env.Get("POSTGRES_USER"), "-d", "postgres"); err == nil {
			return nil
		}
		time.Sleep(2 * time.Second)
	}
	return errors.New("the database didn't start")
}

// ---- database backups ----

func (s *Stack) backupDir() string { return filepath.Join(s.DataDir, "backups") }

// Backup dumps the database to /data/backups and keeps the newest few.
func (s *Stack) Backup(ctx context.Context, label string) (string, error) {
	env, err := s.Env()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(s.backupDir(), 0o700); err != nil {
		return "", err
	}
	path := filepath.Join(s.backupDir(), time.Now().UTC().Format("20060102-150405")+"-"+label+".dump")
	f, err := os.OpenFile(path+".part", os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return "", err
	}
	err = s.Docker.RunOut(ctx, f, nil, s.composeArgs("exec", "-T", "postgres", "pg_dump", "-U", env.Get("POSTGRES_USER"),
		"-d", env.Get("POSTGRES_DB"), "--format=custom")...)
	f.Close()
	if err != nil {
		os.Remove(path + ".part")
		return "", fmt.Errorf("backing up the database: %w", err)
	}
	if err := os.Rename(path+".part", path); err != nil {
		return "", err
	}
	s.pruneBackups()
	return path, nil
}

type Backup struct {
	Name string    `json:"name"`
	Size int64     `json:"size"`
	At   time.Time `json:"at"`
}

func (s *Stack) Backups() []Backup {
	files, _ := filepath.Glob(filepath.Join(s.backupDir(), "*.dump"))
	var out []Backup
	for _, f := range files {
		if info, err := os.Stat(f); err == nil {
			out = append(out, Backup{Name: filepath.Base(f), Size: info.Size(), At: info.ModTime().UTC()})
		}
	}
	sort.Slice(out, func(a, b int) bool { return out[a].Name > out[b].Name })
	return out
}

func (s *Stack) pruneBackups() {
	for i, b := range s.Backups() {
		if i >= keepBackups {
			os.Remove(filepath.Join(s.backupDir(), b.Name))
		}
	}
}

// Restore replaces the database with a backup. The backend must be stopped.
func (s *Stack) Restore(ctx context.Context, path string, env *Env) error {
	user, db := env.Get("POSTGRES_USER"), env.Get("POSTGRES_DB")
	if _, err := s.compose(ctx, "exec", "-T", "postgres", "psql", "-U", user, "-d", "postgres", "-v", "ON_ERROR_STOP=1",
		"-c", fmt.Sprintf(`DROP DATABASE IF EXISTS "%s" WITH (FORCE)`, db),
		"-c", fmt.Sprintf(`CREATE DATABASE "%s" OWNER "%s"`, db, user)); err != nil {
		return fmt.Errorf("emptying the database: %w", err)
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := s.Docker.RunOut(ctx, io.Discard, f, s.composeArgs("exec", "-T", "postgres", "pg_restore", "-U", user, "-d", db,
		"--no-owner", "--exit-on-error", "--single-transaction")...); err != nil {
		return fmt.Errorf("restoring the database: %w", err)
	}
	return nil
}

// ---- install ----

func InstallSteps() []Step {
	return []Step{
		{ID: "start", Label: "Start SentinelCore"},
		{ID: "verify", Label: "Check that it answers"},
		{ID: "account", Label: "Set up your Administrator account"},
	}
}

// Install writes the configuration and starts SentinelCore for the first time.
func (s *Stack) Install(ctx context.Context, set Settings, job *Job) error {
	if err := set.Validate(); err != nil {
		return err
	}
	if s.Installed() {
		return errors.New("SentinelCore is already installed here")
	}
	env, err := NewEnv(set)
	if err != nil {
		return err
	}
	if err := os.WriteFile(s.composePath(), ComposeFile, 0o644); err != nil {
		return err
	}
	if err := env.Write(s.envPath()); err != nil {
		return err
	}

	job.Begin("start", "Starting SentinelCore")
	if err := s.composeStream(ctx, job.Logf, "up", "--detach", "--remove-orphans", "--pull", "never"); err != nil {
		return err
	}
	job.Begin("verify", "Waiting for SentinelCore to answer")
	if err := s.WaitHealthy(ctx, set.Version, healthTimeout, job.Logf); err != nil {
		return err
	}

	job.Begin("account", "Checking your Administrator account")
	count, err := s.compose(ctx, "exec", "-T", "postgres", "psql", "-U", env.Get("POSTGRES_USER"), "-d", env.Get("POSTGRES_DB"), "-tA",
		"-c", fmt.Sprintf("SELECT count(*) FROM users WHERE username = '%s' AND NOT disabled", set.AdminUsername))
	if err != nil || strings.TrimSpace(count) != "1" {
		return errors.New("the Administrator account wasn't created; see the backend's log")
	}
	// The password was only needed to create the account; don't leave it in the settings file.
	_ = env.Set("ADMIN_PASSWORD_B64", "")
	if err := env.Write(s.envPath()); err != nil {
		return err
	}
	if _, err := s.compose(ctx, "up", "--detach", "--pull", "never", "server"); err != nil {
		return err
	}
	return s.WaitHealthy(ctx, set.Version, healthTimeout, job.Logf)
}

// ---- update ----

func UpdateSteps() []Step {
	return []Step{
		{ID: "backup", Label: "Back up the database"},
		{ID: "switch", Label: "Switch to the new version"},
		{ID: "verify", Label: "Check that it works"},
		{ID: "finish", Label: "Finish"},
	}
}

// Apply updates the installation to the given release. The release's images must already be
// on this computer (pulled and checked, or loaded from a checked offline file). If the new version
// doesn't come up, the old one and its database are put back.
func (s *Stack) Apply(ctx context.Context, job *Job, m *release.Manifest) error {
	env, err := s.Env()
	if err != nil {
		return fmt.Errorf("reading the settings: %w", err)
	}
	from := env.Get("SENTINELCORE_VERSION")
	for _, svc := range release.Services {
		if !s.Docker.ImageExists(ctx, m.ImageRef(svc)) {
			return fmt.Errorf("the %s image of version %s isn't on this computer", svc, m.Version)
		}
	}

	job.Begin("backup", "Backing up the database")
	backup, err := s.Backup(ctx, "before-"+m.Version)
	if err != nil {
		return err
	}
	job.Logf("Saved " + filepath.Base(backup))
	rollbackDir := filepath.Join(s.DataDir, "rollback", job.ID)
	if err := os.MkdirAll(rollbackDir, 0o700); err != nil {
		return err
	}
	for _, name := range []string{"docker-compose.yml", ".env"} {
		if err := copyFile(filepath.Join(s.ConfigDir, name), filepath.Join(rollbackDir, name)); err != nil {
			return err
		}
	}

	job.Begin("switch", "Switching to version "+m.Version)
	fail := func(cause error) error {
		if rbErr := s.rollback(ctx, job, from, backup, rollbackDir); rbErr != nil {
			return fmt.Errorf("%w; going back to %s also failed: %v", cause, from, rbErr)
		}
		return &RolledBack{Cause: cause, Version: from}
	}
	if err := os.WriteFile(s.composePath(), ComposeFile, 0o644); err != nil {
		return err
	}
	_ = env.Set("SENTINELCORE_VERSION", m.Version)
	_ = env.Set("IMAGE_PREFIX", m.ImagePrefix)
	// Settings added by later versions get their defaults here.
	_ = env.SetDefault("WEBRTC_UDP_PORT", "8189")
	_ = env.SetDefault("RTSP_PORT", "8554")
	_ = env.SetDefault("DOCKER_SOCK", "/var/run/docker.sock")
	_ = env.SetDefault("LOCAL_AI_CPUS", LocalAICPUs(runtime.NumCPU()))
	if err := env.Write(s.envPath()); err != nil {
		return err
	}
	if err := s.composeStream(ctx, job.Logf, append([]string{"up", "--detach", "--pull", "never"}, AppServices...)...); err != nil {
		return fail(err)
	}

	job.Begin("verify", "Checking that version "+m.Version+" works")
	if err := s.WaitHealthy(ctx, m.Version, healthTimeout, job.Logf); err != nil {
		return fail(err)
	}

	job.Begin("finish", "Finishing")
	s.pruneImages(ctx, m.ImagePrefix, from, m.Version, job.Logf)
	os.RemoveAll(rollbackDir)
	// Last: replace the updater (this job runs in its own container, so that's safe).
	if _, err := s.compose(ctx, "up", "--detach", "--pull", "never", "updater"); err != nil {
		job.Logf("The updater couldn't be restarted on the new version: " + err.Error())
	}
	return nil
}

// RolledBack means the update failed and the previous version is running again.
type RolledBack struct {
	Cause   error
	Version string
}

func (r *RolledBack) Error() string { return r.Cause.Error() }

func (s *Stack) rollback(ctx context.Context, job *Job, from, backup, rollbackDir string) error {
	job.AddStep("rollback", "Go back to version "+from)
	job.Begin("rollback", "The new version didn't work. Going back to version "+from)
	_, _ = s.compose(ctx, "stop", "server", "ai", "web")
	for _, name := range []string{"docker-compose.yml", ".env"} {
		if err := copyFile(filepath.Join(rollbackDir, name), filepath.Join(s.ConfigDir, name)); err != nil {
			return err
		}
	}
	env, err := s.Env()
	if err != nil {
		return err
	}
	if _, err := s.compose(ctx, "up", "--detach", "--pull", "never", "postgres"); err != nil {
		return err
	}
	if err := s.waitDatabase(ctx, env); err != nil {
		return err
	}
	_, _ = s.compose(ctx, "stop", "server", "ai", "web")
	job.Logf("Restoring the database from before the update")
	if err := s.Restore(ctx, backup, env); err != nil {
		return err
	}
	if err := s.composeStream(ctx, job.Logf, append([]string{"up", "--detach", "--pull", "never"}, AppServices...)...); err != nil {
		return err
	}
	return s.WaitHealthy(ctx, from, healthTimeout, job.Logf)
}

// pruneImages removes SentinelCore images of versions older than the one updated from, keeping
// the previous version in case someone needs to go back by hand.
func (s *Stack) pruneImages(ctx context.Context, prefix, from, to string, log func(string)) {
	out, err := s.Docker.Run(ctx, "images", "--format", "{{.Repository}}:{{.Tag}}")
	if err != nil {
		return
	}
	removed := 0
	for _, ref := range strings.Fields(out) {
		i := strings.LastIndex(ref, ":")
		repo, tag := ref[:i], ref[i+1:]
		// Only release tags: a development build ("latest") shares the names and must survive.
		if _, err := release.ParseVersion(tag); err != nil || !isOurRepo(repo, prefix) || tag == from || tag == to || release.Compare(tag, from) >= 0 {
			continue
		}
		if _, err := s.Docker.Run(ctx, "rmi", ref); err == nil {
			removed++
		}
	}
	if removed > 0 {
		log(fmt.Sprintf("Removed %d images of older versions", removed))
	}
}

func isOurRepo(repo, prefix string) bool {
	for _, svc := range release.Services {
		if repo == strings.TrimSuffix(prefix+"sentinelcore-"+svc, ":") {
			return true
		}
	}
	return false
}

// ---- other ----

// Restart starts anything that's stopped and applies changes made to .env.
func (s *Stack) Restart(ctx context.Context, log func(string)) error {
	return s.composeStream(ctx, log, "up", "--detach", "--remove-orphans", "--pull", "never")
}

// Uninstall stops and removes the containers; with removeData, the recordings, pictures and
// database too. The installer removes the config and updater volumes afterwards.
func (s *Stack) Uninstall(ctx context.Context, removeData bool, log func(string)) error {
	args := []string{"down", "--remove-orphans"}
	if removeData {
		args = append(args, "--volumes")
	}
	return s.composeStream(ctx, log, args...)
}

func copyFile(src, dst string) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return os.WriteFile(dst, data, 0o600)
}

// humanDuration writes 4m0s as "4 minutes" and 90s as "90 seconds".
func humanDuration(d time.Duration) string {
	if d >= 2*time.Minute && d%time.Minute == 0 {
		return fmt.Sprintf("%d minutes", int(d.Minutes()))
	}
	return fmt.Sprintf("%d seconds", int(d.Seconds()))
}
