import { RunError } from "../components/RunError";
import { useMemo, useState } from "react";
import type { AttackReport } from "../api/types";
import { AttackMap } from "../components/AttackMap";
import { CopyJsonButton } from "../components/CopyJsonButton";
import { EmptyState, Notice, SectionTitle, Disclosure } from "../components/PagePrimitives";
import { PartitionTimingList } from "../components/PartitionTiming";
import { ReportToolbar } from "../components/ReportHeader";
import { ASPECT_WORD, SignalHead, aspectFor } from "../components/Signals";
import { Figure } from "./NetworkReport";
import {
  ATTACK_SCENARIOS, attackRunFromMetrics, compact, percent, recoveryText, understatesLoad, workstationsInfected, worstSample,
  type AttackConfig, type AttackMetrics, type AttackTotals,
} from "../lib/attack";
import { formatDuration, formatSpeedup } from "../lib/format";
import { partitionBreakdown } from "../lib/pdes";
import { Button } from "@/components/ui/button";

function configFor(report: AttackReport): AttackConfig {
  const scenario = report.scenario;
  return {
    kind: scenario.kind,
    seed: scenario.seed,
    duration: scenario.duration,
    scale: scenario.scale,
    intensity: scenario.intensity,
    capacity: scenario.capacity,
    defense: scenario.defense,
    detect: scenario.detect ?? ATTACK_SCENARIOS[scenario.kind].defaultDetect,
  };
}

function impactValue(report: AttackReport): { label: string; value: string } {
  const summary = report.metrics?.summary;
  const scenario = ATTACK_SCENARIOS[report.scenario.kind];
  if (!summary) return { label: scenario.impactLabel, value: "--" };
  if (report.scenario.kind === "exfil") {
    return { label: "Data exfiltrated", value: `${summary.exfiltratedGb.toFixed(1)} GB` };
  }
  return { label: scenario.impactLabel, value: percent(summary.peakImpact, summary.peakImpact < 10 ? 1 : 0) };
}

/** What the simulated events add up to, as rows of a number list. */
export function CampaignTotals({ metrics, totals }: { metrics: AttackMetrics; totals: AttackTotals }) {
  const infected = workstationsInfected(metrics);
  return (
    <>
      {/* A worm is stopped by isolating hosts, so no traffic is ever blocked. */}
      <div><dt>Attack traffic sent</dt><dd>{compact(totals.attack_sent, 1)}{metrics.kind !== "worm" && `, ${compact(totals.attack_blocked, 1)} blocked`}</dd></div>
      <div><dt>Legitimate requests</dt><dd>{compact(totals.legit_sent, 1)} sent, {compact(totals.legit_served, 1)} served, {compact(totals.legit_failed, 1)} failed</dd></div>
      {infected !== null && <div><dt>Workstations infected</dt><dd>{infected.toLocaleString()}</dd></div>}
    </>
  );
}

