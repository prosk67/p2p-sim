// Package server exposes the gateway API (docs/gateway-api.md) and serves the
// GUI's static bundle from the same origin.
package server

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/p2p-sim/gateway/internal/aggregate"
	"github.com/p2p-sim/gateway/internal/config"
	"github.com/p2p-sim/gateway/internal/nodeclient"
	"github.com/p2p-sim/gateway/internal/runs"
	"github.com/p2p-sim/gateway/internal/store"
)

const (
	maxRequestBody   = 1 << 20
	maxPDESBody      = (4 << 20) + (64 << 10)
	defaultListLimit = 50
	maxListLimit     = 200
	clusterFanout    = 8
)

const contentSecurityPolicy = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
	"connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"

type Options struct {
	Peers    *config.PeerSource
	Nodes    *nodeclient.Client
	Runs     *runs.Manager
	Defaults config.RunDefaults
	Token    string // bearer token for /api/*; empty disables auth
	// AllowedHosts are extra DNS names the gateway may be reached by. IPs,
	// localhost and *.ts.net are always allowed; see hostAllowed.
	AllowedHosts []string
	// LocalNodes are the ids of the nodes on this machine; only their sharing
	// can be switched here, and only when SharingControl is set (the gateway
	// has their admin token).
	LocalNodes     []string
	SharingControl bool
	Version        string
	Static         fs.FS // built GUI; may lack index.html
	Log            *slog.Logger
}

type Server struct {
	opts Options

	// The cluster view comes from each node's latest probe, refreshed in the
	// background: each probe fans out to every node, and each node's /peers
	// probes every peer in turn. An offline node never delays the answer.
	prober *aggregate.Prober
}

const (
	clusterCacheFor = time.Second
	// clusterWait bounds how long /api/cluster waits for nodes that have not
	// answered even once (only right after the gateway starts).
	clusterWait = 1500 * time.Millisecond
)

// Handler returns the complete gateway handler with middleware applied.
func Handler(opts Options) http.Handler {
	s := &Server{opts: opts, prober: aggregate.NewProber(opts.Nodes, clusterCacheFor, clusterFanout)}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.healthz)
	mux.HandleFunc("GET /api/config", s.config)
	mux.HandleFunc("GET /api/cluster", s.cluster)
	mux.HandleFunc("POST /api/runs", s.createRun)
	mux.HandleFunc("POST /api/pdes/plan", s.planPDES)
	mux.HandleFunc("POST /api/attack/plan", s.planAttack)
	mux.HandleFunc("GET /api/runs", s.listRuns)
	mux.HandleFunc("GET /api/runs/{id}", s.getRun)
	mux.HandleFunc("GET /api/runs/{id}/status", s.runStatus)
	mux.HandleFunc("GET /api/runs/{id}/report", s.runReport)
	mux.HandleFunc("GET /api/stream", s.stream)
	mux.HandleFunc("POST /api/netstream", s.netStream)
	mux.HandleFunc("POST /api/attackstream", s.attackStream)
	mux.HandleFunc("POST /api/nodes/{id}/sharing", s.setSharing)
	// Other methods on API paths fall through to static(), which answers 405.
	mux.HandleFunc("GET /api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "no such API endpoint")
	})
	mux.Handle("/", s.static())
	return s.recover(s.logRequests(securityHeaders(s.guard(s.auth(mux)))))
}

func (s *Server) healthz(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) config(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"defaults":        s.opts.Defaults,
		"peers":           s.opts.Peers.Peers(),
		"gateway_version": s.opts.Version,
		// The nodes on this machine: the GUI picks one as the default
		// coordinator and offers their sharing switch.
		"local_nodes": s.localNodes(),
		// Nodes expose aggregate counts only, so there is no per-task data.
		"features": map[string]bool{"task_grid": false, "sharing_control": s.opts.SharingControl},
	})
}

func (s *Server) localNodes() []string {
	return append([]string{}, s.opts.LocalNodes...)
}

func (s *Server) isLocal(id string) bool {
	for _, local := range s.opts.LocalNodes {
		if local == id {
			return true
		}
	}
	return false
}

func (s *Server) cluster(w http.ResponseWriter, r *http.Request) {
	snap := s.prober.Snapshot(s.opts.Peers.Peers(), clusterWait)
	for i := range snap.Nodes {
		snap.Nodes[i].Local = s.isLocal(snap.Nodes[i].ID)
	}
	writeJSON(w, http.StatusOK, snap)
}

