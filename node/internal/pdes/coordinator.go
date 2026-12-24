package pdes

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"sync"
	"time"

	"github.com/p2p-sim/node/internal/peers"
)

var ErrCoordinatorBusy = errors.New("a partitioned run is already coordinating on this node")

type RunRequest struct {
	Scenario json.RawMessage `json:"scenario"`
	Parts    *int            `json:"parts"`
	BaseSeed *int64          `json:"base_seed"`
	Baseline *bool           `json:"baseline"`
}

type Planner interface {
	Plan(context.Context, []byte, int) (Plan, error)
	Merge(context.Context, []byte, []json.RawMessage) (json.RawMessage, error)
}

// CostPlanner plans for a known cost per lock-step window (seconds, mostly
// the round trip to the slowest participant), trading partition balance
// against window count. Planners without it get the plain Plan call.
type CostPlanner interface {
	PlanForCost(context.Context, []byte, int, float64) (Plan, error)
}

type HealthChecker interface {
	Health(context.Context, peers.Peer) error
}

type PartitionTiming struct {
	ComputeS float64      `json:"compute_s"`
	WaitS    float64      `json:"wait_s"`
	Messages int64        `json:"messages"`
	Bytes    int64        `json:"bytes"`
	Events   int64        `json:"events"`
	Totals   PacketTotals `json:"totals"`
}

// LiveStation is a link or router's load over the most recent stats interval.
type LiveStation struct {
	Util  float64 `json:"util"`
	Queue int     `json:"queue"`
}

// LiveLoad is the network's load as of SimulatedTime, refreshed about twice a second.
type LiveLoad struct {
	SimulatedTime float64                `json:"simulated_time"`
	Links         map[string]LiveStation `json:"links"`
	Routers       map[string]LiveStation `json:"routers"`
}

// liveStatsEvery bounds how often workers are asked for load: it costs one map per step.
const liveStatsEvery = 500 * time.Millisecond

type Status struct {
	Kind          string  `json:"kind"`
	BatchID       string  `json:"batch_id"`
	Coordinator   string  `json:"coordinator"`
	State         string  `json:"state"`
	Phase         string  `json:"phase"`
	SimulatedTime float64 `json:"simulated_time"`
	WindowsDone   int     `json:"windows_done"`
	WindowsTotal  int     `json:"windows_total"`
	// Rounds counts the coordinator's step round trips; one round can cover many windows.
	Rounds     int                        `json:"rounds"`
	Partitions map[string]PartitionTiming `json:"partitions"`
	// Participants[i] is the node simulating partition i of the plan.
	Participants []string         `json:"participants"`
	Totals       PacketTotals     `json:"totals"`
	CutTraffic   map[string]int64 `json:"cut_traffic"`
	Live         *LiveLoad        `json:"live,omitempty"`
	// BaselineTime is the simulated time the one-node baseline has reached,
	// reported only while Phase is "baseline".
	BaselineTime float64 `json:"baseline_time,omitempty"`
	FailedNode   string  `json:"failed_node,omitempty"`
	Error        string  `json:"error,omitempty"`
}

type Report struct {
	Kind             string                     `json:"kind"`
	BatchID          string                     `json:"batch_id"`
	Coordinator      string                     `json:"coordinator"`
	State            string                     `json:"state"`
	Phase            string                     `json:"phase"`
	Scenario         json.RawMessage            `json:"scenario"`
	Seed             int64                      `json:"base_seed"`
	Plan             Plan                       `json:"plan"`
	Metrics          json.RawMessage            `json:"metrics,omitempty"`
	BaselineMetrics  json.RawMessage            `json:"baseline_metrics,omitempty"`
	ResultsIdentical *bool                      `json:"results_identical,omitempty"`
	FirstDifference  string                     `json:"first_difference,omitempty"`
	Speedup          *float64                   `json:"speedup,omitempty"`
	PartitionWallS   float64                    `json:"partitioned_wall_seconds"`
	Rounds           int                        `json:"rounds"`
	BaselineWallS    float64                    `json:"baseline_wall_seconds,omitempty"`
	Partitions       map[string]PartitionTiming `json:"partitions"`
	Participants     []string                   `json:"participants"`
	Totals           PacketTotals               `json:"totals"`
	CutTraffic       map[string]int64           `json:"cut_traffic"`
	FailedNode       string                     `json:"failed_node,omitempty"`
	Error            string                     `json:"error,omitempty"`
}

