package stack

import (
	"bufio"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"regexp"
	"runtime"
	"strings"
)

// Env is a .env file that keeps its comments and order when values change.
type Env struct {
	lines []string
}

var envKeyRe = regexp.MustCompile(`^([A-Z_][A-Z0-9_]*)=(.*)$`)

func ReadEnv(path string) (*Env, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	env := &Env{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		env.lines = append(env.lines, sc.Text())
	}
	return env, sc.Err()
}

func (e *Env) Get(key string) string {
	for _, line := range e.lines {
		if m := envKeyRe.FindStringSubmatch(line); m != nil && m[1] == key {
			return unquote(m[2])
		}
	}
	return ""
}

func (e *Env) Has(key string) bool {
	for _, line := range e.lines {
		if m := envKeyRe.FindStringSubmatch(line); m != nil && m[1] == key {
			return true
		}
	}
	return false
}

// Set changes a value, or adds it at the end.
func (e *Env) Set(key, value string) error {
	if strings.ContainsAny(value, "\n\r") {
		return fmt.Errorf("%s can't contain a line break", key)
	}
	line := key + "=" + quote(value)
	for i, l := range e.lines {
		if m := envKeyRe.FindStringSubmatch(l); m != nil && m[1] == key {
			e.lines[i] = line
			return nil
		}
	}
	e.lines = append(e.lines, line)
	return nil
}

// SetDefault adds a value only if the file doesn't have the key yet.
func (e *Env) SetDefault(key, value string) error {
	if e.Has(key) {
		return nil
	}
	return e.Set(key, value)
}

func (e *Env) Comment(text string) {
	e.lines = append(e.lines, "", "# "+text)
}

func (e *Env) Write(path string) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(strings.Join(e.lines, "\n")+"\n"), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// Values the installer writes are plain (hex, numbers, names); anything else is single-quoted,
// which Compose reads literally.
var plainRe = regexp.MustCompile(`^[A-Za-z0-9_./:,@+=-]*$`)

func quote(v string) string {
	if plainRe.MatchString(v) {
		return v
	}
	return "'" + v + "'"
}

func unquote(v string) string {
	if len(v) >= 2 && (v[0] == '\'' && v[len(v)-1] == '\'' || v[0] == '"' && v[len(v)-1] == '"') {
		return v[1 : len(v)-1]
	}
	return v
}

