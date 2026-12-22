// Package docker runs the docker command-line tool. Both the installer (on the user's computer)
// and the manager (in a container, with the Docker socket) drive Docker through it.
package docker

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

type CLI struct {
	// Bin is the docker executable.
	Bin string
}

// Find locates docker. Apps started from the macOS Finder or a Windows shortcut get a short PATH,
// so the usual install folders are searched too.
func Find() (CLI, error) {
	if p, err := exec.LookPath("docker"); err == nil {
		return CLI{Bin: p}, nil
	}
	home, _ := os.UserHomeDir()
	var candidates []string
	switch runtime.GOOS {
	case "darwin":
		candidates = []string{"/usr/local/bin/docker", "/opt/homebrew/bin/docker", filepath.Join(home, ".docker/bin/docker"),
			"/Applications/Docker.app/Contents/Resources/bin/docker", filepath.Join(home, ".orbstack/bin/docker"), filepath.Join(home, ".rd/bin/docker")}
	case "windows":
		candidates = []string{`C:\Program Files\Docker\Docker\resources\bin\docker.exe`, filepath.Join(home, `.rd\bin\docker.exe`)}
	default:
		candidates = []string{"/usr/bin/docker", "/usr/local/bin/docker", "/snap/bin/docker", filepath.Join(home, "bin/docker")}
	}
	for _, c := range candidates {
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return CLI{Bin: c}, nil
		}
	}
	return CLI{}, errors.New("docker not found")
}

func (c CLI) command(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, c.Bin, args...)
	// docker's helpers (credential stores, compose plugin) live next to it.
	cmd.Env = append(os.Environ(), "PATH="+filepath.Dir(c.Bin)+string(os.PathListSeparator)+os.Getenv("PATH"))
	hideWindow(cmd)
	return cmd
}

// Run runs docker and returns its trimmed output. The error includes what docker printed.
func (c CLI) Run(ctx context.Context, args ...string) (string, error) {
	return c.RunInput(ctx, nil, args...)
}

func (c CLI) RunInput(ctx context.Context, stdin io.Reader, args ...string) (string, error) {
	cmd := c.command(ctx, args...)
	cmd.Stdin = stdin
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	err := cmd.Run()
	text := strings.TrimSpace(out.String())
	if err != nil {
		if text == "" {
			text = err.Error()
		}
		return text, fmt.Errorf("docker %s: %s", firstArgs(args), lastLines(text, 6))
	}
	return text, nil
}

// Stream runs docker, calling onLine for each line it prints (stdout and stderr).
func (c CLI) Stream(ctx context.Context, stdin io.Reader, onLine func(string), args ...string) error {
	cmd := c.command(ctx, args...)
	cmd.Stdin = stdin
	pr, pw := io.Pipe()
	cmd.Stdout = pw
	cmd.Stderr = pw
	var tail []string
	done := make(chan struct{})
	go func() {
		defer close(done)
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		sc.Split(scanLinesOrCR)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line == "" {
				continue
			}
			tail = append(tail, line)
			if len(tail) > 6 {
				tail = tail[1:]
			}
			if onLine != nil {
				onLine(line)
			}
		}
		io.Copy(io.Discard, pr)
	}()
	if err := cmd.Start(); err != nil {
		pw.Close()
		<-done
		return err
	}
	err := cmd.Wait()
	pw.Close()
	<-done
	if err != nil {
		return fmt.Errorf("docker %s: %s", firstArgs(args), strings.Join(tail, " / "))
	}
	return nil
}

// Progress output uses carriage returns to redraw a line; treat them as line ends.
func scanLinesOrCR(data []byte, atEOF bool) (int, []byte, error) {
	for i, b := range data {
		if b == '\n' || b == '\r' {
			return i + 1, data[:i], nil
		}
	}
	if atEOF && len(data) > 0 {
		return len(data), data, nil
	}
	return 0, nil, nil
}

func firstArgs(args []string) string {
	var out []string
	for _, a := range args {
		if strings.HasPrefix(a, "-") || len(out) == 2 {
			break
		}
		out = append(out, a)
	}
	return strings.Join(out, " ")
}

func lastLines(text string, n int) string {
	lines := strings.Split(text, "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, " / ")
}

// ImageExists reports whether an image is in the local store.
func (c CLI) ImageExists(ctx context.Context, ref string) bool {
	_, err := c.Run(ctx, "image", "inspect", "--format", "{{.Id}}", ref)
	return err == nil
}

// RepoDigests lists the registry digests of a local image (empty for images that were never pulled).
func (c CLI) RepoDigests(ctx context.Context, ref string) []string {
	out, err := c.Run(ctx, "image", "inspect", "--format", "{{range .RepoDigests}}{{println .}}{{end}}", ref)
	if err != nil {
		return nil
	}
	return strings.Fields(out)
}

// RunOut runs docker with stdout going to w (for data, such as a database dump) and stderr kept for errors.
func (c CLI) RunOut(ctx context.Context, w io.Writer, stdin io.Reader, args ...string) error {
	cmd := c.command(ctx, args...)
	cmd.Stdin = stdin
	cmd.Stdout = w
	var errOut bytes.Buffer
	cmd.Stderr = &errOut
	if err := cmd.Run(); err != nil {
		text := strings.TrimSpace(errOut.String())
		if text == "" {
			text = err.Error()
		}
		return fmt.Errorf("docker %s: %s", firstArgs(args), lastLines(text, 6))
	}
	return nil
}
