package sim

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// MaxNetStreamPacketRate mirrors netsim.py's MAX_STREAM_PACKET_RATE.
const MaxNetStreamPacketRate = 150.0

// ScenarioError is an invalid network scenario, as reported by netsim.py.
type ScenarioError struct{ Msg string }

func (e *ScenarioError) Error() string { return e.Msg }

// Summary is netsim.py --validate output.
type Summary struct {
	OK             bool    `json:"ok"`
	Nodes          int     `json:"nodes"`
	Links          int     `json:"links"`
	Flows          int     `json:"flows"`
	OfferedPackets float64 `json:"offered_packets"`
	PeakRate       float64 `json:"peak_rate"`
}

// PartitionPlan is the deterministic network placement and lock-step timing plan.
type PartitionPlan struct {
	OK         bool           `json:"ok"`
	Parts      int            `json:"parts"`
	Assignment map[string]int `json:"assignment"`
	CutLinks   []string       `json:"cut_links"`
	Lookahead  float64        `json:"lookahead"`
	Windows    int            `json:"windows"`
	Load       []int          `json:"load"`
	// WindowCost is the per-window cost (seconds) the plan was chosen for, when one was given.
	WindowCost *float64 `json:"window_cost,omitempty"`
}

// Network runs sim/netsim.py for validation and live streams. Scenarios
// travel on stdin; only numbers are passed as arguments.
type Network struct {
	Python string
	Script string // path to netsim.py
	// Command builds the subprocess; nil means exec.CommandContext.
	Command func(ctx context.Context, name string, args ...string) *exec.Cmd
}

func (n *Network) command(ctx context.Context, args ...string) *exec.Cmd {
	if n.Command != nil {
		return n.Command(ctx, n.Python, append([]string{n.Script}, args...)...)
	}
	return exec.CommandContext(ctx, n.Python, append([]string{n.Script}, args...)...)
}

// Validate checks a scenario against the live-stream limits with netsim.py
// --validate. An invalid scenario returns *ScenarioError.
func (n *Network) Validate(ctx context.Context, scenario []byte) (Summary, error) {
	return n.validate(ctx, scenario, "--validate")
}

// BatchValidator checks scenarios for averaged runs, whose copies may be as
// large as a split run's networks (netsim.py --validate --large).
type BatchValidator struct{ *Network }

func (v BatchValidator) Validate(ctx context.Context, scenario []byte) (Summary, error) {
	return v.validate(ctx, scenario, "--validate", "--large")
}

func (n *Network) validate(ctx context.Context, scenario []byte, args ...string) (Summary, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var out []byte
	err := pipeLines(ctx, ctx, 15*time.Second, n.command(ctx, args...), scenario, maxStreamLine, func(line []byte) error {
		out = append([]byte(nil), line...)
		return nil
	})
	if err != nil {
		msg := err.Error()
		if i := strings.Index(msg, "invalid scenario: "); i >= 0 {
			return Summary{}, &ScenarioError{Msg: msg[i+len("invalid scenario: "):]}
		}
		return Summary{}, err
	}
	var s Summary
	if err := json.Unmarshal(out, &s); err != nil || !s.OK {
		return Summary{}, errors.New("network validator returned no result")
	}
	return s, nil
}

// Plan validates a partitioned scenario and returns its deterministic plan.
func (n *Network) Plan(ctx context.Context, scenario []byte, parts int) (PartitionPlan, error) {
	return n.plan(ctx, scenario, parts, -1)
}

// PlanForCost plans for the time one lock-step window costs between the
// nodes (windowCost seconds, mostly their round trip): the planner then
// trades partition balance against window count to minimize wall time.
func (n *Network) PlanForCost(ctx context.Context, scenario []byte, parts int, windowCost float64) (PartitionPlan, error) {
	if !(windowCost >= 0 && windowCost <= 10) {
		return PartitionPlan{}, &ScenarioError{Msg: "window cost must be between 0 and 10 seconds"}
	}
	return n.plan(ctx, scenario, parts, windowCost)
}