// setSharing switches whether one of this machine's nodes shares its compute
// with the pool. Body: {"sharing": true|false}.
func (s *Server) setSharing(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	peer, ok := s.opts.Peers.Lookup(id)
	switch {
	case !ok:
		writeError(w, http.StatusNotFound, "unknown node "+id)
		return
	case !s.isLocal(id):
		writeError(w, http.StatusForbidden, id+" is not on this machine; switch its sharing from its own GUI")
		return
	case !s.opts.SharingControl:
		writeError(w, http.StatusForbidden, "sharing cannot be switched: set NODE_ADMIN_TOKEN for the gateway and its node")
		return
	}
	var body struct {
		Sharing *bool `json:"sharing"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Sharing == nil {
		writeError(w, http.StatusBadRequest, `body must be {"sharing": true|false}`)
		return
	}
	state, err := s.opts.Nodes.SetSharing(r.Context(), peer.URL, *body.Sharing)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	// The next cluster view must show the new setting.
	s.prober.SetSharing(id, state.Sharing)
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "sharing": state.Sharing})
}

func (s *Server) createRun(w http.ResponseWriter, r *http.Request) {
	var req runs.CreateRequest
	if !decodeJSONLimit(w, r, &req, maxPDESBody, "4 MiB plus request metadata") {
		return
	}
	created, err := s.opts.Runs.Create(r.Context(), req)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, created)
}

func (s *Server) planPDES(w http.ResponseWriter, r *http.Request) {
	s.planPartitioned(w, r, false)
}

func (s *Server) planAttack(w http.ResponseWriter, r *http.Request) {
	s.planPartitioned(w, r, true)
}

func (s *Server) planPartitioned(w http.ResponseWriter, r *http.Request, attack bool) {
	var req struct {
		Coordinator string          `json:"coordinator"`
		Scenario    json.RawMessage `json:"scenario"`
		Parts       int             `json:"parts"`
	}
	if !decodeJSONLimit(w, r, &req, maxPDESBody, "4 MiB plus request metadata") {
		return
	}
	switch {
	case len(req.Scenario) == 0 || string(req.Scenario) == "null":
		writeError(w, http.StatusBadRequest, "scenario is required")
		return
	case len(req.Scenario) > 4<<20:
		writeError(w, http.StatusRequestEntityTooLarge, "scenario is larger than 4 MiB")
		return
	case req.Parts < 1 || req.Parts > 2000:
		writeError(w, http.StatusBadRequest, "parts must be a whole number from 1 to 2000")
		return
	}
	peer, ok := s.opts.Peers.Lookup(req.Coordinator)
	if !ok {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("unknown coordinator %q", req.Coordinator))
		return
	}
	planReq := nodeclient.PDESPlanRequest{Scenario: req.Scenario, Parts: req.Parts}
	var body json.RawMessage
	var err error
	if attack {
		body, err = s.opts.Nodes.AttackPlan(r.Context(), peer.URL, planReq)
	} else {
		body, err = s.opts.Nodes.PDESPlan(r.Context(), peer.URL, planReq)
	}
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeRaw(w, http.StatusOK, body)
}

func (s *Server) listRuns(w http.ResponseWriter, r *http.Request) {
	limit, offset := defaultListLimit, 0
	q := r.URL.Query()
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			writeError(w, http.StatusBadRequest, "limit must be a positive integer")
			return
		}
		limit = min(n, maxListLimit)
	}
	if v := q.Get("offset"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			writeError(w, http.StatusBadRequest, "offset must be a nonnegative integer")
			return
		}
		offset = n
	}
	list, total, err := s.opts.Runs.List(r.Context(), limit, offset)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": list, "limit": limit, "offset": offset, "total": total})
}

func (s *Server) getRun(w http.ResponseWriter, r *http.Request) {
	run, err := s.opts.Runs.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, run)
}

func (s *Server) runStatus(w http.ResponseWriter, r *http.Request) {
	body, err := s.opts.Runs.Status(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeRaw(w, http.StatusOK, body)
}

func (s *Server) runReport(w http.ResponseWriter, r *http.Request) {
	body, err := s.opts.Runs.Report(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeRaw(w, http.StatusOK, body)
}

// streamParams are the query parameters forwarded to a node's /stream.
var streamParams = []string{"lambda", "mu", "duration", "speed", "seed"}

// stream relays a live traffic stream from the chosen node to the browser.
// The node runs the simulation; closing the page closes both connections.
func (s *Server) stream(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	peer, ok := s.opts.Peers.Lookup(q.Get("node"))
	if !ok {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("unknown node %q", q.Get("node")))
		return
	}
	forward := url.Values{}
	for _, key := range streamParams {
		if v := q.Get(key); v != "" {
			forward.Set(key, v)
		}
	}
	body, err := s.opts.Nodes.OpenStream(r.Context(), peer.URL, forward)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.relaySSE(w, body)
}

// netStream relays a live network-scenario stream: body {node, scenario,
// speed, seed}; the node gets {scenario, speed, seed}.
func (s *Server) netStream(w http.ResponseWriter, r *http.Request) {
	s.scenarioStream(w, r, s.opts.Nodes.OpenNetStream)
}

// attackStream relays a live threat campaign, with the body of netStream.
func (s *Server) attackStream(w http.ResponseWriter, r *http.Request) {
	s.scenarioStream(w, r, s.opts.Nodes.OpenAttackStream)
}

func (s *Server) scenarioStream(w http.ResponseWriter, r *http.Request,
	open func(ctx context.Context, base string, body []byte) (io.ReadCloser, error)) {
	var req struct {
		Node     string          `json:"node"`
		Scenario json.RawMessage `json:"scenario"`
		Speed    float64         `json:"speed"`
		Seed     *int64          `json:"seed,omitempty"`
		Start    float64         `json:"start"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	peer, ok := s.opts.Peers.Lookup(req.Node)
	if !ok {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("unknown node %q", req.Node))
		return
	}
	payload, _ := json.Marshal(map[string]any{"scenario": req.Scenario, "speed": req.Speed, "seed": req.Seed, "start": req.Start})
	body, err := open(r.Context(), peer.URL, payload)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.relaySSE(w, body)
}

