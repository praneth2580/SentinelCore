//go:build windows

package main

import (
	"fmt"
	"os"
	"strings"
	"syscall"
	"unsafe"
)

// readSecret reads a line without showing it.
func readSecret() (string, error) {
	kernel := syscall.NewLazyDLL("kernel32.dll")
	getMode, setMode := kernel.NewProc("GetConsoleMode"), kernel.NewProc("SetConsoleMode")
	h := uintptr(os.Stdin.Fd())
	var mode uint32
	if r, _, _ := getMode.Call(h, uintptr(unsafe.Pointer(&mode))); r != 0 {
		const enableEchoInput = 0x0004
		setMode.Call(h, uintptr(mode&^enableEchoInput))
		defer func() { setMode.Call(h, uintptr(mode)); fmt.Println() }()
	}
	line, err := stdin.ReadString('\n')
	return strings.TrimRight(line, "\r\n"), err
}
