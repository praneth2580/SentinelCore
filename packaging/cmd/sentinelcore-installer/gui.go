package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"sentinelcore/packaging/internal/release"
)

//go:embed ui
var uiFiles embed.FS

// The setup page: a small web server on this computer only, opened in the default browser.
// Every API call carries a random token from the page's address, and the Host header must be
// this server's own, so other websites open in the browser can't drive it.

type event struct {
	Type    string    `json:"type"` // progress, done, error
	Data    *Progress `json:"data,omitempty"`
	Message string    `json:"message,omitempty"`
	URL     string    `json:"url,omitempty"`
}

type operation struct {
	Name   string  `json:"name"`
	Events []event `json:"-"`
	Done   bool    `json:"done"`
}

type gui struct {
	in      *Installer
	token   string
	addr    string
	options *Options

	mu        sync.Mutex
	op        *operation
	listeners map[chan event]bool
	lastSeen  time.Time
	quit      chan struct{}
}

func runGUI(ctx context.Context, in *Installer, opts *Options) error {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	g := &gui{in: in, token: hex.EncodeToString(b), options: opts, listeners: map[chan event]bool{}, lastSeen: time.Now(), quit: make(chan struct{})}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	g.addr = ln.Addr().String()
	static, _ := fs.Sub(uiFiles, "ui")
	mux := http.NewServeMux()
	mux.Handle("GET /", http.FileServer(http.FS(static)))
	mux.HandleFunc("GET /api/info", g.api(g.handleInfo))
	mux.HandleFunc("POST /api/checks", g.api(g.handleChecks))
	mux.HandleFunc("POST /api/install", g.api(g.handleInstall))
	mux.HandleFunc("POST /api/update", g.api(g.handleUpdate))
	mux.HandleFunc("POST /api/restart", g.api(g.handleRestart))
	mux.HandleFunc("POST /api/uninstall", g.api(g.handleUninstall))
	mux.HandleFunc("POST /api/open", g.api(g.handleOpen))
	mux.HandleFunc("POST /api/heartbeat", g.api(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]bool{"ok": true}) }))
	mux.HandleFunc("POST /api/quit", g.api(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]bool{"ok": true})
		go func() { time.Sleep(300 * time.Millisecond); close(g.quit) }()
	}))
	mux.HandleFunc("GET /api/events", g.api(g.handleEvents))
	srv := &http.Server{Handler: g.guard(mux), ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = srv.Serve(ln) }()

	url := fmt.Sprintf("http://%s/#%s", g.addr, g.token)
	if opts.NoBrowser {
		fmt.Printf("Open this address in a browser on this computer to set up SentinelCore:\n  %s\n\nKeep this window open until setup is finished.\n", url)
	} else {
		fmt.Printf("SentinelCore Setup is open in your browser.\nIf it didn't open, go to:\n  %s\n\nKeep this window open until setup is finished.\n", url)
	}
	if !opts.NoBrowser {
		if err := OpenBrowser(url); err != nil {
			log.Printf("couldn't open the browser: %v", err)
		}
	}

	// Close when the page has been gone for a while and nothing is running.
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-g.quit:
			_ = srv.Close()
			return nil
		case <-ctx.Done():
			// Ctrl+C or the window closed. Anything already handed to Docker finishes on its own.
			fmt.Println("\nSetup was stopped.")
			_ = srv.Close()
			return nil
		case <-ticker.C:
			g.mu.Lock()
			idle := time.Since(g.lastSeen) > 2*time.Minute && (g.op == nil || g.op.Done)
			g.mu.Unlock()
			if idle && !opts.NoBrowser {
				fmt.Println("The setup page was closed, so setup has stopped.")
				_ = srv.Close()
				return nil
			}
		}
	}
}

func (g *gui) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if host != g.addr && host != strings.Replace(g.addr, "127.0.0.1", "localhost", 1) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func (g *gui) api(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		got := r.Header.Get("X-Setup-Token")
		if got == "" {
			got = r.URL.Query().Get("token") // EventSource can't send headers
		}
		if subtle.ConstantTimeCompare([]byte(got), []byte(g.token)) != 1 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "This setup page has expired. Start the installer again."})
			return
		}
		g.mu.Lock()
		g.lastSeen = time.Now()
		g.mu.Unlock()
		h(w, r)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func readJSON(r *http.Request, v any) error {
	return json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(v)
}

func (g *gui) handleInfo(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ex := g.in.FindExisting(ctx)
	bundles := FindBundles()
	if g.options.Bundle != "" {
		bundles = append([]string{g.options.Bundle}, bundles...)
	}
	g.mu.Lock()
	op := g.op
	g.mu.Unlock()
	hostname, _ := os.Hostname()
	writeJSON(w, http.StatusOK, map[string]any{
		"version":        release.Version,
		"os":             runtime.GOOS,
		"arch":           runtime.GOARCH,
		"hostname":       hostname,
		"existing":       ex,
		"bundles":        bundles,
		"online":         release.Repo != "",
		"repo":           release.Repo,
		"default_ports":  DefaultPorts(),
		"addresses":      LANAddresses(),
		"host_time_zone": HostTimeZone(),
		"operation":      op,
		"newer":          ex != nil && release.Compare(release.Version, ex.Version) > 0,
	})
}

