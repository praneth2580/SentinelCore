package main

import (
	_ "embed"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

//go:embed ui/icon.png
var iconPNG []byte

// shortcutPaths are where the "SentinelCore" shortcut to the portal goes on this system.
func shortcutPaths() (shortcut, icon string) {
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "windows":
		return filepath.Join(os.Getenv("APPDATA"), `Microsoft\Windows\Start Menu\Programs\SentinelCore.url`), ""
	case "darwin":
		return filepath.Join(home, "Desktop", "SentinelCore.webloc"), ""
	}
	return filepath.Join(home, ".local/share/applications/sentinelcore.desktop"), filepath.Join(home, ".local/share/icons/hicolor/192x192/apps/sentinelcore.png")
}

// CreateShortcut adds a Start menu entry (Windows), a Desktop link (macOS) or an app-menu entry
// (Linux) that opens the portal.
func CreateShortcut(url string) error {
	if os.Getenv("SC_NO_SHORTCUT") != "" {
		return nil
	}
	path, icon := shortcutPaths()
	if path == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	var body string
	switch runtime.GOOS {
	case "windows":
		body = "[InternetShortcut]\r\nURL=" + url + "\r\n"
	case "darwin":
		body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>URL</key><string>` + url + `</string></dict></plist>
`
	default:
		if icon != "" && os.MkdirAll(filepath.Dir(icon), 0o755) == nil {
			_ = os.WriteFile(icon, iconPNG, 0o644)
		}
		body = fmt.Sprintf("[Desktop Entry]\nType=Link\nName=SentinelCore\nComment=Your cameras, recordings and alerts\nURL=%s\nIcon=sentinelcore\n", url)
	}
	return os.WriteFile(path, []byte(body), 0o644)
}

func RemoveShortcut() {
	if os.Getenv("SC_NO_SHORTCUT") != "" {
		return
	}
	path, icon := shortcutPaths()
	if path != "" {
		os.Remove(path)
	}
	if icon != "" {
		os.Remove(icon)
	}
}

// OpenBrowser opens a web address in the default browser.
func OpenBrowser(url string) error {
	switch runtime.GOOS {
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	case "darwin":
		return exec.Command("open", url).Start()
	}
	return exec.Command("xdg-open", url).Start()
}