type nodeFailure struct {
	node string
	err  error
}

func (e *nodeFailure) Error() string { return fmt.Sprintf("%s: %v", e.node, e.err) }
func (e *nodeFailure) Unwrap() error { return e.err }

type Manager struct {
	ctx          context.Context
	planner      Planner
	host         *Host
	peers        []peers.Peer
	selfID       string
	health       HealthChecker
	remote       *PeerClient
	stepTimeout  time.Duration
	phaseTimeout time.Duration
	options      Options

	mu     sync.Mutex
	runs   map[string]*Run
	latest *Run
}

func NewManager(ctx context.Context, planner Planner, host *Host, peerList []peers.Peer, selfID string,
	health HealthChecker, remote *PeerClient, stepTimeout, phaseTimeout time.Duration) *Manager {
	return NewManagerWithOptions(ctx, planner, host, peerList, selfID, health, remote,
		stepTimeout, phaseTimeout, NetworkOptions())
}

func NewManagerWithOptions(ctx context.Context, planner Planner, host *Host, peerList []peers.Peer, selfID string,
	health HealthChecker, remote *PeerClient, stepTimeout, phaseTimeout time.Duration, options Options) *Manager {
	if stepTimeout <= 0 {
		stepTimeout = 30 * time.Second
	}
	if phaseTimeout <= 0 {
		phaseTimeout = time.Hour
	}
	return &Manager{
		ctx: ctx, planner: planner, host: host, peers: peerList, selfID: selfID,
		health: health, remote: remote, stepTimeout: stepTimeout, phaseTimeout: phaseTimeout,
		options: options.normalized(), runs: make(map[string]*Run),
	}
}

type Run struct {
	ID          string
	Kind        string
	Coordinator string
	Scenario    json.RawMessage
	Seed        int64
	Plan        Plan
	Baseline    bool
	StartedAt   time.Time

	mu               sync.Mutex
	state            string
	phase            string
	simulatedTime    float64
	baselineTime     float64
	windowsDone      int
	rounds           int
	failedNode       string
	err              string
	metrics          json.RawMessage
	baselineMetrics  json.RawMessage
	resultsIdentical *bool
	firstDifference  string
	speedup          *float64
	partitionWall    float64
	baselineWall     float64
	partitions       map[string]PartitionTiming
	participants     []string
	cutTraffic       map[string]int64
	live             *LiveLoad
	// Busy time per station at the last stats sample, keyed "link/endpoint" or "router".
	liveBusy map[string]float64
	liveAt   float64
	done     chan struct{}
}

func (r *Run) Done() <-chan struct{} { return r.done }

func (r *Run) Status() Status {
	r.mu.Lock()
	defer r.mu.Unlock()
	status := Status{
		Kind: r.Kind, BatchID: r.ID, Coordinator: r.Coordinator, State: r.state, Phase: r.phase,
		SimulatedTime: r.simulatedTime, WindowsDone: r.windowsDone, WindowsTotal: r.Plan.Windows,
		Rounds: r.rounds, Partitions: cloneTimings(r.partitions), Participants: append([]string(nil), r.participants...),
		Totals: sumTotals(r.partitions), CutTraffic: cloneCounts(r.cutTraffic), Live: r.live,
		FailedNode: r.failedNode, Error: r.err,
	}
	if r.phase == "baseline" {
		status.BaselineTime = r.baselineTime
	}
	return status
}

func (r *Run) Report() Report {
	r.mu.Lock()
	defer r.mu.Unlock()
	return Report{
		Kind: r.Kind, BatchID: r.ID, Coordinator: r.Coordinator, State: r.state, Phase: r.phase,
		Scenario: r.Scenario, Seed: r.Seed, Plan: r.Plan, Metrics: cloneRaw(r.metrics),
		BaselineMetrics: cloneRaw(r.baselineMetrics), ResultsIdentical: r.resultsIdentical,
		FirstDifference: r.firstDifference, Speedup: r.speedup,
		PartitionWallS: r.partitionWall, BaselineWallS: r.baselineWall, Rounds: r.rounds,
		Partitions: cloneTimings(r.partitions), Participants: append([]string(nil), r.participants...),
		Totals: sumTotals(r.partitions), CutTraffic: cloneCounts(r.cutTraffic),
		FailedNode: r.failedNode, Error: r.err,
	}
}

