package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"sentinelcore/packaging/internal/release"
	"sentinelcore/packaging/internal/stack"
)

// The updater: a small HTTP API on the stack's private network, used only by the backend
// (which checks that the caller is an Administrator). Every request needs UPDATER_TOKEN.

const (
	maxUpload      = 40 << 30 // 40 GiB
	autoCheckEvery = 24 * time.Hour
)

type checkResult struct {
	At     time.Time `json:"at"`
	OK     bool      `json:"ok"`
	Error  string    `json:"error,omitempty"`
	Latest string    `json:"latest,omitempty"`
}

type available struct {
	Version    string    `json:"version"`
	Notes      string    `json:"notes"`
	ReleasedAt time.Time `json:"released_at"`
	// "online": pulled when the update starts. "file": already loaded from an offline update file.
	Source string `json:"source"`
}

type uploadState struct {
	State   string    `json:"state"` // receiving, verifying, loading, ready, failed
	Message string    `json:"message"`
	At      time.Time `json:"at"`
}

type persisted struct {
	AutoCheck *bool        `json:"auto_check"`
	LastCheck *checkResult `json:"last_check"`
	Available *available   `json:"available"`
	Upload    *uploadState `json:"upload"`
}

type updater struct {
	st        *stack.Stack
	token     string
	sourceURL string
	platform  string

	mu     sync.Mutex
	busy   string
	state  persisted
	upload *uploadSession
}

func (u *updater) statePath() string { return filepath.Join(u.st.DataDir, "updater.json") }

func (u *updater) load() {
	data, err := os.ReadFile(u.statePath())
	if err == nil {
		_ = json.Unmarshal(data, &u.state)
	}
	// An upload can't still be in progress after a restart.
	if u.state.Upload != nil && u.state.Upload.State != "ready" && u.state.Upload.State != "failed" {
		u.state.Upload = &uploadState{State: "failed", Message: "The updater restarted while the file was being processed. Upload it again.", At: time.Now().UTC()}
	}
}

// save must be called with mu held.
func (u *updater) save() {
	data, _ := json.MarshalIndent(u.state, "", "  ")
	tmp := u.statePath() + ".tmp"
	if os.WriteFile(tmp, data, 0o600) == nil {
		_ = os.Rename(tmp, u.statePath())
	}
}

func (u *updater) autoCheck() bool { return u.state.AutoCheck == nil || *u.state.AutoCheck }

