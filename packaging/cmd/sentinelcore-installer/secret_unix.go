//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
)

// readSecret reads a line without showing it.
func readSecret() (string, error) {
	off := exec.Command("stty", "-echo")
	off.Stdin = os.Stdin
	echoOff := off.Run() == nil
	line, err := stdin.ReadString('\n')
	if echoOff {
		on := exec.Command("stty", "echo")
		on.Stdin = os.Stdin
		_ = on.Run()
		fmt.Println()
	}
	return strings.TrimRight(line, "\r\n"), err
}