func sumTotals(parts map[string]PartitionTiming) PacketTotals {
	var total PacketTotals
	for _, timing := range parts {
		total.Sent += timing.Totals.Sent
		total.Delivered += timing.Totals.Delivered
		total.Dropped += timing.Totals.Dropped
	}
	return total
}

func cloneCounts(src map[string]int64) map[string]int64 {
	dst := make(map[string]int64, len(src))
	for key, value := range src {
		dst[key] = value
	}
	return dst
}

func cloneTimings(src map[string]PartitionTiming) map[string]PartitionTiming {
	dst := make(map[string]PartitionTiming, len(src))
	for key, value := range src {
		dst[key] = value
	}
	return dst
}

func cloneRaw(src json.RawMessage) json.RawMessage {
	if src == nil {
		return nil
	}
	return append(json.RawMessage(nil), src...)
}

func (m *Manager) Get(id string) (*Run, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	run, ok := m.runs[id]
	return run, ok
}

// partsRangeError explains the allowed part count. The candidates are the
// nodes that answer and share their compute, plus this node, which always
// takes part in runs it coordinates; a healthy node that is not sharing does
// not count.
func partsRangeError(usable int) error {
	return fmt.Errorf("parts must be between 1 and %d, the nodes that are up and sharing (this node always counts)", usable)
}

func (m *Manager) Plan(ctx context.Context, scenario json.RawMessage, parts int) (Plan, error) {
	if len(scenario) == 0 || string(scenario) == "null" {
		return Plan{}, errors.New("scenario is required")
	}
	healthy, rtts, err := m.healthyPeers(ctx)
	if err != nil {
		return Plan{}, err
	}
	if parts == 0 {
		parts = len(healthy)
	}
	if parts < 1 || parts > len(healthy) {
		return Plan{}, partsRangeError(len(healthy))
	}
	return m.plan(ctx, scenario, selectParticipants(healthy, m.selfID, parts), rtts)
}

// localWindowCost is what one window costs with every partition on this
// node: the pipe round trip to each Python worker and the JSON on both sides.
const localWindowCost = 500 * time.Microsecond

// windowCost estimates one window's overhead for these participants: the
// slowest round trip plus the local cost, rounded up to a power of two
// milliseconds so that small jitter between a preview and a run does not
// change the plan.
func windowCost(participants []peers.Peer, rtts map[string]time.Duration) float64 {
	slowest := time.Duration(0)
	for _, peer := range participants {
		slowest = max(slowest, rtts[peer.ID])
	}
	ms := (slowest + localWindowCost).Seconds() * 1000
	return math.Pow(2, math.Ceil(math.Log2(ms))) / 1000
}

func (m *Manager) plan(ctx context.Context, scenario []byte, participants []peers.Peer, rtts map[string]time.Duration) (Plan, error) {
	if planner, ok := m.planner.(CostPlanner); ok && len(participants) > 1 {
		return planner.PlanForCost(ctx, scenario, len(participants), windowCost(participants, rtts))
	}
	return m.planner.Plan(ctx, scenario, len(participants))
}

func (m *Manager) Start(ctx context.Context, req RunRequest) (*Run, error) {
	if len(req.Scenario) == 0 || string(req.Scenario) == "null" {
		return nil, errors.New("scenario is required")
	}
	if len(req.Scenario) > 4<<20 {
		return nil, errors.New("scenario is larger than 4 MiB")
	}
	healthy, rtts, err := m.healthyPeers(ctx)
	if err != nil {
		return nil, err
	}
	parts := len(healthy)
	if req.Parts != nil {
		parts = *req.Parts
	}
	if parts < 1 || parts > len(healthy) {
		return nil, partsRangeError(len(healthy))
	}
	participants := selectParticipants(healthy, m.selfID, parts)
	plan, err := m.plan(ctx, req.Scenario, participants, rtts)
	if err != nil {
		return nil, err
	}
	seed := time.Now().UnixMilli()
	if req.BaseSeed != nil {
		seed = *req.BaseSeed
	}
	if seed < 0 {
		return nil, errors.New("base_seed must be >= 0")
	}
	baseline := true
	if req.Baseline != nil {
		baseline = *req.Baseline
	}
	if len(participants) != parts || participants[0].ID != m.selfID {
		return nil, errors.New("coordinator must be a healthy participant")
	}
	now := time.Now()
	run := &Run{
		ID: makeRunID(m.options.RunPrefix, m.selfID, now), Kind: m.options.Kind,
		Coordinator: m.selfID, Scenario: cloneRaw(req.Scenario),
		Seed: seed, Plan: plan, Baseline: baseline, StartedAt: now,
		state: "running", phase: "planning", partitions: make(map[string]PartitionTiming),
		done: make(chan struct{}),
	}
	run.cutTraffic = make(map[string]int64)
	for _, participant := range participants {
		run.partitions[participant.ID] = PartitionTiming{}
		run.participants = append(run.participants, participant.ID)
	}
	m.mu.Lock()
	if m.latest != nil && m.latest.Status().State == "running" {
		m.mu.Unlock()
		return nil, ErrCoordinatorBusy
	}
	m.runs[run.ID] = run
	m.latest = run
	m.mu.Unlock()
	go m.execute(run, participants)
	return run, nil
}