func serve(ctx context.Context, st *stack.Stack) error {
	token := os.Getenv("UPDATER_TOKEN")
	if len(token) < 32 {
		return errors.New("UPDATER_TOKEN must be set")
	}
	source := strings.TrimSpace(os.Getenv("RELEASE_URL"))
	if source == "" && release.Repo != "" {
		source = release.ManifestURL(release.Repo, "")
	}
	u := &updater{st: st, token: token, sourceURL: source, platform: runtime.GOOS + "/" + runtime.GOARCH}
	for _, dir := range []string{"jobs", "releases", "inbox", "backups"} {
		_ = os.MkdirAll(filepath.Join(st.DataDir, dir), 0o700)
	}
	u.load()
	u.markInterrupted(ctx)

	go u.scheduleChecks(ctx)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /status", u.handleStatus)
	mux.HandleFunc("POST /check", u.handleCheck)
	mux.HandleFunc("POST /apply", u.handleApply)
	mux.HandleFunc("POST /upload", u.handleUploadStart)
	mux.HandleFunc("PUT /upload/{id}", u.handleUploadChunk)
	mux.HandleFunc("POST /upload/{id}/done", u.handleUploadDone)
	mux.HandleFunc("PUT /settings", u.handleSettings)
	srv := &http.Server{Addr: ":8080", Handler: u.auth(mux), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	log.Printf("updater %s listening on :8080 for %s (releases: %s)", release.Version, st.Project, orNone(source))
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func orNone(s string) string {
	if s == "" {
		return "none"
	}
	return s
}

func (u *updater) auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if subtle.ConstantTimeCompare([]byte(got), []byte(u.token)) != 1 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// ---- status ----

type historyEntry struct {
	ID         string         `json:"id"`
	From       string         `json:"from"`
	To         string         `json:"to"`
	State      stack.JobState `json:"state"`
	Source     string         `json:"source"`
	Error      string         `json:"error,omitempty"`
	StartedAt  time.Time      `json:"started_at"`
	FinishedAt *time.Time     `json:"finished_at,omitempty"`
}

func (u *updater) status() map[string]any {
	u.mu.Lock()
	defer u.mu.Unlock()
	current := u.st.CurrentVersion()
	var avail *available
	if u.state.Available != nil && release.Compare(u.state.Available.Version, current) > 0 {
		avail = u.state.Available
	}
	upload := u.state.Upload
	if upload != nil && upload.State == "ready" && avail == nil {
		// The file's version has been installed (or something newer has): nothing is waiting.
		upload = nil
	}
	jobs := stack.ListJobs(u.st.DataDir)
	var latest *stack.JobRecord
	var history []historyEntry
	for i, j := range jobs {
		if i == 0 {
			latest = &jobs[0]
		}
		if j.Kind == "update" && j.State != stack.JobRunning && len(history) < 10 {
			history = append(history, historyEntry{j.ID, j.From, j.To, j.State, j.Source, j.Error, j.StartedAt, j.FinishedAt})
		}
	}
	backups := u.st.Backups()
	return map[string]any{
		"managed":        true,
		"version":        current,
		"updater":        release.Version,
		"platform":       u.platform,
		"busy":           u.busy,
		"auto_check":     u.autoCheck(),
		"release_source": sourceHost(u.sourceURL),
		"last_check":     u.state.LastCheck,
		"available":      avail,
		"upload":         upload,
		"job":            latest,
		"history":        history,
		"backups":        backups,
	}
}

func sourceHost(raw string) string {
	if raw == "" {
		return ""
	}
	raw = strings.TrimPrefix(strings.TrimPrefix(raw, "https://"), "http://")
	if i := strings.Index(raw, "/"); i > 0 {
		return raw[:i]
	}
	return raw
}

func (u *updater) handleStatus(w http.ResponseWriter, r *http.Request) {
	u.markInterrupted(r.Context())
	u.mu.Lock()
	u.expireUpload()
	u.mu.Unlock()
	writeJSON(w, http.StatusOK, u.status())
}

// markInterrupted notices an update whose container disappeared without finishing it.
func (u *updater) markInterrupted(ctx context.Context) {
	jobs := stack.ListJobs(u.st.DataDir)
	if len(jobs) == 0 || jobs[0].State != stack.JobRunning || jobs[0].Kind != "update" {
		return
	}
	u.mu.Lock()
	busy := u.busy
	u.mu.Unlock()
	if busy == "downloading" || time.Since(jobs[0].StartedAt) < 30*time.Second {
		return
	}
	out, err := u.st.Docker.Run(ctx, "ps", "--all", "--quiet", "--filter", "label=sentinelcore.job="+jobs[0].ID)
	if err != nil || strings.TrimSpace(out) != "" {
		return
	}
	j := jobs[0]
	now := time.Now().UTC()
	j.State, j.FinishedAt = stack.JobInterrupted, &now
	j.Message = "The update stopped before it finished"
	if j.Error == "" {
		j.Error = "the update container stopped unexpectedly; check that SentinelCore works, and try again"
	}
	stack.SaveJob(u.st.DataDir, j)
}

// ---- checking for updates ----

func (u *updater) scheduleChecks(ctx context.Context) {
	timer := time.NewTimer(2 * time.Minute)
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		u.mu.Lock()
		due := u.autoCheck() && (u.state.LastCheck == nil || time.Since(u.state.LastCheck.At) >= autoCheckEvery-time.Minute)
		u.mu.Unlock()
		if due && u.sourceURL != "" {
			_ = u.check(ctx)
		}
		timer.Reset(time.Hour)
	}
}

func (u *updater) check(ctx context.Context) error {
	u.mu.Lock()
	if u.busy != "" {
		u.mu.Unlock()
		return fmt.Errorf("busy: %s", u.busy)
	}
	u.busy = "checking"
	u.mu.Unlock()
	defer func() { u.mu.Lock(); u.busy = ""; u.mu.Unlock() }()

	result := &checkResult{At: time.Now().UTC()}
	var m *release.Manifest
	var raw, sig []byte
	var err error
	if u.sourceURL == "" {
		err = errors.New("no release address is set up")
	} else {
		m, raw, sig, err = release.FetchManifest(ctx, u.sourceURL, "")
	}
	switch {
	case errors.Is(err, release.ErrNoRelease):
		// Nothing published yet: there's nothing newer, which is not a failure.
		result.OK, result.Latest = true, ""
		m = nil
	case err != nil:
		result.Error = err.Error()
	case !m.Online():
		result.Error = "the latest release (" + m.Version + ") has no images to download; use its offline update file"
	default:
		result.OK, result.Latest = true, m.Version
	}

	u.mu.Lock()
	defer u.mu.Unlock()
	u.state.LastCheck = result
	if result.OK && m != nil && release.Compare(m.Version, u.st.CurrentVersion()) > 0 {
		// An offline file already loaded for this version stays "file": nothing more to download.
		if u.state.Available == nil || u.state.Available.Version != m.Version {
			u.state.Available = &available{Version: m.Version, Notes: m.Notes, ReleasedAt: m.ReleasedAt, Source: "online"}
		}
		if _, err := storeRelease(u.st, m.Version, signedRelease{raw, sig}); err != nil {
			result.OK, result.Error = false, err.Error()
		}
	}
	u.save()
	if !result.OK {
		return errors.New(result.Error)
	}
	return nil
}

func (u *updater) handleCheck(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	_ = u.check(ctx)
	writeJSON(w, http.StatusOK, u.status())
}

func (u *updater) handleSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		AutoCheck *bool `json:"auto_check"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil || body.AutoCheck == nil {
		writeError(w, http.StatusBadRequest, "auto_check (true or false) is required")
		return
	}
	u.mu.Lock()
	u.state.AutoCheck = body.AutoCheck
	u.save()
	u.mu.Unlock()
	writeJSON(w, http.StatusOK, u.status())
}

// ---- releases on disk ----

type signedRelease struct{ manifest, signature []byte }

// storeRelease checks a manifest and keeps it in /data/releases for the update container.
func storeRelease(st *stack.Stack, wantVersion string, sr signedRelease) (*release.Manifest, error) {
	m, err := release.ParseVerified(sr.manifest, sr.signature, "")
	if err != nil {
		return nil, err
	}
	if wantVersion != "" && m.Version != wantVersion {
		return nil, errors.New("the release changed while it was being checked; check again")
	}
	dir := filepath.Join(st.DataDir, "releases")
	_ = os.MkdirAll(dir, 0o700)
	if err := os.WriteFile(filepath.Join(dir, m.Version+".json"), sr.manifest, 0o600); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(dir, m.Version+".json.sig"), sr.signature, 0o600); err != nil {
		return nil, err
	}
	return m, nil
}

func saveRelease(st *stack.Stack, manifest, signature []byte) (*release.Manifest, error) {
	return storeRelease(st, "", signedRelease{manifest, signature})
}

func loadRelease(st *stack.Stack, version string) (*release.Manifest, error) {
	if _, err := release.ParseVersion(version); err != nil {
		return nil, err
	}
	dir := filepath.Join(st.DataDir, "releases")
	data, err := os.ReadFile(filepath.Join(dir, version+".json"))
	if err != nil {
		return nil, fmt.Errorf("release %s hasn't been downloaded or loaded", version)
	}
	sig, err := os.ReadFile(filepath.Join(dir, version+".json.sig"))
	if err != nil {
		return nil, fmt.Errorf("release %s has no signature", version)
	}
	return release.ParseVerified(data, sig, "")
}

// ---- applying an update ----

func (u *updater) handleApply(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Version string `json:"version"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "version is required")
		return
	}
	u.mu.Lock()
	avail := u.state.Available
	current := u.st.CurrentVersion()
	switch {
	case u.busy != "":
		u.mu.Unlock()
		writeError(w, http.StatusConflict, "The updater is busy ("+u.busy+"). Try again in a moment.")
		return
	case avail == nil || avail.Version != body.Version || release.Compare(avail.Version, current) <= 0:
		u.mu.Unlock()
		writeError(w, http.StatusConflict, "Version "+body.Version+" isn't ready to install. Check for updates first.")
		return
	}
	jobs := stack.ListJobs(u.st.DataDir)
	if len(jobs) > 0 && jobs[0].State == stack.JobRunning {
		u.mu.Unlock()
		writeError(w, http.StatusConflict, "An update is already running.")
		return
	}
	m, err := loadRelease(u.st, body.Version)
	if err != nil {
		u.mu.Unlock()
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	u.busy = "downloading"
	u.mu.Unlock()

	steps := stack.UpdateSteps()
	if avail.Source == "online" {
		steps = append([]stack.Step{{ID: "download", Label: "Download version " + m.Version}}, steps...)
	}
	job := stack.StartJob(u.st.DataDir, "update", current, m.Version, avail.Source, steps, nil)
	go u.runUpdate(job, m, avail.Source)
	writeJSON(w, http.StatusAccepted, map[string]string{"job": job.ID})
}

