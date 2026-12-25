import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AttackReport } from "../api/types";
import { AttackRuntime } from "../components/attack/AttackRuntime";
import {
  attackRunFromMetrics, buildAttackScenario, normalizeConfig,
  type AttackKind, type AttackMetrics, type AttackSample,
} from "../lib/attack";
import { AttackReportView, CampaignTotals } from "./AttackReport";

const sample = (t: number, more: Partial<AttackSample> = {}): AttackSample => ({
  t, phase: "flood", threat: 0, attackLoad: 0, legitLoad: 0, capacity: 1, loadRatio: 0, impact: 0, impactPct: 0, latencyMs: 12,
  availability: 100, compromised: 0, botsActive: 0, blocked: 0, targetState: "secure", nodes: {}, ...more,
});

/** Threat is at its limit from 0.5 s to 1.5 s, load is heaviest at 1 s, and service is back at 2 s. */
const SAMPLES = [
  sample(0), sample(0.5, { threat: 100, loadRatio: 1.5, availability: 60 }), sample(1, { threat: 100, loadRatio: 2.2, availability: 40 }),
  sample(1.5, { threat: 100, loadRatio: 1.6, availability: 55 }),
  ...[2, 2.5, 3, 3.5].map((t) => sample(t)),
];

/** As an older node stored it: recovery is counted from the first sample at the limit. */
const metrics = (kind: AttackKind): AttackMetrics => ({
  kind, duration: 30, step: 0.5, samples: SAMPLES,
  summary: { peakThreat: 100, peakLoadRatio: 2.2, peakImpact: 10, peakCompromised: 8920.8, timeAboveCapacity: 1.5, recoverySeconds: 1.5, exfiltratedGb: 0, blockedPct: 60 },
  totals: { events: 5000, attack_sent: 700, attack_blocked: 300, legit_sent: 1, legit_served: 1, legit_failed: 0, infections: 2986 },
});

const text = (markup: string) => markup.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");

function page(kind: AttackKind, more: Partial<AttackMetrics> = {}): string {
  const report: AttackReport = {
    kind: "attack", batch_id: "attack-1", coordinator: "node-1", state: "complete", phase: "done",
    scenario: buildAttackScenario(normalizeConfig({ kind, duration: 30 })), base_seed: 1,
    plan: { ok: true, parts: 1, assignment: { dc: 0 }, cut_links: [], lookahead: 0.5, windows: 60, load: [1] },
    partitioned_wall_seconds: 1, partitions: {}, metrics: { ...metrics(kind), ...more },
  };
  return text(renderToStaticMarkup(<AttackReportView report={report} runId="r1" />));
}

function livePage(kind: AttackKind): string {
  const nothing = () => {};
  return text(renderToStaticMarkup(
    <AttackRuntime run={attackRunFromMetrics(normalizeConfig({ kind, duration: 30 }), metrics(kind))} clock={2} stage="complete"
      replaying={false} speed={4} selectedId={null} source="" canPlay onSelect={nothing} onSeek={nothing} onTogglePlay={nothing}
      onRestart={nothing} onSpeed={nothing} />,
  ));
}

const LABELS: Record<AttackKind, string> = {
  ddos: "Traffic blocked", synflood: "Traffic blocked", worm: "Hosts isolated", exfil: "Uploads blocked",
};

describe("attack figures on the pages", () => {
  it("shows the heaviest load as the worst moment, and recovery counted from it", () => {
    expect(page("ddos")).toContain("|1.0 s in, during flood, threat 100|");
    expect(page("ddos")).toContain("|Recovery|1.00 s|");
    expect(livePage("ddos")).toContain("|Recovery from peak|1.0s|");
  });

  it("says what the defenders stopped in each campaign", () => {
    for (const [kind, label] of Object.entries(LABELS) as Array<[AttackKind, string]>) {
      expect(page(kind)).toContain(`|${label}|60%|`);
      expect(livePage(kind)).toContain(`|${label}|60%|`);
    }
  });

  it("warns that an old exfiltration may understate its load", () => {
    expect(page("exfil")).toContain("may read too low");
    expect(page("exfil", { revision: 2 })).not.toContain("may read too low");
    expect(page("ddos")).not.toContain("may read too low");
  });

  it("names the asset a campaign is aimed at", () => {
    expect(livePage("synflood")).toContain("|Target posture|secure|API|");
    expect(livePage("ddos")).toContain("|Target posture|secure|DC-CORE|");
  });

  it("counts real workstations, and blocked traffic only where there is any", () => {
    const totals = (kind: AttackKind) => {
      const of = metrics(kind);
      return text(renderToStaticMarkup(<CampaignTotals metrics={of} totals={of.totals!} />));
    };
    expect(totals("exfil")).toContain("|Workstations infected|8,921|");
    expect(totals("exfil")).toContain("300 blocked");
    expect(totals("worm")).toContain("|Workstations infected|8,921|");
    expect(totals("worm")).not.toContain("blocked");
    expect(totals("ddos")).not.toContain("infected");
  });
});
