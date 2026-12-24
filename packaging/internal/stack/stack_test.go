package stack

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func validSettings() Settings {
	return Settings{Project: "sentinelcore", Version: "1.0.0", WebPort: 3000, RTSPPort: 8554, WebRTCPort: 8189,
		AdminUsername: "admin", AdminPassword: "correct horse battery", TimeZone: "Europe/London"}
}

func TestSettingsValidate(t *testing.T) {
	if s := validSettings(); s.Validate() != nil {
		t.Fatal(s.Validate())
	}
	bad := map[string]func(*Settings){
		"short password": func(s *Settings) { s.AdminPassword = "short" },
		"username quote": func(s *Settings) { s.AdminUsername = "ad'min" },
		"same port":      func(s *Settings) { s.RTSPPort = 3000 },
		"project":        func(s *Settings) { s.Project = "Bad Name" },
		"socket":         func(s *Settings) { s.DockerSock = "C:\\x" },
		"tz injection":   func(s *Settings) { s.TimeZone = "UTC\nX=1" },
	}
	for name, mutate := range bad {
		s := validSettings()
		mutate(&s)
		if s.Validate() == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestEnvRoundTrip(t *testing.T) {
	s := validSettings()
	s.AdminPassword = "p@ss w0rd with 'quotes' and $dollar"
	env, err := NewEnv(s)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), ".env")
	if err := env.Write(path); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(path)
	if info.Mode().Perm() != 0o600 {
		t.Errorf(".env is %v, want 0600", info.Mode().Perm())
	}
	back, err := ReadEnv(path)
	if err != nil {
		t.Fatal(err)
	}
	if back.Get("SENTINELCORE_VERSION") != "1.0.0" || back.Get("WEB_PORT") != "3000" || back.Get("TZ") != "Europe/London" {
		t.Fatal("values lost")
	}
	if len(back.Get("INTERNAL_API_TOKEN")) != 64 || len(back.Get("UPDATER_TOKEN")) != 64 || back.Get("INTERNAL_API_TOKEN") == back.Get("UPDATER_TOKEN") {
		t.Fatal("secrets not random")
	}
	data, _ := os.ReadFile(path)
	if strings.Contains(string(data), "p@ss w0rd") {
		t.Fatal("admin password stored in plain text")
	}
	// Keeps comments and order; changes in place; adds at the end.
	_ = back.Set("WEB_PORT", "3100")
	_ = back.SetDefault("WEB_PORT", "9999")
	_ = back.SetDefault("NEW_KEY", "x")
	if back.Get("WEB_PORT") != "3100" || back.Get("NEW_KEY") != "x" {
		t.Fatal("set/default wrong")
	}
	if back.Set("X", "a\nb") == nil {
		t.Fatal("line break accepted")
	}
	if !strings.HasPrefix(string(data), "# SentinelCore settings") {
		t.Fatal("header comment missing")
	}
}

func TestParsePS(t *testing.T) {
	lines := `{"Service":"web","State":"running","Health":""}
{"Service":"server","State":"running","Health":"healthy"}`
	if got := parsePS(lines); len(got) != 2 || got[1].Health != "healthy" {
		t.Fatalf("ndjson: %+v", got)
	}
	arr := `[{"Service":"ai","State":"restarting","Health":""}]`
	if got := parsePS(arr); len(got) != 1 || got[0].State != "restarting" {
		t.Fatalf("array: %+v", got)
	}
}

func TestComposeFileUsesOnlyNamedVolumes(t *testing.T) {
	// Paths on the host differ per OS; the installed stack must not bind-mount any, except
	// Linux paths that exist (or are harmlessly created) even inside Docker Desktop's VM: the
	// Docker socket, and /dev/dri for Intel graphics.
	allowed := func(l string) bool { return strings.Contains(l, "docker.sock") || l == "- /dev/dri:/dev/dri" }
	for _, line := range strings.Split(string(ComposeFile), "\n") {
		l := strings.TrimSpace(line)
		if strings.HasPrefix(l, "- ./") || strings.HasPrefix(l, "- /") && !allowed(l) {
			t.Errorf("bind mount in compose file: %s", l)
		}
	}
}

func TestJobCallbackCanReadTheJob(t *testing.T) {
	dir := t.TempDir()
	var seen []string
	job := StartJob(dir, "update", "1.0.0", "1.1.0", "file", UpdateSteps(), func(j *Job, line string) {
		s := j.Snapshot() // must not deadlock
		seen = append(seen, s.Message)
	})
	job.Begin("backup", "Backing up")
	job.Logf("detail")
	job.Finish(JobSucceeded, "Done", nil)
	if len(seen) < 4 || seen[len(seen)-1] != "Done" {
		t.Fatalf("callbacks: %v", seen)
	}
	jobs := ListJobs(dir)
	if len(jobs) != 1 || jobs[0].State != JobSucceeded || jobs[0].Steps[0].State != StepDone {
		t.Fatalf("recorded job: %+v", jobs)
	}
	loaded, err := LoadJob(dir, job.ID, nil)
	if err != nil || loaded.To != "1.1.0" {
		t.Fatalf("LoadJob: %v", err)
	}
	if _, err := LoadJob(dir, "../etc/passwd", nil); err == nil {
		t.Fatal("path in job id accepted")
	}
}

func TestRolledBackStepStates(t *testing.T) {
	job := StartJob(t.TempDir(), "update", "1.0.0", "1.1.0", "file", UpdateSteps(), nil)
	job.Begin("backup", "")
	job.Begin("switch", "")
	job.Begin("verify", "")
	job.AddStep("rollback", "Go back")
	job.Begin("rollback", "")
	job.Finish(JobRolledBack, "Went back", errors.New("broken"))
	want := map[string]StepState{"backup": StepDone, "switch": StepDone, "verify": StepFailed, "finish": StepSkipped, "rollback": StepDone}
	for _, s := range job.Snapshot().Steps {
		if want[s.ID] != s.State {
			t.Errorf("%s: %s, want %s", s.ID, s.State, want[s.ID])
		}
	}
	if humanDuration(4*time.Minute) != "4 minutes" || humanDuration(90*time.Second) != "90 seconds" {
		t.Error("humanDuration")
	}
}

func TestLocalAICPUsLeavesOneCore(t *testing.T) {
	for cores, want := range map[int]string{1: "1", 2: "1", 4: "3", 8: "7"} {
		if got := LocalAICPUs(cores); got != want {
			t.Errorf("LocalAICPUs(%d) = %s, want %s", cores, got, want)
		}
	}
}
