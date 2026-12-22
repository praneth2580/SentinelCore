// scmanager runs inside the sentinelcore-manager image, with the Docker socket, the config volume
// at /config and its own volume at /data.
//
//	scmanager serve                     the updater the portal talks to (a service of the stack)
//	scmanager install                   first install; settings as JSON on stdin (run by the installer)
//	scmanager save-release              store a release manifest given as JSON on stdin, after checking it
//	scmanager apply --to V [--job ID]   update to release V, whose images are already present
//	scmanager restart                   start everything and apply .env changes
//	scmanager uninstall [--remove-data]
//	scmanager version
//
// install, apply, restart and uninstall print one JSON object per line as they go, for the installer.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"sentinelcore/packaging/internal/docker"
	"sentinelcore/packaging/internal/release"
	"sentinelcore/packaging/internal/stack"
)

type progressLine struct {
	Line    string         `json:"line,omitempty"`
	Message string         `json:"message,omitempty"`
	State   stack.JobState `json:"state,omitempty"`
	Steps   []stack.Step   `json:"steps,omitempty"`
	Error   string         `json:"error,omitempty"`
	Done    bool           `json:"done,omitempty"`
}

func emit(p progressLine) {
	data, _ := json.Marshal(p)
	fmt.Println(string(data))
}

func printJob(j *stack.Job, line string) {
	s := j.Snapshot()
	emit(progressLine{Line: line, Message: s.Message, State: s.State, Steps: s.Steps, Error: s.Error})
}

func fail(err error) {
	emit(progressLine{Error: err.Error(), Done: true})
	os.Exit(1)
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: scmanager serve|install|save-release|apply|restart|uninstall|version")
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if os.Args[1] == "version" {
		fmt.Println(release.Version)
		return
	}
	project := os.Getenv("SC_PROJECT")
	if !stack.ProjectRe.MatchString(project) {
		fail(errors.New("SC_PROJECT must name the installation"))
	}
	cli, err := docker.Find()
	if err != nil {
		fail(err)
	}
	st := stack.New(cli, project)
	args := os.Args[2:]

	switch os.Args[1] {
	case "serve":
		if err := serve(ctx, st); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}

	case "install":
		var set stack.Settings
		if err := json.NewDecoder(os.Stdin).Decode(&set); err != nil {
			fail(fmt.Errorf("reading the settings: %w", err))
		}
		set.Project = project
		job := stack.StartJob(st.DataDir, "install", "", set.Version, "", stack.InstallSteps(), printJob)
		if err := st.Install(ctx, set, job); err != nil {
			job.Finish(stack.JobFailed, "SentinelCore couldn't be installed", err)
			fail(err)
		}
		job.Finish(stack.JobSucceeded, "SentinelCore "+set.Version+" is installed and running", nil)
		emit(progressLine{Done: true, State: stack.JobSucceeded})

	case "save-release":
		var in struct {
			Manifest  string `json:"manifest"`
			Signature string `json:"signature"`
		}
		if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil {
			fail(err)
		}
		m, err := saveRelease(st, []byte(in.Manifest), []byte(in.Signature))
		if err != nil {
			fail(err)
		}
		emit(progressLine{Done: true, Message: "Release " + m.Version + " saved"})

	case "apply":
		fs := flag.NewFlagSet("apply", flag.ExitOnError)
		to := fs.String("to", "", "version to update to")
		jobID := fs.String("job", "", "job recorded by the updater")
		source := fs.String("source", "file", "online or file")
		_ = fs.Parse(args)
		m, err := loadRelease(st, *to)
		if err != nil {
			fail(err)
		}
		from := st.CurrentVersion()
		if release.Compare(m.Version, from) <= 0 {
			fail(fmt.Errorf("version %s is already installed (or newer)", from))
		}
		var job *stack.Job
		if *jobID != "" {
			if job, err = stack.LoadJob(st.DataDir, *jobID, printJob); err != nil {
				fail(fmt.Errorf("job %s: %w", *jobID, err))
			}
		} else {
			job = stack.StartJob(st.DataDir, "update", from, m.Version, *source, stack.UpdateSteps(), printJob)
		}
		err = st.Apply(ctx, job, m)
		var rb *stack.RolledBack
		switch {
		case errors.As(err, &rb):
			job.Finish(stack.JobRolledBack, "The update didn't work, so SentinelCore went back to version "+rb.Version, err)
			fail(err)
		case err != nil:
			job.Finish(stack.JobFailed, "The update failed", err)
			fail(err)
		}
		job.Finish(stack.JobSucceeded, "Updated to version "+m.Version, nil)
		emit(progressLine{Done: true, State: stack.JobSucceeded})

	case "restart":
		if err := st.Restart(ctx, func(l string) { emit(progressLine{Line: l}) }); err != nil {
			fail(err)
		}
		if err := st.WaitHealthy(ctx, st.CurrentVersion(), 4*time.Minute, func(l string) { emit(progressLine{Line: l}) }); err != nil {
			fail(err)
		}
		emit(progressLine{Done: true, State: stack.JobSucceeded, Message: "SentinelCore is running"})

	case "uninstall":
		fs := flag.NewFlagSet("uninstall", flag.ExitOnError)
		removeData := fs.Bool("remove-data", false, "also delete recordings, pictures and the database")
		_ = fs.Parse(args)
		if err := st.Uninstall(ctx, *removeData, func(l string) { emit(progressLine{Line: l}) }); err != nil {
			fail(err)
		}
		emit(progressLine{Done: true, State: stack.JobSucceeded})

	default:
		fail(fmt.Errorf("unknown command %q", os.Args[1]))
	}
}