func selectParticipants(healthy []peers.Peer, selfID string, count int) []peers.Peer {
	selected := make([]peers.Peer, 0, count)
	for _, peer := range healthy {
		if peer.ID == selfID {
			selected = append(selected, peer)
			break
		}
	}
	for _, peer := range healthy {
		if len(selected) == count {
			break
		}
		if peer.ID != selfID {
			selected = append(selected, peer)
		}
	}
	return selected
}

// healthyPeers returns the peers that answer and share, and how long each
// health check took (zero for this node), a stand-in for its round trip.
func (m *Manager) healthyPeers(ctx context.Context) ([]peers.Peer, map[string]time.Duration, error) {
	selfFound := false
	healthy := make([]peers.Peer, 0, len(m.peers))
	var wait sync.WaitGroup
	results := make([]bool, len(m.peers))
	took := make([]time.Duration, len(m.peers))
	for i, peer := range m.peers {
		if peer.ID == m.selfID {
			selfFound = true
			results[i] = true
			continue
		}
		wait.Add(1)
		go func(index int, candidate peers.Peer) {
			defer wait.Done()
			start := time.Now()
			results[index] = m.health.Health(ctx, candidate) == nil
			took[index] = time.Since(start)
		}(i, peer)
	}
	wait.Wait()
	if !selfFound {
		return nil, nil, fmt.Errorf("coordinator %q is not in the peer list", m.selfID)
	}
	rtts := make(map[string]time.Duration, len(m.peers))
	for i, peer := range m.peers {
		if results[i] {
			healthy = append(healthy, peer)
			rtts[peer.ID] = took[i]
		}
	}
	return healthy, rtts, nil
}

// makeRunID names a run. The random suffix keeps the id unguessable, since
// partition endpoints on other nodes are addressed by it.
func makeRunID(prefix, nodeID string, now time.Time) string {
	var suffix [6]byte
	_, _ = rand.Read(suffix[:])
	return fmt.Sprintf("%s-%s-%s-%s", prefix, nodeID, now.UTC().Format("20060102T150405.000000000"), hex.EncodeToString(suffix[:]))
}

