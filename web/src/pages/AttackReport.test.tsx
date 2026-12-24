import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AttackReport } from "../api/types";
import { buildAttackScenario, normalizeConfig, type AttackKind, type AttackSample } from "../lib/attack";
import { AttackReportView } from "./AttackReport";

const quiet: AttackSample = {
  t: 0, phase: "p", threat: 0, attackLoad: 0, legitLoad: 0, capacity: 1, loadRatio: 0, impact: 0, impactPct: 0, latencyMs: 12,
  availability: 100, compromised: 0, botsActive: 0, blocked: 0, targetState: "secure", nodes: {},
};

function page(kind: AttackKind): string {
  const report: AttackReport = {
    kind: "attack", batch_id: "attack-1", coordinator: "node-1", state: "complete", phase: "done",
    scenario: buildAttackScenario(normalizeConfig({ kind, duration: 30 })), base_seed: 1,
    plan: { ok: true, parts: 1, assignment: { dc: 0 }, cut_links: [], lookahead: 0.5, windows: 60, load: [1] },
    partitioned_wall_seconds: 1, partitions: {},
    metrics: {
      kind, duration: 30, step: 0.5, samples: [quiet],
      summary: { peakThreat: 50, peakLoadRatio: 1, peakImpact: 10, peakCompromised: 0, timeAboveCapacity: 0, recoverySeconds: null, exfiltratedGb: 0, blockedPct: 60 },
      totals: { events: 5000, attack_sent: 1, attack_blocked: 1, legit_sent: 1, legit_served: 1, legit_failed: 0, infections: 0 },
    },
  };
  return renderToStaticMarkup(<AttackReportView report={report} runId="r1" />);
}

describe("AttackReportView", () => {
  it("says what the defenders stopped in each campaign", () => {
    expect(page("ddos")).toContain("Traffic blocked");
    expect(page("exfil")).toContain("Uploads blocked");
    expect(page("worm")).toContain("Hosts isolated");
    expect(page("worm")).not.toContain("Traffic blocked");
  });
});
