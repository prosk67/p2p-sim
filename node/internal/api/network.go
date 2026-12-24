package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"time"

	"github.com/p2p-sim/node/internal/netbatch"
	"github.com/p2p-sim/node/internal/sim"
	"github.com/p2p-sim/node/internal/task"
)

// NetworkSim validates and live-streams scenarios. Implemented by sim.Network,
// for netsim.py and attacksim.py alike.
type NetworkSim interface {
	Validate(ctx context.Context, scenario []byte) (sim.Summary, error)
	Stream(ctx context.Context, scenario []byte, seed int64, speed, start float64, onLine func([]byte) error) error
}

type netStreamRequest struct {
	Scenario json.RawMessage `json:"scenario"`
	Seed     *int64          `json:"seed"`
	Speed    float64         `json:"speed"`
	Start    float64         `json:"start"` // simulated time to begin playback at
}

// NetworkHandler adds the network-scenario routes in front of next:
//
//	POST /netrun     start a network batch coordinated by this node
//	POST /netstream  one network replication run live, as Server-Sent Events
//	GET  /status, GET /report with the batch_id of a network batch
//
// Every other request (including /status and /report for M/M/1 batches) goes to next.
func NetworkHandler(m *netbatch.Manager, netsim NetworkSim, slots SlotAcquirer, nodeID string,
	logger *slog.Logger, next http.Handler) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("POST /netrun", func(w http.ResponseWriter, r *http.Request) {
		var req netbatch.Request
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxScenarioBodyBytes))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid request JSON: " + err.Error()})
			return
		}
		b, err := m.Start(r.Context(), req)
		var ve *netbatch.ValidationError
		switch {
		case errors.As(err, &ve):
			writeJSON(w, http.StatusBadRequest, errorBody{Error: ve.Msg})
		case errors.Is(err, netbatch.ErrBusy):
			// b is nil when an M/M/1 batch holds the slot; its id is in the message.
			body := errorBody{Error: err.Error()}
			if b != nil {
				body.BatchID = b.ID
			}
			writeJSON(w, http.StatusConflict, body)
		case err != nil:
			logger.Error("failed to start network batch", "error", err)
			writeJSON(w, http.StatusInternalServerError, errorBody{Error: err.Error()})
		default:
			writeJSON(w, http.StatusAccepted, startedBody{BatchID: b.ID, Status: "started", Coordinator: nodeID,
				Replications: b.Replications, BaseSeed: b.BaseSeed, Peers: len(b.Peers)})
		}
	})

	mux.Handle("POST /netstream", scenarioStream(netsim, slots, "network", sim.CheckStreamRate, logger))

	netBatch := func(r *http.Request) (*netbatch.Batch, bool) {
		id := r.URL.Query().Get("batch_id")
		if id == "" {
			return nil, false
		}
		return m.Get(id)
	}
	mux.HandleFunc("GET /status", func(w http.ResponseWriter, r *http.Request) {
		if b, ok := netBatch(r); ok {
			writeJSON(w, http.StatusOK, b.Status())
			return
		}
		next.ServeHTTP(w, r)
	})
	mux.HandleFunc("GET /report", func(w http.ResponseWriter, r *http.Request) {
		if b, ok := netBatch(r); ok {
			writeJSON(w, http.StatusOK, b.Report())
			return
		}
		next.ServeHTTP(w, r)
	})
	mux.Handle("/", next)
	return mux
}

// AttackStreamHandler serves POST /attackstream: one threat campaign simulated
// live on this node, as Server-Sent Events (attacksim.py --stream). The body
// and errors are those of POST /netstream.
func AttackStreamHandler(attack NetworkSim, slots SlotAcquirer, logger *slog.Logger) http.Handler {
	return scenarioStream(attack, slots, "attack", sim.CheckAttackStreamSpeed, logger)
}

// scenarioStream runs one scenario in real time on this node and streams the
// simulator's events. checkSpeed refuses a playback speed the simulator would.
func scenarioStream(simulator NetworkSim, slots SlotAcquirer, kind string,
	checkSpeed func(sim.Summary, float64) error, logger *slog.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req netStreamRequest
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodyBytes))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil || len(req.Scenario) == 0 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "body must be {scenario, speed, seed?}"})
			return
		}
		summary, err := simulator.Validate(r.Context(), req.Scenario)
		if err == nil {
			err = checkSpeed(summary, req.Speed)
		}
		if err == nil && (req.Start < 0 || math.IsNaN(req.Start) || math.IsInf(req.Start, 0)) {
			err = &sim.ScenarioError{Msg: "start must be within the run"}
		}
		if err == nil {
			err = sim.CheckStreamLength(req.Scenario, req.Speed, req.Start)
		}
		var se *sim.ScenarioError
		if errors.As(err, &se) {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: se.Msg})
			return
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, errorBody{Error: err.Error()})
			return
		}
		seed := time.Now().UnixMilli()
		if req.Seed != nil && *req.Seed >= 0 {
			seed = *req.Seed
		}
		release, err := slots.Acquire()
		if errors.Is(err, task.ErrBusy) {
			writeJSON(w, http.StatusServiceUnavailable, errorBody{Error: err.Error()})
			return
		}
		defer release()

		rc := http.NewResponseController(w)
		_ = rc.SetWriteDeadline(time.Time{})
		h := w.Header()
		h.Set("Content-Type", "text/event-stream")
		h.Set("Cache-Control", "no-cache")
		h.Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)
		rc.Flush()
		log := logger.With("seed", seed, "speed", req.Speed, "nodes", summary.Nodes, "flows", summary.Flows)
		log.Info("live " + kind + " stream started")
		err = simulator.Stream(r.Context(), req.Scenario, seed, req.Speed, req.Start, func(line []byte) error {
			if _, err := fmt.Fprintf(w, "data: %s\n\n", line); err != nil {
				return err
			}
			return rc.Flush()
		})
		switch {
		case r.Context().Err() != nil:
			log.Info("live " + kind + " stream closed by viewer")
		case err != nil:
			log.Warn("live "+kind+" stream failed", "error", err)
			fmt.Fprintf(w, "data: {\"type\":\"error\",\"message\":%q}\n\n", err.Error())
			rc.Flush()
		default:
			log.Info("live " + kind + " stream finished")
		}
	})
}