func (m *Manager) execute(run *Run, participants []peers.Peer) {
	defer close(run.done)
	ctx, cancel := context.WithTimeout(m.ctx, m.phaseTimeout)
	defer cancel()
	started := time.Now()
	opened := make([]bool, len(participants))
	openErr := m.openWorkers(ctx, run, participants, opened)
	if openErr != nil {
		m.fail(run, participants, opened, openErr)
		return
	}
	run.mu.Lock()
	run.phase = "running"
	run.mu.Unlock()

	owners := make(map[string]int, len(run.Plan.Assignment))
	for node, part := range run.Plan.Assignment {
		if part >= 0 && part < len(participants) {
			owners[node] = part
		}
	}
	inbound := make([][]ArrivalRecord, len(participants))
	duration := scenarioDuration(run.Scenario)
	lookahead := run.Plan.Lookahead
	lastStats := time.Time{}
	done, span := 0, 1
	var bounds []*float64 // each partition's EOT after the last step; nil before the first
	for done < run.Plan.Windows {
		target := min(max(done+1, safeWindows(run.Plan, bounds, inbound)), done+span, run.Plan.Windows)
		until := math.Min(lookahead*float64(target), duration)
		if target == run.Plan.Windows {
			// windows = ceil(duration / lookahead), but lookahead·windows can
			// round to just under the duration; the last window ends the run.
			until = duration
		}
		// Live load is sampled at most every liveStatsEvery, and always on the last window.
		stats := run.Kind == "pdes" && (time.Since(lastStats) >= liveStatsEvery || until >= duration)
		if stats {
			lastStats = time.Now()
		}
		responses, elapsed, err := m.stepWorkers(ctx, run, participants, inbound, until, stats)
		if err != nil {
			m.fail(run, participants, opened, err)
			return
		}
		nextInbound := make([][]ArrivalRecord, len(participants))
		for source, response := range responses {
			for _, record := range response.Outbound {
				target, ok := owners[record.To]
				if !ok || target == source {
					m.fail(run, participants, opened, fmt.Errorf("worker %s returned invalid outbound destination %q", participants[source].ID, record.To))
					return
				}
				nextInbound[target] = append(nextInbound[target], record)
				encoded, _ := json.Marshal(record)
				size := int64(len(encoded))
				run.mu.Lock()
				// A crossing record is one message out of its source and one into its target.
				for _, id := range []string{participants[source].ID, participants[target].ID} {
					timing := run.partitions[id]
					timing.Messages++
					timing.Bytes += size
					run.partitions[id] = timing
				}
				run.cutTraffic[record.Link]++
				run.mu.Unlock()
			}
		}
		if stats {
			run.updateLive(responses, until)
		}
		for part := range nextInbound {
			sort.Slice(nextInbound[part], func(i, j int) bool {
				a, b := nextInbound[part][i], nextInbound[part][j]
				if a.Arrive != b.Arrive {
					return a.Arrive < b.Arrive
				}
				if a.Link != b.Link {
					return a.Link < b.Link
				}
				if a.Flow != b.Flow {
					return a.Flow < b.Flow
				}
				return a.Seq < b.Seq
			})
		}
		inbound = nextInbound
		bounds = make([]*float64, len(responses))
		slowestCompute := 0.0
		for i, response := range responses {
			bounds[i] = response.EOT
			slowestCompute = math.Max(slowestCompute, response.ComputeS)
		}
		span = nextSpan(span, slowestCompute, run.Plan.Windows)
		done = target
		slowest := elapsed[0]
		for _, d := range elapsed[1:] {
			if d > slowest {
				slowest = d
			}
		}
		run.mu.Lock()
		run.windowsDone = done
		run.rounds++
		run.simulatedTime = until
		for i, duration := range elapsed {
			timing := run.partitions[participants[i].ID]
			timing.WaitS += (slowest - duration).Seconds()
			run.partitions[participants[i].ID] = timing
		}
		run.mu.Unlock()
		if until >= duration {
			break
		}
	}

	finished, err := m.finishWorkers(ctx, run.ID, participants)
	if err != nil {
		m.fail(run, participants, opened, err)
		return
	}
	states := make([]json.RawMessage, len(finished))
	for i, reply := range finished {
		states[i] = reply.State
	}
	metrics, err := m.planner.Merge(ctx, run.Scenario, states)
	if err != nil {
		m.fail(run, participants, opened, fmt.Errorf("merge partition metrics: %w", err))
		return
	}
	run.mu.Lock()
	run.metrics = metrics
	run.partitionWall = time.Since(started).Seconds()
	// With a baseline still to run, stay "running": a poll in between must not see a finished run.
	if run.Baseline {
		run.phase = "baseline"
	} else {
		run.phase, run.state = "complete", "complete"
	}
	run.mu.Unlock()
	if run.Baseline {
		m.runBaseline(ctx, run, metrics)
	}
}

// Step spans adapt so that one round's slowest compute stays near these
// bounds: long enough to amortize the round trip, short enough for live
// progress and well inside the step timeout.
const (
	spanGrowBelow   = 0.25 // seconds
	spanShrinkAbove = 1.0
)

func nextSpan(span int, slowestCompute float64, windows int) int {
	switch {
	case slowestCompute < spanGrowBelow:
		return min(span*2, max(windows, 1))
	case slowestCompute > spanShrinkAbove:
		return max(span/2, 1)
	}
	return span
}

// eotMargin absorbs float rounding between a record's start, its arrival and
// the windows grid, so a skip never reaches a record's arrival time.
const eotMargin = 1e-9