func (n *Network) plan(ctx context.Context, scenario []byte, parts int, windowCost float64) (PartitionPlan, error) {
	if parts < 1 {
		return PartitionPlan{}, &ScenarioError{Msg: "parts must be a positive integer"}
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var out []byte
	args := []string{"--plan", "--parts", strconv.Itoa(parts)}
	if windowCost >= 0 {
		args = append(args, "--window-cost", strconv.FormatFloat(windowCost, 'g', -1, 64))
	}
	err := pipeLines(ctx, ctx, 15*time.Second, n.command(ctx, args...), scenario, maxStreamLine, func(line []byte) error {
		out = append([]byte(nil), line...)
		return nil
	})
	if err != nil {
		msg := err.Error()
		if i := strings.Index(msg, "invalid scenario: "); i >= 0 {
			return PartitionPlan{}, &ScenarioError{Msg: msg[i+len("invalid scenario: "):]}
		}
		return PartitionPlan{}, err
	}
	var plan PartitionPlan
	if err := json.Unmarshal(out, &plan); err != nil || !plan.OK {
		return PartitionPlan{}, errors.New("network planner returned no result")
	}
	if plan.Parts != parts || plan.Lookahead <= 0 || plan.Windows < 1 ||
		len(plan.Assignment) == 0 || len(plan.Load) != parts {
		return PartitionPlan{}, errors.New("network planner returned an invalid plan")
	}
	return plan, nil
}

// Merge combines raw partition-owned state into the canonical network metrics.
func (n *Network) Merge(ctx context.Context, scenario []byte, states []json.RawMessage) (json.RawMessage, error) {
	input, err := json.Marshal(struct {
		Scenario json.RawMessage   `json:"scenario"`
		States   []json.RawMessage `json:"states"`
	}{Scenario: scenario, States: states})
	if err != nil {
		return nil, fmt.Errorf("encode partition states: %w", err)
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var out []byte
	err = pipeLines(ctx, ctx, 30*time.Second, n.command(ctx, "--merge"), input, maxMergeLine, func(line []byte) error {
		out = append([]byte(nil), line...)
		return nil
	})
	if err != nil {
		msg := err.Error()
		if i := strings.Index(msg, "invalid scenario: "); i >= 0 {
			return nil, &ScenarioError{Msg: msg[i+len("invalid scenario: "):]}
		}
		return nil, err
	}
	if !json.Valid(out) {
		return nil, errors.New("network merger returned invalid metrics JSON")
	}
	return json.RawMessage(out), nil
}

// Stream runs one network replication in real time (speed simulated seconds
// per wall-clock second) and passes each JSON event line to onLine.
func (n *Network) Stream(ctx context.Context, scenario []byte, seed int64, speed, start float64, onLine func([]byte) error) error {
	var head struct {
		Duration float64 `json:"duration"`
	}
	if err := json.Unmarshal(scenario, &head); err != nil || !(head.Duration > 0) || !(speed > 0) || math.IsInf(speed, 0) {
		return &ScenarioError{Msg: "scenario duration and speed must be positive"}
	}
	if !(start >= 0 && start < head.Duration) {
		return &ScenarioError{Msg: "start must be within the run"}
	}
	// Fast-forwarding to start takes about as long as a batch replication.
	limit := time.Duration((head.Duration-start)/speed*float64(time.Second)) + 40*time.Second
	parent := ctx
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	args := []string{"--stream", "--seed", strconv.FormatInt(seed, 10), "--speed", strconv.FormatFloat(speed, 'g', -1, 64),
		"--start", strconv.FormatFloat(start, 'g', -1, 64)}
	return pipeLines(parent, ctx, limit, n.command(ctx, args...), scenario, maxStreamLine, onLine)
}

// CheckStreamLength rejects playback that would run longer than
// MaxStreamWallSeconds of real time from start to the end of the scenario.
func CheckStreamLength(scenario []byte, speed, start float64) error {
	var head struct {
		Duration float64 `json:"duration"`
	}
	if err := json.Unmarshal(scenario, &head); err != nil || !(head.Duration > 0) {
		return &ScenarioError{Msg: "scenario duration must be positive"}
	}
	if !(speed > 0) || math.IsInf(speed, 0) {
		return &ScenarioError{Msg: "speed must be a positive number"}
	}
	if wall := (head.Duration - start) / speed; wall > MaxStreamWallSeconds {
		return &ScenarioError{Msg: fmt.Sprintf("this playback would take %.0f s of real time, over the %.0f s limit; raise the speed",
			wall, MaxStreamWallSeconds)}
	}
	return nil
}

// MaxAttackStreamSpeed mirrors attacksim.py's MAX_STREAM_SPEED.
const MaxAttackStreamSpeed = 60.0

// CheckAttackStreamSpeed rejects a campaign speed one node could not keep up with.
func CheckAttackStreamSpeed(_ Summary, speed float64) error {
	if !(speed > 0) || speed > MaxAttackStreamSpeed {
		return &ScenarioError{Msg: fmt.Sprintf("speed must be above 0 and at most %.0f", MaxAttackStreamSpeed)}
	}
	return nil
}

// CheckStreamRate rejects playback that would exceed the packet-rate cap.
func CheckStreamRate(s Summary, speed float64) error {
	if !(speed > 0) || math.IsInf(speed, 0) {
		return &ScenarioError{Msg: "speed must be a positive number"}
	}
	if s.PeakRate*speed > MaxNetStreamPacketRate {
		return &ScenarioError{Msg: fmt.Sprintf("%.0f packets per second at this speed exceeds %.0f; lower the speed",
			s.PeakRate*speed, MaxNetStreamPacketRate)}
	}
	return nil
}
