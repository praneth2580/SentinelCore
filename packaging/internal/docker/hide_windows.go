//go:build windows

package docker

import (
	"os/exec"
	"syscall"
)

// Keeps a console window from flashing up for each docker command.
func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
}