// safeWindows is the furthest window end that every partition can run to
// without missing a record that is not sent yet. No partition starts a new
// outbound record before E, the least of the workers' EOTs and the arrival
// times of the records about to be delivered (a delivered record can only
// cause sends after it arrives). A record takes at least the lookahead to
// cross, so nothing unseen arrives before E + lookahead. A plan with no cut
// links never sends records, so any window is safe. Without every worker's
// EOT, only the next window is.
func safeWindows(plan Plan, bounds []*float64, inbound [][]ArrivalRecord) int {
	if len(plan.CutLinks) == 0 {
		return plan.Windows
	}
	if len(bounds) == 0 {
		return 0
	}
	earliest := math.Inf(1)
	for _, bound := range bounds {
		if bound == nil || math.IsNaN(*bound) {
			return 0
		}
		earliest = math.Min(earliest, *bound)
	}
	for _, records := range inbound {
		for _, record := range records {
			earliest = math.Min(earliest, record.Arrive)
		}
	}
	horizon := earliest + plan.Lookahead - eotMargin
	if math.IsInf(horizon, 1) || horizon >= plan.Lookahead*float64(plan.Windows) {
		return plan.Windows
	}
	windows := int(math.Floor(horizon / plan.Lookahead))
	for windows > 0 && plan.Lookahead*float64(windows) > horizon {
		windows--
	}
	return windows
}

func scenarioDuration(raw json.RawMessage) float64 {
	var scenario struct {
		Duration float64 `json:"duration"`
	}
	_ = json.Unmarshal(raw, &scenario)
	return scenario.Duration
}

const baselinePacketsPerSlice = 50_000

func baselineSlices(duration, offeredPackets float64) []float64 {
	count := int(math.Ceil(offeredPackets / baselinePacketsPerSlice))
	count = max(1, min(count, 1000))
	slices := make([]float64, count)
	for i := range slices {
		slices[i] = duration * float64(i+1) / float64(count)
	}
	slices[count-1] = duration
	return slices
}

func scenarioOffered(raw json.RawMessage) float64 {
	var scenario struct {
		Duration float64 `json:"duration"`
		Flows    []struct {
			Rate    float64 `json:"rate"`
			Pattern struct {
				Type   string `json:"type"`
				Points []struct {
					Rate float64 `json:"rate"`
				} `json:"points"`
			} `json:"pattern"`
		} `json:"flows"`
	}
	if json.Unmarshal(raw, &scenario) != nil {
		return 0
	}
	peak := 0.0
	for _, flow := range scenario.Flows {
		rate := flow.Rate
		if flow.Pattern.Type == "schedule" {
			rate = 0
			for _, point := range flow.Pattern.Points {
				rate = math.Max(rate, point.Rate)
			}
		}
		peak += rate
	}
	return peak * scenario.Duration
}

func (m *Manager) openWorkers(ctx context.Context, run *Run, participants []peers.Peer, opened []bool) error {
	var wait sync.WaitGroup
	var mu sync.Mutex
	var first error
	for index, participant := range participants {
		wait.Add(1)
		go func(i int, peer peers.Peer) {
			defer wait.Done()
			err := m.open(ctx, peer, run.ID, OpenRequest{
				Scenario: run.Scenario, Plan: run.Plan, Part: i, Seed: run.Seed,
			})
			mu.Lock()
			defer mu.Unlock()
			if err != nil && first == nil {
				first = &nodeFailure{node: peer.ID, err: fmt.Errorf("open partition: %w", err)}
				return
			}
			opened[i] = true
		}(index, participant)
	}
	wait.Wait()
	return first
}

func (m *Manager) stepWorkers(ctx context.Context, run *Run, participants []peers.Peer, inbound [][]ArrivalRecord,
	until float64, stats bool) ([]StepResponse, []time.Duration, error) {
	responses := make([]StepResponse, len(participants))
	elapsed := make([]time.Duration, len(participants))
	errs := make(chan error, len(participants))
	var wait sync.WaitGroup
	for index, participant := range participants {
		wait.Add(1)
		go func(i int, peer peers.Peer) {
			defer wait.Done()
			stepCtx, cancel := context.WithTimeout(ctx, m.stepTimeout)
			defer cancel()
			start := time.Now()
			records := append([]ArrivalRecord{}, inbound[i]...)
			reply, err := m.step(stepCtx, peer, run.ID, StepRequest{Until: until, Inbound: records, Stats: stats})
			elapsed[i] = time.Since(start)
			if err != nil {
				errs <- &nodeFailure{node: peer.ID, err: fmt.Errorf("step at %.6f: %w", until, err)}
				return
			}
			responses[i] = reply
			run.mu.Lock()
			timing := run.partitions[peer.ID]
			timing.ComputeS += reply.ComputeS
			timing.Events += int64(reply.Events)
			timing.Totals = reply.Totals
			run.partitions[peer.ID] = timing
			run.mu.Unlock()
		}(index, participant)
	}
	wait.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			return nil, nil, err
		}
	}
	return responses, elapsed, nil
}