func (u *updater) runUpdate(job *stack.Job, m *release.Manifest, source string) {
	ctx := context.Background()
	defer func() { u.mu.Lock(); u.busy = ""; u.mu.Unlock() }()
	if source == "online" {
		job.Begin("download", "Downloading version "+m.Version)
		if err := u.pull(ctx, job, m); err != nil {
			job.Finish(stack.JobFailed, "The new version couldn't be downloaded. Nothing was changed.", err)
			return
		}
	}
	env, err := u.st.Env()
	if err != nil {
		job.Finish(stack.JobFailed, "The update couldn't start", err)
		return
	}
	job.Logf("Starting the update")
	name := u.st.Project + "-update"
	_, _ = u.st.Docker.Run(ctx, "rm", "--force", name)
	_, err = u.st.Docker.Run(ctx, "run", "--detach", "--rm", "--name", name,
		"--label", "sentinelcore.job="+job.ID,
		"--volume", env.Get("DOCKER_SOCK")+":/var/run/docker.sock",
		"--volume", u.st.Project+"_config:/config",
		"--volume", u.st.Project+"_updater:/data",
		"--env", "SC_PROJECT="+u.st.Project,
		"--env", "TZ="+env.Get("TZ"),
		m.ImageRef("manager"), "apply", "--to", m.Version, "--job", job.ID, "--source", source)
	if err != nil {
		job.Finish(stack.JobFailed, "The update couldn't start. Nothing was changed.", err)
	}
}