// relaySSE copies a node's event stream to the client, flushing as it goes.
func (s *Server) relaySSE(w http.ResponseWriter, body io.ReadCloser) {
	defer body.Close()
	rc := http.NewResponseController(w)
	if err := rc.SetWriteDeadline(time.Time{}); err != nil {
		s.opts.Log.Warn("live stream: cannot clear write deadline", "err", err)
	}
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	rc.Flush()
	buf := make([]byte, 32<<10)
	for {
		n, readErr := body.Read(buf)
		if n > 0 {
			if _, err := w.Write(buf[:n]); err != nil {
				return
			}
			if err := rc.Flush(); err != nil {
				return
			}
		}
		if readErr != nil {
			return
		}
	}
}

// writeErr maps errors to responses: validation 400, unknown run 404, node
// 400/409/503 passed through unchanged, node timeout 504, other node failures 502.
func (s *Server) writeErr(w http.ResponseWriter, r *http.Request, err error) {
	var validation *runs.ValidationError
	var accepted *runs.AcceptedError
	var nodeErr *nodeclient.Error
	switch {
	case errors.As(err, &validation):
		writeError(w, http.StatusBadRequest, validation.Message)
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "run not found")
	case errors.As(err, &accepted):
		s.opts.Log.Error("run accepted but not recorded", "err", err, "batch_id", accepted.Created.BatchID)
		writeJSON(w, http.StatusInternalServerError, map[string]any{
			"error": accepted.Error(), "accepted": true, "run_id": accepted.Created.RunID,
			"coordinator": accepted.Created.Coordinator, "batch_id": accepted.Created.BatchID,
		})
	case errors.As(err, &nodeErr):
		switch {
		case nodeErr.Kind == nodeclient.KindStatus && (nodeErr.Status == 400 || nodeErr.Status == 409 ||
			nodeErr.Status == http.StatusLocked || nodeErr.Status == 503):
			// 423: that node's owner switched off sharing.
			if nodeErr.Body != nil {
				writeRaw(w, nodeErr.Status, nodeErr.Body)
			} else {
				writeError(w, nodeErr.Status, nodeErr.Message)
			}
		case nodeErr.Kind == nodeclient.KindStatus && nodeErr.Status == 404:
			writeError(w, http.StatusBadGateway, "the coordinator no longer knows this batch")
		case nodeErr.Kind == nodeclient.KindTimeout:
			writeError(w, http.StatusGatewayTimeout, nodeErr.Error())
		default:
			writeError(w, http.StatusBadGateway, nodeErr.Error())
		}
	default:
		s.opts.Log.Error("request failed", "method", r.Method, "path", r.URL.Path, "err", err)
		writeError(w, http.StatusInternalServerError, "internal error")
	}
}

// static serves the embedded GUI with an index.html fallback for client
// routes. Paths are cleaned and resolved inside the embedded FS only.
func (s *Server) static() http.Handler {
	files := http.FileServerFS(s.opts.Static)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if name != "" && name != "index.html" && fs.ValidPath(name) {
			if info, err := fs.Stat(s.opts.Static, name); err == nil && !info.IsDir() {
				if strings.HasPrefix(name, "assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				}
				r.URL.Path = "/" + name
				files.ServeHTTP(w, r)
				return
			}
		}
		index, err := fs.ReadFile(s.opts.Static, "index.html")
		if err != nil {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusNotFound)
			io.WriteString(w, notBuiltPage)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(index))
	})
}