func (m *Manager) finishWorkers(ctx context.Context, runID string, participants []peers.Peer) ([]FinishResponse, error) {
	results := make([]FinishResponse, len(participants))
	errs := make(chan error, len(participants))
	var wait sync.WaitGroup
	for i, peer := range participants {
		wait.Add(1)
		go func(index int, participant peers.Peer) {
			defer wait.Done()
			response, err := m.finish(ctx, participant, runID)
			if err != nil {
				errs <- &nodeFailure{node: participant.ID, err: fmt.Errorf("finish partition: %w", err)}
				return
			}
			results[index] = response
		}(i, peer)
	}
	wait.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			return nil, err
		}
	}
	return results, nil
}

func (m *Manager) runBaseline(ctx context.Context, run *Run, distributed json.RawMessage) {
	plan, err := m.planner.Plan(ctx, run.Scenario, 1)
	if err != nil {
		m.setFailed(run, fmt.Errorf("plan baseline: %w", err))
		return
	}
	id := run.ID + "-baseline"
	peer := peers.Peer{ID: m.selfID}
	// Opening the worker counts, as it does in the split's wall time.
	start := time.Now()
	if err := m.open(ctx, peer, id, OpenRequest{Scenario: run.Scenario, Plan: plan, Part: 0, Seed: run.Seed, MetricsOnly: true}); err != nil {
		m.setFailed(run, fmt.Errorf("open baseline: %w", err))
		return
	}
	for _, until := range baselineSlices(scenarioDuration(run.Scenario), scenarioOffered(run.Scenario)) {
		if _, err := m.step(ctx, peer, id, StepRequest{Until: until, Inbound: []ArrivalRecord{}}); err != nil {
			_ = m.delete(peer, id)
			m.setFailed(run, fmt.Errorf("run baseline: %w", err))
			return
		}
		run.mu.Lock()
		run.baselineTime = until
		run.mu.Unlock()
	}
	result, err := m.finish(ctx, peer, id)
	if err != nil {
		_ = m.delete(peer, id)
		m.setFailed(run, fmt.Errorf("finish baseline: %w", err))
		return
	}
	wall := time.Since(start).Seconds()
	equal, path, err := compareJSON(distributed, result.Metrics)
	if err != nil {
		m.setFailed(run, fmt.Errorf("compare baseline metrics: %w", err))
		return
	}
	run.mu.Lock()
	run.baselineMetrics = cloneRaw(result.Metrics)
	run.resultsIdentical = &equal
	run.firstDifference = path
	run.baselineWall = wall
	if run.partitionWall > 0 {
		speedup := wall / run.partitionWall
		run.speedup = &speedup
	}
	run.phase, run.state = "complete", "complete"
	run.mu.Unlock()
}

func compareJSON(left, right json.RawMessage) (bool, string, error) {
	var a, b any
	if err := json.Unmarshal(left, &a); err != nil {
		return false, "", err
	}
	if err := json.Unmarshal(right, &b); err != nil {
		return false, "", err
	}
	canonicalA, err := json.Marshal(a)
	if err != nil {
		return false, "", err
	}
	canonicalB, err := json.Marshal(b)
	if err != nil {
		return false, "", err
	}
	if bytes.Equal(canonicalA, canonicalB) {
		return true, "", nil
	}
	return false, firstDifference(a, b, "$"), nil
}

