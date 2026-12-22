package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"

	"sentinelcore/packaging/internal/release"
	"sentinelcore/packaging/internal/stack"
)

// The terminal version of setup, for servers and scripts.

var stdin = bufio.NewReader(os.Stdin)

func colour() bool {
	info, err := os.Stdout.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0 && runtime.GOOS != "windows" && os.Getenv("NO_COLOR") == ""
}

func paint(code, s string) string {
	if !colour() {
		return s
	}
	return "\033[" + code + "m" + s + "\033[0m"
}

func red(s string) string   { return paint("31", s) }
func green(s string) string { return paint("32", s) }
func amber(s string) string { return paint("33", s) }
func dim(s string) string   { return paint("2", s) }
func bold(s string) string  { return paint("1", s) }

func ask(question, def string) string {
	if def != "" {
		fmt.Printf("%s %s: ", question, dim("["+def+"]"))
	} else {
		fmt.Printf("%s: ", question)
	}
	line, _ := stdin.ReadString('\n')
	line = strings.TrimSpace(line)
	if line == "" {
		return def
	}
	return line
}

func askInt(question string, def int) int {
	for {
		v := ask(question, strconv.Itoa(def))
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n < 65536 {
			return n
		}
		fmt.Println(red("  Enter a number between 1 and 65535."))
	}
}

func confirm(question string, def bool) bool {
	d := "y/N"
	if def {
		d = "Y/n"
	}
	v := strings.ToLower(ask(question, d))
	if v == strings.ToLower(d) {
		return def
	}
	return v == "y" || v == "yes"
}

// cliReporter prints progress: step changes as headings, everything else dimmed.
func cliReporter() Reporter {
	lastMsg, lastPct := "", -2
	return func(p Progress) {
		if p.Message != "" && p.Message != lastMsg {
			fmt.Println(amber("→ ") + p.Message)
			lastMsg, lastPct = p.Message, -2
		}
		if p.Percent > 0 && p.Percent != lastPct && p.Percent%10 == 0 {
			fmt.Println(dim(fmt.Sprintf("  %d%%", p.Percent)))
			lastPct = p.Percent
		}
		if p.Line != "" {
			fmt.Println(dim("  " + p.Line))
		}
	}
}

func printChecks(checks []Check) bool {
	ok := true
	for _, c := range checks {
		switch {
		case c.OK && c.Warn:
			fmt.Printf("%s %s  %s\n", amber("!"), c.Label, dim(c.Detail))
		case c.OK:
			fmt.Printf("%s %s  %s\n", green("✓"), c.Label, dim(c.Detail))
		default:
			ok = false
			fmt.Printf("%s %s  %s\n", red("✗"), c.Label, c.Detail)
			if c.Fix != "" {
				fmt.Println("    " + c.Fix)
			}
			if c.Link != "" {
				fmt.Println("    " + c.Link)
			}
		}
	}
	return ok
}

func (o *Options) source() (Source, error) {
	if o.Bundle != "" {
		if _, err := os.Stat(o.Bundle); err != nil {
			return Source{}, fmt.Errorf("offline file %s wasn't found", o.Bundle)
		}
		return Source{Kind: "file", Path: o.Bundle}, nil
	}
	if found := FindBundles(); len(found) > 0 {
		newest := found[0]
		for _, f := range found {
			if strings.Compare(f, newest) > 0 {
				newest = f
			}
		}
		if o.Yes || confirm("Use the offline file "+newest+"?", true) {
			return Source{Kind: "file", Path: newest}, nil
		}
	}
	if release.Repo == "" {
		return Source{}, errors.New("this installer can only install from an offline file: pass --bundle")
	}
	return Source{Kind: "online"}, nil
}

func password(o *Options) (string, error) {
	if v := os.Getenv("SC_ADMIN_PASSWORD"); v != "" {
		return v, nil
	}
	if o.PasswordFile != "" {
		data, err := os.ReadFile(o.PasswordFile)
		if err != nil {
			return "", err
		}
		return strings.TrimRight(string(data), "\r\n"), nil
	}
	if o.Yes {
		return "", errors.New("set SC_ADMIN_PASSWORD or pass --admin-password-file")
	}
	for {
		fmt.Printf("Password %s: ", dim(fmt.Sprintf("(at least %d characters)", stack.MinPasswordLength)))
		first, err := readSecret()
		if err != nil {
			return "", err
		}
		if len(first) < stack.MinPasswordLength {
			fmt.Println(red(fmt.Sprintf("  Use at least %d characters.", stack.MinPasswordLength)))
			continue
		}
		fmt.Print("Password again: ")
		second, err := readSecret()
		if err != nil {
			return "", err
		}
		if first != second {
			fmt.Println(red("  The passwords don't match."))
			continue
		}
		return first, nil
	}
}