func (g *gui) handleChecks(w http.ResponseWriter, r *http.Request) {
	var ports *Ports
	var body struct {
		Ports *Ports `json:"ports"`
	}
	if readJSON(r, &body) == nil {
		ports = body.Ports
	}
	if g.in.FindExisting(r.Context()) != nil {
		ports = nil
	}
	if !g.in.Found {
		// Docker may have been installed since the installer started.
		*g.in = *NewInstaller(g.in.Project)
	}
	checks, platform := g.in.Checks(r.Context(), ports)
	ok := true
	for _, c := range checks {
		ok = ok && c.OK
	}
	writeJSON(w, http.StatusOK, map[string]any{"checks": checks, "platform": platform, "ok": ok})
}

// ---- operations ----

func (g *gui) broadcast(e event) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.op != nil {
		g.op.Events = append(g.op.Events, e)
		if len(g.op.Events) > 2000 {
			g.op.Events = g.op.Events[len(g.op.Events)-2000:]
		}
	}
	for ch := range g.listeners {
		select {
		case ch <- e:
		default:
		}
	}
}

// start runs one operation at a time in the background; the page follows it through /api/events.
func (g *gui) start(w http.ResponseWriter, name string, run func(ctx context.Context, report Reporter) (string, error)) {
	g.mu.Lock()
	if g.op != nil && !g.op.Done {
		g.mu.Unlock()
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Setup is already busy with " + g.op.Name + "."})
		return
	}
	g.op = &operation{Name: name}
	g.mu.Unlock()
	go func() {
		url, err := run(context.Background(), func(p Progress) { g.broadcast(event{Type: "progress", Data: &p}) })
		g.mu.Lock()
		g.op.Done = true
		g.mu.Unlock()
		if err != nil {
			g.broadcast(event{Type: "error", Message: err.Error()})
			return
		}
		g.broadcast(event{Type: "done", URL: url})
	}()
	writeJSON(w, http.StatusAccepted, map[string]string{"started": name})
}

func (g *gui) handleEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", 500)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	ch := make(chan event, 256)
	g.mu.Lock()
	var replay []event
	if g.op != nil {
		replay = append(replay, g.op.Events...)
	}
	g.listeners[ch] = true
	g.mu.Unlock()
	defer func() { g.mu.Lock(); delete(g.listeners, ch); g.mu.Unlock() }()
	send := func(e event) {
		data, _ := json.Marshal(e)
		fmt.Fprintf(w, "data: %s\n\n", data)
		flusher.Flush()
	}
	for _, e := range replay {
		send(e)
	}
	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case e := <-ch:
			send(e)
		case <-keepalive.C:
			fmt.Fprint(w, ": keepalive\n\n")
			flusher.Flush()
			g.mu.Lock()
			g.lastSeen = time.Now()
			g.mu.Unlock()
		}
	}
}

func (g *gui) handleInstall(w http.ResponseWriter, r *http.Request) {
	var req InstallRequest
	if err := readJSON(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	if err := validSource(req.Source); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	g.start(w, "installing", func(ctx context.Context, report Reporter) (string, error) {
		return g.in.Install(ctx, req, report)
	})
}

func validSource(src Source) error {
	switch src.Kind {
	case "online":
		if release.Repo == "" {
			return errors.New("this installer can only install from an offline file")
		}
	case "file":
		if info, err := os.Stat(src.Path); err != nil || info.IsDir() {
			return errors.New("that offline file wasn't found")
		}
	default:
		return errors.New("choose where to install from")
	}
	return nil
}

func (g *gui) handleUpdate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Source Source `json:"source"`
	}
	if err := readJSON(r, &body); err != nil || validSource(body.Source) != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "choose where to update from"})
		return
	}
	g.start(w, "updating", func(ctx context.Context, report Reporter) (string, error) {
		if err := g.in.Update(ctx, body.Source, report); err != nil {
			return "", err
		}
		return g.portalURL(ctx), nil
	})
}

func (g *gui) portalURL(ctx context.Context) string {
	if ex := g.in.FindExisting(ctx); ex != nil && ex.WebPort > 0 {
		return "http://localhost:" + strconv.Itoa(ex.WebPort)
	}
	return ""
}

func (g *gui) handleRestart(w http.ResponseWriter, r *http.Request) {
	g.start(w, "restarting", func(ctx context.Context, report Reporter) (string, error) {
		if err := g.in.Restart(ctx, report); err != nil {
			return "", err
		}
		return g.portalURL(ctx), nil
	})
}

func (g *gui) handleUninstall(w http.ResponseWriter, r *http.Request) {
	var body struct {
		RemoveData bool `json:"remove_data"`
	}
	_ = readJSON(r, &body)
	g.start(w, "uninstalling", func(ctx context.Context, report Reporter) (string, error) {
		return "", g.in.Uninstall(ctx, body.RemoveData, report)
	})
}

func (g *gui) handleOpen(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL string `json:"url"`
	}
	if readJSON(r, &body) != nil || !strings.HasPrefix(body.URL, "http://localhost:") {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid address"})
		return
	}
	_ = OpenBrowser(body.URL)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