// pull downloads the release's images and checks each against the digest in the signed manifest.
func (u *updater) pull(ctx context.Context, job *stack.Job, m *release.Manifest) error {
	for i, svc := range release.Services {
		ref := m.ImageRef(svc)
		job.Logf(fmt.Sprintf("Downloading %s (%d of %d)", svc, i+1, len(release.Services)))
		last := time.Time{}
		if err := u.st.Docker.Stream(ctx, nil, func(line string) {
			if time.Since(last) > 5*time.Second {
				job.Logf(line)
				last = time.Now()
			}
		}, "pull", "--quiet", ref); err != nil {
			return err
		}
		want := ref[:strings.LastIndex(ref, ":")] + "@" + m.Images[svc].Digest
		ok := false
		for _, d := range u.st.Docker.RepoDigests(ctx, ref) {
			if d == want {
				ok = true
			}
		}
		if !ok {
			_, _ = u.st.Docker.Run(ctx, "rmi", ref)
			return fmt.Errorf("the downloaded %s image doesn't match the signed release; it was removed", svc)
		}
	}
	return nil
}

// ---- offline update files ----

func (u *updater) setUpload(state, message string) {
	u.mu.Lock()
	u.state.Upload = &uploadState{State: state, Message: message, At: time.Now().UTC()}
	u.save()
	u.mu.Unlock()
}

// Offline files arrive in pieces (the portal's proxy limits each request to 10 MB, and a slow
// connection shouldn't have to send gigabytes in one go): start, then each piece at its offset,
// then done.

type uploadSession struct {
	id       string
	path     string
	size     int64
	received int64
	lastSeen time.Time
}

const (
	maxChunk   = 16 << 20
	uploadIdle = 20 * time.Minute
)

// expireUpload drops a session nobody has sent to for a while. Call with mu held.
func (u *updater) expireUpload() {
	if u.upload != nil && time.Since(u.upload.lastSeen) > uploadIdle {
		os.Remove(u.upload.path)
		u.upload = nil
		if u.busy == "receiving" {
			u.busy = ""
		}
		u.state.Upload = &uploadState{State: "failed", Message: "The upload stopped part-way. Choose the file again.", At: time.Now().UTC()}
		u.save()
	}
}

