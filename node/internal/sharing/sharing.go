// Package sharing holds a node's "share my compute" switch.
//
// A sharing node accepts work from the rest of the pool, as every node always
// did. A node that is not sharing refuses new work sent by other machines
// (tasks, partitioned-run workers, live streams, runs started by another
// machine's gateway) but still coordinates runs its own gateway starts, and
// those runs still spread over every node that is sharing. Work already
// running when the switch is turned off finishes normally.
//
// The setting is saved to a small JSON file so it survives a restart. With no
// file yet, the node shares.
//
// Only this machine's gateway may change the setting or bypass it: it proves
// that with the node's admin token (NODE_ADMIN_TOKEN), sent in AdminHeader.
// The pool token is not enough, since every machine in the pool knows it.
package sharing

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// AdminHeader carries the node's admin token. Only the gateway on the same
// machine knows it.
const AdminHeader = "X-Node-Admin"

// StatusNotSharing is the HTTP status a node answers when it refuses work
// because it is not sharing (423 Locked). Peers map it to task.ErrNotSharing.
const StatusNotSharing = http.StatusLocked

// State is the current setting. It is safe for concurrent use.
type State struct {
	mu        sync.RWMutex
	enabled   bool
	changedAt time.Time
	path      string // empty: not persisted
}

type file struct {
	Sharing   bool      `json:"sharing"`
	ChangedAt time.Time `json:"changed_at"`
}

// Load reads the saved setting from path. A missing file means sharing is on;
// an empty path keeps the setting in memory only.
func Load(path string) (*State, error) {
	s := &State{enabled: true, path: path}
	if path == "" {
		return s, nil
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read sharing state: %w", err)
	}
	var f file
	if err := json.Unmarshal(data, &f); err != nil {
		return nil, fmt.Errorf("parse sharing state %s: %w", path, err)
	}
	s.enabled, s.changedAt = f.Sharing, f.ChangedAt
	return s, nil
}

// Enabled reports whether this node accepts work from other machines.
func (s *State) Enabled() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.enabled
}

// Snapshot returns the setting and when it last changed (zero if never).
func (s *State) Snapshot() (enabled bool, changedAt time.Time) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.enabled, s.changedAt
}

// Set changes the setting and saves it. On a save error the setting is left
// unchanged, so memory and disk never disagree.
func (s *State) Set(enabled bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	if s.path != "" {
		if err := writeFile(s.path, file{Sharing: enabled, ChangedAt: now}); err != nil {
			return err
		}
	}
	s.enabled, s.changedAt = enabled, now
	return nil
}

// writeFile replaces path atomically: a crash leaves the old or the new file.
func writeFile(path string, f file) error {
	data, err := json.Marshal(f)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".sharing-*.json")
	if err != nil {
		return fmt.Errorf("save sharing state: %w", err)
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return fmt.Errorf("save sharing state: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("save sharing state: %w", err)
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		return fmt.Errorf("save sharing state: %w", err)
	}
	return nil
}

// IsAdmin reports whether r carries this node's admin token. With no token
// configured nobody is admin.
func IsAdmin(r *http.Request, adminToken string) bool {
	if adminToken == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(r.Header.Get(AdminHeader)), []byte(adminToken)) == 1
}

// startsWork reports whether a request would start new work on this node.
// Reads, and steps of partitioned runs that are already open here, are not
// refused, so turning sharing off never breaks a run in progress.
func startsWork(r *http.Request) bool {
	p := r.URL.Path
	switch {
	case r.Method == http.MethodGet && p == "/stream":
		return true
	case r.Method != http.MethodPost:
		return false
	case p == "/task", p == "/run", p == "/netrun", p == "/netstream", p == "/pdesrun", p == "/attackrun",
		p == "/attackstream":
		return true
	case (strings.HasPrefix(p, "/pdes/") || strings.HasPrefix(p, "/attack/")) && strings.HasSuffix(p, "/open"):
		return true
	}
	return false
}

// Gate wraps next: while s is not sharing, requests that start new work are
// refused with 423 unless they carry the admin token. It also serves
// GET /sharing (anyone with pool access) and PUT /sharing (admin only).
func Gate(s *State, adminToken string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/sharing" {
			serveSetting(w, r, s, adminToken)
			return
		}
		if startsWork(r) && !s.Enabled() && !IsAdmin(r, adminToken) {
			writeJSON(w, StatusNotSharing, map[string]any{
				"error":   "this node is not sharing its compute with the pool",
				"sharing": false,
			})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func serveSetting(w http.ResponseWriter, r *http.Request, s *State, adminToken string) {
	switch r.Method {
	case http.MethodGet:
	case http.MethodPut:
		if adminToken == "" {
			writeJSON(w, http.StatusForbidden, map[string]string{
				"error": "sharing cannot be changed: NODE_ADMIN_TOKEN is not set on this node"})
			return
		}
		if !IsAdmin(r, adminToken) {
			writeJSON(w, http.StatusForbidden, map[string]string{
				"error": "only this machine's gateway can change sharing"})
			return
		}
		var body struct {
			Sharing *bool `json:"sharing"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&body); err != nil && !errors.Is(err, io.EOF) || body.Sharing == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": `body must be {"sharing": true|false}`})
			return
		}
		if err := s.Set(*body.Sharing); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
	default:
		w.Header().Set("Allow", "GET, PUT")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	enabled, changedAt := s.Snapshot()
	out := map[string]any{"sharing": enabled, "controllable": adminToken != ""}
	if !changedAt.IsZero() {
		out["changed_at"] = changedAt
	}
	writeJSON(w, http.StatusOK, out)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