func firstDifference(a, b any, path string) string {
	leftMap, leftOK := a.(map[string]any)
	rightMap, rightOK := b.(map[string]any)
	if leftOK && rightOK {
		keys := make(map[string]struct{}, len(leftMap)+len(rightMap))
		for key := range leftMap {
			keys[key] = struct{}{}
		}
		for key := range rightMap {
			keys[key] = struct{}{}
		}
		ordered := make([]string, 0, len(keys))
		for key := range keys {
			ordered = append(ordered, key)
		}
		sort.Strings(ordered)
		for _, key := range ordered {
			left, leftExists := leftMap[key]
			right, rightExists := rightMap[key]
			if !leftExists || !rightExists {
				return path + "." + key
			}
			if diff := firstDifference(left, right, path+"."+key); diff != "" {
				return diff
			}
		}
		return ""
	}
	leftSlice, leftOK := a.([]any)
	rightSlice, rightOK := b.([]any)
	if leftOK && rightOK {
		if len(leftSlice) != len(rightSlice) {
			return path + ".length"
		}
		for i := range leftSlice {
			if diff := firstDifference(leftSlice[i], rightSlice[i], fmt.Sprintf("%s[%d]", path, i)); diff != "" {
				return diff
			}
		}
		return ""
	}
	if !equalJSONValue(a, b) {
		return path
	}
	return ""
}

func equalJSONValue(a, b any) bool {
	left, err := json.Marshal(a)
	if err != nil {
		return false
	}
	right, err := json.Marshal(b)
	return err == nil && bytes.Equal(left, right)
}

func (m *Manager) fail(run *Run, participants []peers.Peer, opened []bool, err error) {
	var cancel sync.WaitGroup
	for i, peer := range participants {
		if i >= len(opened) || !opened[i] {
			continue
		}
		cancel.Add(1)
		go func(participant peers.Peer) {
			defer cancel.Done()
			_ = m.delete(participant, run.ID)
		}(peer)
	}
	cancel.Wait()
	m.setFailed(run, err)
}

func (m *Manager) setFailed(run *Run, err error) {
	run.mu.Lock()
	run.state, run.phase, run.err = "failed", "failed", err.Error()
	var failed *nodeFailure
	if errors.As(err, &failed) {
		run.failedNode = failed.node
	}
	run.partitionWall = time.Since(run.StartedAt).Seconds()
	run.mu.Unlock()
}

func (m *Manager) open(ctx context.Context, peer peers.Peer, run string, req OpenRequest) error {
	if peer.ID == m.selfID {
		return m.host.Open(ctx, run, req)
	}
	return m.remote.Open(ctx, peer.URL, run, req)
}

func (m *Manager) step(ctx context.Context, peer peers.Peer, run string, req StepRequest) (StepResponse, error) {
	if peer.ID == m.selfID {
		return m.host.Step(ctx, run, req)
	}
	return m.remote.Step(ctx, peer.URL, run, req)
}

func (m *Manager) finish(ctx context.Context, peer peers.Peer, run string) (FinishResponse, error) {
	if peer.ID == m.selfID {
		return m.host.Finish(ctx, run)
	}
	return m.remote.Finish(ctx, peer.URL, run)
}

func (m *Manager) delete(peer peers.Peer, run string) error {
	if peer.ID == m.selfID {
		return m.host.Delete(run)
	}
	ctx, cancel := context.WithTimeout(context.Background(), m.stepTimeout)
	defer cancel()
	return m.remote.Delete(ctx, peer.URL, run)
}

// updateLive turns the workers' cumulative busy times into each station's
// utilization since the previous sample. A link's load is its busier direction.
func (r *Run) updateLive(responses []StepResponse, now float64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.liveBusy == nil {
		r.liveBusy = make(map[string]float64)
	}
	interval := now - r.liveAt
	utilization := func(key string, busy float64) float64 {
		previous := r.liveBusy[key]
		r.liveBusy[key] = busy
		if interval <= 0 {
			return 0
		}
		return math.Max(0, math.Min(1, (busy-previous)/interval))
	}
	live := &LiveLoad{SimulatedTime: now, Links: map[string]LiveStation{}, Routers: map[string]LiveStation{}}
	for _, response := range responses {
		for link, ends := range response.Links {
			for endpoint, load := range ends {
				station := live.Links[link]
				station.Util = math.Max(station.Util, utilization(link+"/"+endpoint, load.Busy))
				station.Queue += load.Queue
				live.Links[link] = station
			}
		}
		for router, load := range response.Routers {
			live.Routers[router] = LiveStation{Util: utilization(router, load.Busy), Queue: load.Queue}
		}
	}
	r.live, r.liveAt = live, now
}
