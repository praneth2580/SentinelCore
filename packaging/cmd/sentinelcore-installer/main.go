// SentinelCore Setup: installs, updates and removes SentinelCore on Windows, macOS and Linux.
//
// Double-click it and setup opens in the browser. On a server, or with --cli, it asks its
// questions in the terminal instead. For scripts:
//
//	sentinelcore-setup install --yes [--port 3000] [--admin-user admin] [--bundle file.scbundle]
//	    (the password comes from SC_ADMIN_PASSWORD or --admin-password-file)
//	sentinelcore-setup update  [--bundle file.scbundle]
//	sentinelcore-setup restart
//	sentinelcore-setup uninstall [--remove-data]
//	sentinelcore-setup status
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"syscall"

	"sentinelcore/packaging/internal/release"
	"sentinelcore/packaging/internal/stack"
)

type Options struct {
	Command      string
	CLI          bool
	Yes          bool
	NoBrowser    bool
	Bundle       string
	Project      string
	Port         int
	RTSPPort     int
	WebRTCPort   int
	AdminUser    string
	PasswordFile string
	RemoveData   bool
	TimeZone     string
}

func parse(args []string) (*Options, error) {
	o := &Options{Command: ""}
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		o.Command, args = args[0], args[1:]
	}
	fs := flag.NewFlagSet("sentinelcore-setup", flag.ContinueOnError)
	fs.BoolVar(&o.CLI, "cli", false, "ask in the terminal instead of opening the browser")
	fs.BoolVar(&o.Yes, "yes", false, "don't ask; use the flags and defaults")
	fs.BoolVar(&o.NoBrowser, "no-browser", false, "print the setup page's address instead of opening it")
	fs.StringVar(&o.Bundle, "bundle", "", "install or update from this offline file (.scbundle)")
	fs.StringVar(&o.Project, "name", "sentinelcore", "name of the installation (to run more than one)")
	fs.IntVar(&o.Port, "port", 0, "port for the portal (default 3000, or the next free one)")
	fs.IntVar(&o.RTSPPort, "rtsp-port", 0, "port for camera streams (default 8554)")
	fs.IntVar(&o.WebRTCPort, "webrtc-port", 0, "UDP port for live video (default 8189)")
	fs.StringVar(&o.AdminUser, "admin-user", "admin", "username of the first Administrator")
	fs.StringVar(&o.PasswordFile, "admin-password-file", "", "file holding the Administrator's password (or set SC_ADMIN_PASSWORD)")
	fs.BoolVar(&o.RemoveData, "remove-data", false, "with uninstall: also delete recordings, pictures, the database and settings")
	fs.StringVar(&o.TimeZone, "time-zone", "", "time zone, such as Europe/London (default: this computer's)")
	fs.Usage = func() {
		fmt.Fprintf(fs.Output(), "SentinelCore Setup %s\n\nUsage: sentinelcore-setup [install|update|restart|uninstall|status] [flags]\n\n", release.Version)
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return nil, err
	}
	if !stack.ProjectRe.MatchString(o.Project) {
		return nil, fmt.Errorf("--name may only use lower-case letters, digits, - and _")
	}
	return o, nil
}

// hasDesktop reports whether a browser can be opened for the setup page.
func hasDesktop() bool {
	switch runtime.GOOS {
	case "windows", "darwin":
		return true
	}
	return os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != ""
}

func main() {
	opts, err := parse(os.Args[1:])
	if err != nil {
		os.Exit(2)
	}
	if opts.Command == "version" {
		fmt.Println(release.Version)
		return
	}
	in := NewInstaller(opts.Project)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if opts.Command == "" && !opts.CLI && !opts.Yes && hasDesktop() {
		if err := runGUI(ctx, in, opts); err != nil {
			fmt.Fprintln(os.Stderr, "Setup couldn't start:", err)
			pauseOnWindows()
			os.Exit(1)
		}
		return
	}
	if err := runCLI(ctx, in, opts); err != nil {
		fmt.Fprintln(os.Stderr, "\n"+red("✗ ")+err.Error())
		pauseOnWindows()
		os.Exit(1)
	}
}

// A double-clicked console window on Windows closes at once; keep errors readable.
func pauseOnWindows() {
	if runtime.GOOS == "windows" {
		fmt.Print("\nPress Enter to close.")
		fmt.Scanln()
	}
}
