package stack

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// A Job is one install or update, recorded in /data/jobs/<id>.json as it runs, so the portal can
// show progress and the updater that starts after an update knows how it went.

type StepState string

const (
	StepPending StepState = "pending"
	StepRunning StepState = "running"
	StepDone    StepState = "done"
	StepFailed  StepState = "failed"
	StepSkipped StepState = "skipped"
)

type Step struct {
	ID    string    `json:"id"`
	Label string    `json:"label"`
	State StepState `json:"state"`
}

type JobState string

const (
	JobRunning     JobState = "running"
	JobSucceeded   JobState = "succeeded"
	JobFailed      JobState = "failed"
	JobRolledBack  JobState = "rolled_back"
	JobInterrupted JobState = "interrupted"
)

type JobRecord struct {
	ID         string     `json:"id"`
	Kind       string     `json:"kind"` // "install" or "update"
	From       string     `json:"from,omitempty"`
	To         string     `json:"to"`
	Source     string     `json:"source,omitempty"` // "online" or "file"
	State      JobState   `json:"state"`
	Steps      []Step     `json:"steps"`
	Message    string     `json:"message"`
	Error      string     `json:"error,omitempty"`
	Log        []string   `json:"log"`
	StartedAt  time.Time  `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
}

type Job struct {
	JobRecord
	mu   sync.Mutex
	path string
	// Called after every change (the manager prints progress for the installer).
	onChange func(*Job, string)
}

func NewJobID() string {
	return time.Now().UTC().Format("20060102-150405") + "-" + randomHex(3)
}

func newJob(dataDir, id, kind, from, to, source string, steps []Step, onChange func(*Job, string)) *Job {
	for i := range steps {
		steps[i].State = StepPending
	}
	j := &Job{JobRecord: JobRecord{ID: id, Kind: kind, From: from, To: to, Source: source, State: JobRunning, Steps: steps,
		StartedAt: time.Now().UTC(), Log: []string{}}, path: filepath.Join(dataDir, "jobs", id+".json"), onChange: onChange}
	_ = os.MkdirAll(filepath.Dir(j.path), 0o700)
	j.save("")
	j.changed("")
	return j
}

// save writes the record (the caller holds mu), then reports the change once mu is released.
func (j *Job) save(line string) {
	writeRecord(j.path, &j.JobRecord)
}

func (j *Job) changed(line string) {
	if j.onChange != nil {
		j.onChange(j, line)
	}
}

func (j *Job) Logf(line string) {
	j.mu.Lock()
	j.Log = append(j.Log, time.Now().UTC().Format("15:04:05")+"  "+line)
	if len(j.Log) > 300 {
		j.Log = j.Log[len(j.Log)-300:]
	}
	j.save(line)
	j.mu.Unlock()
	// Outside the lock: the callback reads the job through Snapshot.
	j.changed(line)
}

// Begin marks a step as running (and any running step before it as done).
func (j *Job) Begin(id, message string) {
	j.mu.Lock()
	for i := range j.Steps {
		if j.Steps[i].State == StepRunning {
			j.Steps[i].State = StepDone
		}
		if j.Steps[i].ID == id {
			j.Steps[i].State = StepRunning
		}
	}
	j.Message = message
	j.mu.Unlock()
	j.Logf(message)
}

func (j *Job) Finish(state JobState, message string, err error) {
	j.mu.Lock()
	now := time.Now().UTC()
	j.State, j.Message, j.FinishedAt = state, message, &now
	for i := range j.Steps {
		switch {
		case j.Steps[i].State == StepRunning && (state == JobSucceeded || state == JobRolledBack):
			// A rolled-back job ends on its rollback step, which worked.
			j.Steps[i].State = StepDone
		case j.Steps[i].State == StepRunning:
			j.Steps[i].State = StepFailed
		case j.Steps[i].State == StepPending && state == JobSucceeded:
			j.Steps[i].State = StepDone
		case j.Steps[i].State == StepPending:
			j.Steps[i].State = StepSkipped
		}
	}
	if err != nil {
		j.Error = err.Error()
	}
	j.mu.Unlock()
	j.Logf(message)
}

// AddStep appends a step (used when an update has to be rolled back). The step that was running
// when it went wrong is marked failed, and the remaining ones skipped.
func (j *Job) AddStep(id, label string) {
	j.mu.Lock()
	for i := range j.Steps {
		switch j.Steps[i].State {
		case StepRunning:
			j.Steps[i].State = StepFailed
		case StepPending:
			j.Steps[i].State = StepSkipped
		}
	}
	j.Steps = append(j.Steps, Step{ID: id, Label: label, State: StepPending})
	j.mu.Unlock()
}

func writeRecord(path string, r *JobRecord) {
	data, _ := json.MarshalIndent(r, "", "  ")
	tmp := path + ".tmp"
	if os.WriteFile(tmp, data, 0o600) == nil {
		_ = os.Rename(tmp, path)
	}
}

// Snapshot returns a copy that's safe to use while the job runs.
func (j *Job) Snapshot() JobRecord {
	j.mu.Lock()
	defer j.mu.Unlock()
	c := j.JobRecord
	c.Steps = append([]Step(nil), j.Steps...)
	c.Log = append([]string(nil), j.Log...)
	return c
}

// ListJobs returns recorded jobs, newest first.
func ListJobs(dataDir string) []JobRecord {
	files, _ := filepath.Glob(filepath.Join(dataDir, "jobs", "*.json"))
	var jobs []JobRecord
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		var j JobRecord
		if json.Unmarshal(data, &j) == nil && j.ID != "" {
			jobs = append(jobs, j)
		}
	}
	sort.Slice(jobs, func(a, b int) bool { return jobs[a].ID > jobs[b].ID })
	return jobs
}

// SaveJob rewrites a recorded job (used to mark one that died without finishing).
func SaveJob(dataDir string, j JobRecord) {
	if strings.ContainsAny(j.ID, "/\\.") || j.ID == "" {
		return
	}
	writeRecord(filepath.Join(dataDir, "jobs", j.ID+".json"), &j)
}

// LoadJob reopens a recorded job to carry on with it (the updater records the download, then
// the update container picks the same job up).
func LoadJob(dataDir, id string, onChange func(*Job, string)) (*Job, error) {
	if strings.ContainsAny(id, "/\\.") || id == "" {
		return nil, os.ErrNotExist
	}
	path := filepath.Join(dataDir, "jobs", id+".json")
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	j := &Job{path: path, onChange: onChange}
	if err := json.Unmarshal(data, &j.JobRecord); err != nil {
		return nil, err
	}
	return j, nil
}

// StartJob records a new job.
func StartJob(dataDir, kind, from, to, source string, steps []Step, onChange func(*Job, string)) *Job {
	return newJob(dataDir, NewJobID(), kind, from, to, source, steps, onChange)
}