func randomHex(bytes int) string {
	b := make([]byte, bytes)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// Settings chosen in the installer.
type Settings struct {
	Project       string `json:"project"`
	Version       string `json:"version"`
	ImagePrefix   string `json:"image_prefix"`
	WebPort       int    `json:"web_port"`
	RTSPPort      int    `json:"rtsp_port"`
	WebRTCPort    int    `json:"webrtc_port"`
	AdminUsername string `json:"admin_username"`
	AdminPassword string `json:"admin_password"`
	TimeZone      string `json:"time_zone"`
	MediaHosts    string `json:"media_hosts"`
	DockerSock    string `json:"docker_sock"`
	ReleaseURL    string `json:"release_url"`
	RetentionDays int    `json:"recording_retention_days"`
}

var (
	ProjectRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,40}$`)
	usernameRe = regexp.MustCompile(`^[A-Za-z0-9._-]{3,32}$`)
	tzRe       = regexp.MustCompile(`^[A-Za-z0-9_+/-]{1,64}$`)
	hostsRe    = regexp.MustCompile(`^[A-Za-z0-9.:,_-]*$`)
	sockRe     = regexp.MustCompile(`^/[A-Za-z0-9._/-]+$`)
)

const MinPasswordLength = 10

func (s *Settings) Validate() error {
	switch {
	case !ProjectRe.MatchString(s.Project):
		return errors.New("the install name may only use lower-case letters, digits, - and _")
	case !usernameRe.MatchString(s.AdminUsername):
		return errors.New("the username must be 3 to 32 letters, digits, dots, dashes or underscores")
	case len(s.AdminPassword) < MinPasswordLength:
		return fmt.Errorf("the password must be at least %d characters", MinPasswordLength)
	case s.TimeZone != "" && !tzRe.MatchString(s.TimeZone):
		return errors.New("invalid time zone")
	case !hostsRe.MatchString(s.MediaHosts):
		return errors.New("invalid addresses")
	case s.DockerSock != "" && !sockRe.MatchString(s.DockerSock):
		return errors.New("invalid Docker socket path")
	case s.ReleaseURL != "" && !strings.HasPrefix(s.ReleaseURL, "https://") && !strings.HasPrefix(s.ReleaseURL, "http://"):
		return errors.New("the release address must start with https://")
	}
	ports := map[string]int{"web": s.WebPort, "RTSP": s.RTSPPort, "WebRTC": s.WebRTCPort}
	seen := map[int]bool{}
	for name, p := range ports {
		if p < 1 || p > 65535 {
			return fmt.Errorf("the %s port must be between 1 and 65535", name)
		}
		if seen[p] {
			return errors.New("each port must be different")
		}
		seen[p] = true
	}
	return nil
}

// NewEnv builds the .env for a fresh install, with new random secrets.
// LocalAICPUs is how many processor cores the optional local AI service may use: all but one,
// which is left for recordings and camera analysis (on a computer with Intel graphics, analysis
// barely needs the processor).
func LocalAICPUs(cores int) string {
	if cores <= 2 {
		return "1"
	}
	return fmt.Sprint(cores - 1)
}

func NewEnv(s Settings) (*Env, error) {
	if s.RetentionDays <= 0 {
		s.RetentionDays = 7
	}
	if s.DockerSock == "" {
		s.DockerSock = "/var/run/docker.sock"
	}
	if s.TimeZone == "" {
		s.TimeZone = "UTC"
	}
	e := &Env{lines: []string{
		"# SentinelCore settings, written by the installer. You can change values here, then",
		"# apply them with the installer's Restart (or `docker compose up -d`). Keep this file private:",
		"# it holds the database password and the keys the parts of SentinelCore use to trust each other.",
	}}
	set := func(k, v string) {
		if err := e.Set(k, v); err != nil {
			panic(err)
		}
	}
	set("COMPOSE_PROJECT_NAME", s.Project)
	set("SENTINELCORE_VERSION", s.Version)
	set("IMAGE_PREFIX", s.ImagePrefix)
	e.Comment("Network")
	set("WEB_PORT", fmt.Sprint(s.WebPort))
	set("RTSP_PORT", fmt.Sprint(s.RTSPPort))
	set("WEBRTC_UDP_PORT", fmt.Sprint(s.WebRTCPort))
	set("MEDIA_HOSTS", s.MediaHosts)
	set("COOKIE_SECURE", "false")
	e.Comment("General")
	set("TZ", s.TimeZone)
	set("LOCAL_AI_CPUS", LocalAICPUs(runtime.NumCPU()))
	set("RECORDING_RETENTION_DAYS", fmt.Sprint(s.RetentionDays))
	e.Comment("Updates. RELEASE_URL overrides where new versions are looked for.")
	set("RELEASE_URL", s.ReleaseURL)
	set("DOCKER_SOCK", s.DockerSock)
	e.Comment("Secrets")
	set("POSTGRES_USER", "sentinel")
	set("POSTGRES_PASSWORD", randomHex(24))
	set("POSTGRES_DB", "sentinelcore")
	set("INTERNAL_API_TOKEN", randomHex(32))
	set("UPDATER_TOKEN", randomHex(32))
	e.Comment("First Administrator. The password is removed once the account exists.")
	set("ADMIN_USERNAME", s.AdminUsername)
	set("ADMIN_PASSWORD_B64", base64.StdEncoding.EncodeToString([]byte(s.AdminPassword)))
	return e, nil
}