export function AttackReportView({ report }: { report: AttackReport; runId: string }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const scenario = ATTACK_SCENARIOS[report.scenario.kind];
  const config = configFor(report);
  const run = useMemo(
    () => (report.metrics ? attackRunFromMetrics(config, report.metrics) : null),
    // The report object is immutable for this page instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [report],
  );
  const peak = run ? worstSample(run.samples) : null;
  const breakdown = partitionBreakdown(report.partitions);
  const summary = run?.summary;
  const impact = impactValue(report);
  const parts = new Map<number, string[]>();
  for (const [node, part] of Object.entries(report.plan.assignment)) {
    parts.set(part, [...(parts.get(part) ?? []), node]);
  }
  const identical = report.results_identical;
  // Runs stored before campaigns were simulated have no event totals.
  const simulated = Boolean(report.metrics?.totals);
  const tone = report.state === "failed" || identical === false ? "danger" : identical === true || report.state === "complete" ? "clear" : "active";

  return (
    <div className="report">
      <ReportToolbar actions={<>
        <Button asChild variant="outline"><a href="#/new/attack">Set up another campaign</a></Button>
        <CopyJsonButton value={report} label="Copy report as JSON" />
      </>}>
        {scenario.label}: {scenario.tagline} {report.plan.parts === 1 ? "Computed by one node." : `Computed by ${report.plan.parts} nodes advancing in lock-step.`}
      </ReportToolbar>

      {report.stale && <Notice kind="warning">This is a stored snapshot: the coordinator is unavailable.</Notice>}

      {report.metrics && understatesLoad(report.metrics) && (
        <Notice kind="warning">
          An earlier version simulated this run. It did not count uploads that a full egress dropped, so peak load,
          threat, time over capacity and recovery may read too low.
        </Notice>
      )}

      <section className={`verdict verdict--${tone}`} aria-labelledby="attack-verdict">
        <SignalHead aspect={aspectFor(tone)} label={`Signal: ${ASPECT_WORD[aspectFor(tone)]}`} />
        <div>
          <h2 id="attack-verdict" className="verdict-word">
            {report.state === "failed" ? "The campaign failed" : identical === true ? "Identical to one node" : identical === false ? "Differs from one node" : report.state === "complete" ? "Campaign complete" : "Still running"}
          </h2>
          {report.state === "failed"
            ? <RunError title={`It stopped${report.failed_node ? ` on ${report.failed_node}` : ""}.`} raw={report.error} fallback="The coordinator reported a partition failure." />
            : identical === true ? <p>The campaign samples merged from every node equal the same campaign computed on one node, sample for sample.</p>
              : identical === false ? <p>The merged samples differ from the one-node run. The first differing sample is at <code>{report.first_difference ?? "an unknown path"}</code>.</p>
                : simulated && <p>Every figure comes from simulated events. The same seed and settings give the same campaign again, on any node.</p>}
          {report.metrics && !simulated && <p>An earlier version computed this run from formulas. Campaigns are now simulated event by event, so the same seed gives different figures today.</p>}
        </div>
      </section>

      <dl className="figures">
        <Figure label="Peak threat" value={summary ? summary.peakThreat.toFixed(0) : "--"} unit="of 100" />
        <Figure label="Peak load" value={summary ? `${summary.peakLoadRatio.toFixed(2)}×` : "--"} unit="capacity" />
        <Figure label={impact.label} value={impact.value} />
        <Figure label="Time over capacity" value={summary ? formatDuration(summary.timeAboveCapacity) : "--"} />
        <Figure label="Recovery" value={summary ? recoveryText(summary.recoverySeconds, formatDuration) : "--"} />
        <Figure label={scenario.blockedLabel} value={summary ? percent(summary.blockedPct) : "--"} />
        {report.metrics?.totals && <Figure label="Events simulated" value={report.metrics.totals.events.toLocaleString()} />}
      </dl>

      {run && peak && (
        <>
          <SectionTitle title="The worst moment" note={`${peak.t.toFixed(1)} s in, during ${peak.phase}, threat ${peak.threat.toFixed(0)}`} />
          <div className="attack-report-map">
            <AttackMap run={run} sample={peak} clock={peak.t} selectedId={selectedId} onSelect={setSelectedId} />
          </div>
        </>
      )}

      <SectionTitle title="Where each node's time went" note={`Computing ${breakdown.totalCompute.toFixed(2)} s in all, waiting at the barrier ${breakdown.totalWait.toFixed(2)} s`} />
      <PartitionTimingList breakdown={breakdown} messagesDetail />

      <SectionTitle title="How the estate was divided" note={`${report.scenario.nodes.length} assets in ${report.plan.parts} part${report.plan.parts === 1 ? "" : "s"}`} />
      <ul className="part-list">
        {[...parts.entries()].sort(([a], [b]) => a - b).map(([part, nodes]) => (
          <li key={part}>
            <span className="part-list-head"><i className={`partition-swatch partition-${part % 6}`} aria-hidden="true" /><strong>Part {part + 1}</strong><span>{nodes.length} assets</span></span>
            <p>{nodes.join(", ")}</p>
          </li>
        ))}
      </ul>

      <Disclosure title="Execution" note={<>{report.plan.parts === 1 ? "One worker" : `${report.plan.parts} partitions in lock-step`}</>}>
        <dl className="number-list">
          <div><dt>Wall-clock time</dt><dd>{formatDuration(report.partitioned_wall_seconds)}</dd></div>
          <div><dt>On one node</dt><dd>{report.baseline_wall_seconds === undefined ? "Not run" : formatDuration(report.baseline_wall_seconds)}</dd></div>
          <div><dt>Speedup</dt><dd>{report.speedup === undefined ? "--" : formatSpeedup(report.speedup)}</dd></div>
          <div><dt>Lookahead and windows</dt><dd>{report.plan.lookahead.toPrecision(4)} s, {report.plan.windows.toLocaleString()} windows</dd></div>
          <div><dt>Campaign scale</dt><dd>{compact(report.scenario.scale, 1)}</dd></div>
          <div><dt>Defensive posture</dt><dd>{report.scenario.defense}%</dd></div>
          <div><dt>Detection time</dt><dd>{formatDuration(config.detect * config.duration)}</dd></div>
          {report.metrics && <div><dt>Samples merged</dt><dd>{report.metrics.samples.length.toLocaleString()} over {formatDuration(report.metrics.duration)}</dd></div>}
          {report.metrics?.totals && <CampaignTotals metrics={report.metrics} totals={report.metrics.totals} />}
        </dl>
      </Disclosure>

      {!report.metrics && <EmptyState title="No merged samples"><span>The run stopped before the partitions could merge their samples. Run it again from the Live tab.</span></EmptyState>}
    </div>
  );
}
