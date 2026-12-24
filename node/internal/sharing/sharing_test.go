package sharing

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadDefaultsToSharing(t *testing.T) {
	s, err := Load(filepath.Join(t.TempDir(), "missing.json"))
	if err != nil || !s.Enabled() {
		t.Fatalf("enabled=%v err=%v", s.Enabled(), err)
	}
}

func TestSetPersistsAcrossLoad(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sharing.json")
	s, _ := Load(path)
	if err := s.Set(false); err != nil {
		t.Fatal(err)
	}
	again, err := Load(path)
	if err != nil || again.Enabled() {
		t.Fatalf("reloaded enabled=%v err=%v, want false", again.Enabled(), err)
	}
}

func TestSetKeepsOldValueWhenSaveFails(t *testing.T) {
	s, _ := Load(filepath.Join(t.TempDir(), "no-such-dir", "sharing.json"))
	if err := s.Set(false); err == nil {
		t.Fatal("want a save error")
	}
	if !s.Enabled() {
		t.Fatal("setting changed although it was not saved")
	}
}

func serve(t *testing.T, s *State, admin string, method, path, body string, headers map[string]string) int {
	t.Helper()
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusTeapot) })
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	Gate(s, admin, next).ServeHTTP(rec, req)
	return rec.Code
}

func TestGate(t *testing.T) {
	s, _ := Load("")
	admin := map[string]string{AdminHeader: "secret"}
	wrong := map[string]string{AdminHeader: "nope"}

	// Sharing: everything passes.
	if c := serve(t, s, "secret", "POST", "/task", "{}", nil); c != http.StatusTeapot {
		t.Fatalf("sharing /task = %d", c)
	}
	// Only the admin may switch it off.
	if c := serve(t, s, "secret", "PUT", "/sharing", `{"sharing":false}`, wrong); c != http.StatusForbidden {
		t.Fatalf("wrong admin = %d", c)
	}
	if c := serve(t, s, "", "PUT", "/sharing", `{"sharing":false}`, admin); c != http.StatusForbidden {
		t.Fatalf("no admin token configured = %d", c)
	}
	if c := serve(t, s, "secret", "PUT", "/sharing", `{}`, admin); c != http.StatusBadRequest {
		t.Fatalf("missing field = %d", c)
	}
	if c := serve(t, s, "secret", "PUT", "/sharing", `{"sharing":false}`, admin); c != http.StatusOK || s.Enabled() {
		t.Fatalf("switch off = %d enabled=%v", c, s.Enabled())
	}

	cases := []struct {
		method, path string
		headers      map[string]string
		want         int
	}{
		{"POST", "/task", nil, http.StatusLocked},
		{"POST", "/run", nil, http.StatusLocked},
		{"POST", "/netstream", nil, http.StatusLocked},
		{"POST", "/attackstream", nil, http.StatusLocked},
		{"GET", "/stream", nil, http.StatusLocked},
		{"POST", "/pdes/run-1/open", nil, http.StatusLocked},
		{"POST", "/attack/run-1/open", nil, http.StatusLocked},
		// Runs already open here keep going; reads always pass.
		{"POST", "/pdes/run-1/step", nil, http.StatusTeapot},
		{"POST", "/pdes/plan", nil, http.StatusTeapot},
		{"GET", "/health", nil, http.StatusTeapot},
		{"GET", "/status", nil, http.StatusTeapot},
		{"GET", "/sharing", nil, http.StatusOK},
		// This machine's gateway may still start work.
		{"POST", "/run", admin, http.StatusTeapot},
		{"GET", "/stream", admin, http.StatusTeapot},
		{"POST", "/task", wrong, http.StatusLocked},
	}
	for _, c := range cases {
		if got := serve(t, s, "secret", c.method, c.path, "{}", c.headers); got != c.want {
			t.Errorf("%s %s (headers %v) = %d, want %d", c.method, c.path, c.headers, got, c.want)
		}
	}
}