func (u *updater) handleUploadStart(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Size int64 `json:"size"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil || body.Size <= 0 || body.Size > maxUpload {
		writeError(w, http.StatusBadRequest, "size is required")
		return
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	u.expireUpload()
	if u.busy == "receiving" && u.upload != nil {
		// A new upload replaces one that was abandoned in the browser.
		os.Remove(u.upload.path)
		u.upload, u.busy = nil, ""
	}
	if u.busy != "" {
		writeError(w, http.StatusConflict, "The updater is busy ("+u.busy+"). Try again in a moment.")
		return
	}
	id := fmt.Sprint(time.Now().UnixNano())
	path := filepath.Join(u.st.DataDir, "inbox", "upload-"+id+".scbundle")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	f.Close()
	u.upload = &uploadSession{id: id, path: path, size: body.Size, lastSeen: time.Now()}
	u.busy = "receiving"
	u.state.Upload = &uploadState{State: "receiving", Message: "Receiving the update file", At: time.Now().UTC()}
	u.save()
	writeJSON(w, http.StatusCreated, map[string]any{"id": id, "chunk_size": 8 << 20})
}

func (u *updater) session(id string) *uploadSession {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.expireUpload()
	if u.upload == nil || u.upload.id != id {
		return nil
	}
	u.upload.lastSeen = time.Now()
	return u.upload
}

func (u *updater) handleUploadChunk(w http.ResponseWriter, r *http.Request) {
	s := u.session(r.PathValue("id"))
	if s == nil {
		writeError(w, http.StatusNotFound, "This upload has expired. Choose the file again.")
		return
	}
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || offset != s.received {
		// Tell the portal where to carry on from (a retried piece may already have arrived).
		writeJSON(w, http.StatusConflict, map[string]any{"error": "wrong offset", "received": s.received})
		return
	}
	f, err := os.OpenFile(s.path, os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	n, err := io.Copy(f, http.MaxBytesReader(w, r.Body, maxChunk))
	if err == nil && s.received+n > s.size {
		err = errors.New("more data than the file's size")
	}
	if err != nil {
		// Drop the partial piece so the portal can send it again.
		f.Truncate(s.received)
		f.Close()
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "the piece didn't arrive completely", "received": s.received})
		return
	}
	f.Close()
	u.mu.Lock()
	s.received += n
	u.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"received": s.received})
}

func (u *updater) handleUploadDone(w http.ResponseWriter, r *http.Request) {
	s := u.session(r.PathValue("id"))
	if s == nil {
		writeError(w, http.StatusNotFound, "This upload has expired. Choose the file again.")
		return
	}
	if s.received != s.size {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("only %d of %d bytes arrived", s.received, s.size))
		return
	}
	u.mu.Lock()
	u.upload = nil
	u.mu.Unlock()
	go func() {
		defer func() { u.mu.Lock(); u.busy = ""; u.mu.Unlock() }()
		defer os.Remove(s.path)
		u.processBundle(s.path, s.size)
	}()
	writeJSON(w, http.StatusAccepted, map[string]any{"received": s.received})
}

func (u *updater) processBundle(path string, size int64) {
	ctx := context.Background()
	u.mu.Lock()
	u.busy = "verifying"
	u.mu.Unlock()
	u.setUpload("verifying", "Checking the update file")
	b, err := release.OpenBundle(path, "")
	if err != nil {
		u.setUpload("failed", err.Error())
		return
	}
	current := u.st.CurrentVersion()
	switch {
	case b.Platform != u.platform:
		u.setUpload("failed", fmt.Sprintf("This file is for %s computers; this one is %s. Use the %s file.", b.Platform, u.platform, release.PlatformFile(u.platform)))
		return
	case release.Compare(b.Manifest.Version, current) <= 0:
		u.setUpload("failed", fmt.Sprintf("This file is version %s; version %s is already installed.", b.Manifest.Version, current))
		return
	}
	if err := b.VerifyImages(nil); err != nil {
		u.setUpload("failed", err.Error())
		return
	}
	u.mu.Lock()
	u.busy = "loading"
	u.mu.Unlock()
	u.setUpload("loading", fmt.Sprintf("Loading version %s (%s)", b.Manifest.Version, humanSize(size)))
	images, _, err := b.Images()
	if err != nil {
		u.setUpload("failed", err.Error())
		return
	}
	err = u.st.Docker.Stream(ctx, images, nil, "load")
	images.Close()
	if err != nil {
		u.setUpload("failed", "Docker couldn't load the images: "+err.Error())
		return
	}
	for _, svc := range release.Services {
		if !u.st.Docker.ImageExists(ctx, b.Manifest.ImageRef(svc)) {
			u.setUpload("failed", "The file is missing the "+svc+" image")
			return
		}
	}
	if _, err := storeRelease(u.st, b.Manifest.Version, signedRelease{b.Raw, b.Signature}); err != nil {
		u.setUpload("failed", err.Error())
		return
	}
	u.mu.Lock()
	u.state.Available = &available{Version: b.Manifest.Version, Notes: b.Manifest.Notes, ReleasedAt: b.Manifest.ReleasedAt, Source: "file"}
	u.state.Upload = &uploadState{State: "ready", Message: "Version " + b.Manifest.Version + " is ready to install", At: time.Now().UTC()}
	u.save()
	u.mu.Unlock()
}

func humanSize(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.1f GB", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.0f MB", float64(n)/(1<<20))
	}
	return fmt.Sprintf("%d KB", n/1024)
}