const notBuiltPage = `<!doctype html><meta charset="utf-8"><title>p2p-sim gateway</title>
<p>The gateway is running, but the GUI bundle was not embedded in this build.</p>
<p>Build it with <code>cd web &amp;&amp; VITE_USE_MOCK=false npm run build</code>, copy <code>web/dist/*</code> into
<code>gateway/webui/dist/</code>, and rebuild the gateway. The Docker image does this automatically.</p>`

func (s *Server) auth(next http.Handler) http.Handler {
	if s.opts.Token == "" {
		return next
	}
	want := []byte("Bearer " + s.opts.Token)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") &&
			subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), want) != 1 {
			w.Header().Set("WWW-Authenticate", `Bearer realm="p2p-sim"`)
			writeError(w, http.StatusUnauthorized, "missing or invalid bearer token")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// guard refuses requests that a browser sent on behalf of another site, and
// requests addressed to a DNS name the gateway does not know.
//
//   - Host: IP literals, localhost, *.ts.net and AllowedHosts only (421
//     otherwise). A page that rebinds its own domain to 127.0.0.1 still sends
//     that domain as Host, so DNS rebinding gets nowhere.
//   - /api/*: a request marked cross-site or same-site by Sec-Fetch-Site, or
//     with a foreign Origin, is refused (403). This covers GET /api/stream,
//     which starts a simulation and could otherwise be triggered by an <img>.
//   - POST /api/*: the body must be application/json (415), which a plain
//     cross-site form cannot send.
func (s *Server) guard(next http.Handler) http.Handler {
	allowed := map[string]bool{}
	for _, h := range s.opts.AllowedHosts {
		if h = strings.ToLower(strings.TrimSpace(h)); h != "" {
			allowed[h] = true
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !hostAllowed(r.Host, allowed) {
			writeError(w, http.StatusMisdirectedRequest, "unknown host "+r.Host+"; add it to GATEWAY_ALLOWED_HOSTS")
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			if crossSite(r) {
				writeError(w, http.StatusForbidden, "cross-site requests are not allowed")
				return
			}
			if r.Method == http.MethodPost {
				if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
					writeError(w, http.StatusUnsupportedMediaType, "request body must be application/json")
					return
				}
			}
		}
		next.ServeHTTP(w, r)
	})
}

func hostAllowed(hostport string, extra map[string]bool) bool {
	host := hostport
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		host = h
	}
	host = strings.ToLower(strings.TrimSuffix(strings.Trim(host, "[]"), "."))
	switch {
	case host == "":
		return false
	case net.ParseIP(host) != nil, host == "localhost", strings.HasSuffix(host, ".localhost"),
		strings.HasSuffix(host, ".ts.net"):
		return true
	}
	return extra[host]
}

func crossSite(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Site") {
	case "", "same-origin", "none":
	default:
		return true
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return false
	}
	u, err := url.Parse(origin)
	return err != nil || u.Host == "" || !strings.EqualFold(u.Host, r.Host)
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		if strings.HasPrefix(r.URL.Path, "/api/") {
			h.Set("Cache-Control", "no-store")
		}
		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

// Unwrap lets http.ResponseController reach Flush and SetWriteDeadline.
func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		level := slog.LevelDebug
		if strings.HasPrefix(r.URL.Path, "/api/") && (r.Method != http.MethodGet || rec.status >= 400) {
			level = slog.LevelInfo
		}
		s.opts.Log.Log(r.Context(), level, "request", "method", r.Method, "path", r.URL.Path,
			"status", rec.status, "duration_ms", time.Since(start).Milliseconds())
	})
}

func (s *Server) recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				if v == http.ErrAbortHandler {
					panic(v)
				}
				s.opts.Log.Error("panic in handler", "path", r.URL.Path, "panic", fmt.Sprint(v))
				writeError(w, http.StatusInternalServerError, "internal error")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// decodeJSON reads one JSON object, rejecting unknown fields, trailing data
// and bodies over 1 MiB. It writes the error response itself.
func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	return decodeJSONLimit(w, r, dst, maxRequestBody, "1 MiB")
}

func decodeJSONLimit(w http.ResponseWriter, r *http.Request, dst any, limit int64, limitDescription string) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body exceeds "+limitDescription)
		} else {
			writeError(w, http.StatusBadRequest, "invalid JSON body: "+err.Error())
		}
		return false
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		writeError(w, http.StatusBadRequest, "invalid JSON body: unexpected data after the object")
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	body, err := json.Marshal(v)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeRaw(w, status, body)
}

func writeRaw(w http.ResponseWriter, status int, body []byte) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(body)
}

func writeError(w http.ResponseWriter, status int, message string) {
	body, _ := json.Marshal(map[string]string{"error": message})
	writeRaw(w, status, body)
}
