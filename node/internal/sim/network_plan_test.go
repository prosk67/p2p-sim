package sim

import (
	"context"
	"errors"
	"os/exec"
	"strings"
	"testing"
)

func TestNetworkPlan(t *testing.T) {
	output := `{"ok":true,"parts":2,"assignment":{"h1":0,"r1":0},"cut_links":["l1"],"lookahead":0.5,"windows":20,"load":[1,1]}`
	network := &Network{
		Python: "python3",
		Script: "netsim.py",
		Command: func(ctx context.Context, _ string, _ ...string) *exec.Cmd {
			return exec.CommandContext(ctx, "sh", "-c", "cat >/dev/null; printf '%s\\n' '"+output+"'")
		},
	}
	plan, err := network.Plan(context.Background(), []byte(`{}`), 2)
	if err != nil {
		t.Fatal(err)
	}
	if !plan.OK || plan.Parts != 2 || plan.Assignment["r1"] != 0 || plan.Lookahead != 0.5 {
		t.Fatalf("plan = %+v", plan)
	}
}

func TestNetworkPlanReturnsScenarioErrors(t *testing.T) {
	network := &Network{
		Python: "python3",
		Script: "netsim.py",
		Command: func(ctx context.Context, _ string, _ ...string) *exec.Cmd {
			return exec.CommandContext(ctx, "sh", "-c", "cat >/dev/null; echo 'invalid scenario: too many parts' >&2; exit 1")
		},
	}
	_, err := network.Plan(context.Background(), []byte(`{}`), 2)
	var scenarioErr *ScenarioError
	if !strings.Contains(err.Error(), "too many parts") || !errors.As(err, &scenarioErr) {
		t.Fatalf("err = %v; want ScenarioError", err)
	}
}

// The plan of a campaign with hundreds of endpoints lists every route that
// crosses partitions, which takes more than the 1 MiB of a stream line.
func TestNetworkPlanReadsAPlanLargerThanAStreamLine(t *testing.T) {
	network := &Network{
		Python: "python3",
		Script: "attacksim.py",
		Command: func(ctx context.Context, _ string, _ ...string) *exec.Cmd {
			return exec.CommandContext(ctx, "sh", "-c",
				`cat >/dev/null; printf '{"ok":true,"parts":2,"assignment":{"h1":0},"lookahead":0.5,"windows":20,"load":[1,1],"cut_links":["'; `+
					`head -c 2097152 /dev/zero | tr '\0' x; printf '"]}\n'`)
		},
	}
	plan, err := network.Plan(context.Background(), []byte(`{}`), 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.CutLinks) != 1 || len(plan.CutLinks[0]) != 2<<20 {
		t.Fatalf("plan has %d cut links; want the whole 2 MiB one", len(plan.CutLinks))
	}
}

// Attack campaigns merge into one metrics line far larger than a stream
// event; the merger must not cut it off at the 1 MiB stream-line bound.
func TestNetworkMergeReadsMetricsLargerThanAStreamLine(t *testing.T) {
	network := &Network{
		Python: "python3",
		Script: "netsim.py",
		Command: func(ctx context.Context, _ string, _ ...string) *exec.Cmd {
			// One JSON line of about 3 MiB: {"pad":"xxx…"}
			return exec.CommandContext(ctx, "sh", "-c",
				`cat >/dev/null; printf '{"pad":"'; head -c 3145728 /dev/zero | tr '\0' x; printf '"}\n'`)
		},
	}
	metrics, err := network.Merge(context.Background(), []byte(`{}`), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(metrics) < 3<<20 {
		t.Fatalf("metrics length = %d; want the whole 3 MiB line", len(metrics))
	}
}