func runCLI(ctx context.Context, in *Installer, o *Options) error {
	fmt.Println(bold("SentinelCore Setup ") + dim(release.Version))
	fmt.Println()
	report := cliReporter()

	switch o.Command {
	case "status":
		ex := in.FindExisting(ctx)
		if ex == nil {
			fmt.Println("SentinelCore isn't installed (name: " + in.Project + ").")
			return nil
		}
		state := "stopped"
		if ex.Running {
			state = "running"
		}
		fmt.Printf("SentinelCore %s is installed and %s.\n", ex.Version, state)
		if ex.WebPort > 0 {
			printAddresses(ex.WebPort)
		}
		return nil
	case "update":
		src, err := o.source()
		if err != nil {
			return err
		}
		if err := in.Update(ctx, src, report); err != nil {
			return err
		}
		fmt.Println("\n" + green("✓ ") + "SentinelCore is updated.")
		return nil
	case "restart":
		if err := in.Restart(ctx, report); err != nil {
			return err
		}
		fmt.Println("\n" + green("✓ ") + "SentinelCore is running.")
		return nil
	case "uninstall":
		if !o.Yes {
			what := "SentinelCore's containers (your recordings, pictures, database and settings stay)"
			if o.RemoveData {
				what = "SentinelCore AND ALL its recordings, pictures, users and settings"
			}
			if !confirm("Remove "+what+"?", false) {
				return nil
			}
		}
		if err := in.Uninstall(ctx, o.RemoveData, report); err != nil {
			return err
		}
		fmt.Println("\n" + green("✓ ") + "SentinelCore was removed.")
		return nil
	case "", "install":
	default:
		return fmt.Errorf("unknown command %q (use install, update, restart, uninstall or status)", o.Command)
	}

	// Install, or offer what can be done with an existing installation.
	if ex := in.FindExisting(ctx); ex != nil {
		fmt.Printf("SentinelCore %s is already installed.\n", ex.Version)
		if o.Yes || o.Command == "install" {
			return errors.New("already installed; use update, restart or uninstall")
		}
		fmt.Println("  1  Update it\n  2  Restart it\n  3  Remove it (keep recordings and settings)\n  4  Remove it and everything it stored\n  5  Quit")
		switch ask("Choose", "5") {
		case "1":
			o.Command = "update"
		case "2":
			o.Command = "restart"
		case "3":
			o.Command = "uninstall"
		case "4":
			o.Command, o.RemoveData = "uninstall", true
		default:
			return nil
		}
		return runCLI(ctx, in, o)
	}

	fmt.Println("Checking this computer")
	ports := DefaultPorts()
	if o.Port > 0 {
		ports.Web = o.Port
	}
	if o.RTSPPort > 0 {
		ports.RTSP = o.RTSPPort
	}
	if o.WebRTCPort > 0 {
		ports.WebRTC = o.WebRTCPort
	}
	checks, _ := in.Checks(ctx, nil)
	if !printChecks(checks) {
		return errors.New("fix the problems above, then run setup again")
	}

	req := InstallRequest{AdminUsername: o.AdminUser, Ports: ports, TimeZone: o.TimeZone}
	if req.TimeZone == "" {
		req.TimeZone = HostTimeZone()
	}
	if !o.Yes {
		fmt.Println("\nYour Administrator account")
		req.AdminUsername = ask("Username", o.AdminUser)
	}
	pw, err := password(o)
	if err != nil {
		return err
	}
	req.AdminPassword = pw
	if !o.Yes {
		fmt.Println("\nPorts " + dim("(press Enter to keep each)"))
		req.Ports.Web = askInt("Portal", ports.Web)
		req.Ports.RTSP = askInt("Camera streams (RTSP)", ports.RTSP)
		req.Ports.WebRTC = askInt("Live video (WebRTC, UDP)", ports.WebRTC)
		req.TimeZone = ask("Time zone", req.TimeZone)
	}
	if req.Source, err = o.source(); err != nil {
		return err
	}
	fmt.Println()
	url, err := in.Install(ctx, req, report)
	if err != nil {
		return err
	}
	fmt.Println("\n" + green("✓ ") + bold("SentinelCore is installed and running."))
	printAddresses(req.Ports.Web)
	_ = url
	return nil
}

func printAddresses(port int) {
	fmt.Printf("  On this computer:      http://localhost:%d\n", port)
	for _, a := range LANAddresses() {
		fmt.Printf("  From other devices:    http://%s:%d\n", a, port)
	}
}
