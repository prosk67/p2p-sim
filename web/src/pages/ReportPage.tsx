import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiError, createApiClient } from "../api/client";
import type { MetricComparison, MockScenario, NetworkReport, NodeReport, RunRecord, RunReport } from "../api/types";
import { NetworkReportView } from "./NetworkReport";
import { PDESReportView } from "./PDESReport";
import { AttackReportView } from "./AttackReport";
import { MetricDotWhisker } from "../components/charts/DotWhisker";
import { CopyJsonButton } from "../components/CopyJsonButton";
import { EmptyState, LoadingState, Notice, SectionTitle } from "../components/PagePrimitives";
import { ReportToolbar } from "../components/ReportHeader";
import { Fact, Facts, Lamp, SeedPlate, ASPECT_WORD, SignalHead, aspectFor } from "../components/Signals";
import { WorkPerNode } from "../components/WorkPerNode";
import { runHref } from "../lib/routes";

import { verdictSentence } from "../lib/verdict";
import { formatDuration, formatNumber, formatPercent, formatSpeedup, plural } from "../lib/format";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";

function isNetworkReport(report: RunReport): report is NetworkReport {
  return "kind" in report && report.kind === "network";
}

const SMALL_SAMPLE = 30;

function MetricColumn({ title, symbol, metric, informational }: { title: string; symbol: string; metric: MetricComparison | null; informational?: boolean }) {
  const ok = metric ? metric.within_tolerance && metric.theoretical_in_ci : false;
  return (
    <article className="metric">
      <header className="metric-head">
        <h3>{title}</h3>
        <span className="metric-symbol">{symbol}</span>
      </header>
      {metric ? (
        <>
          <p className="metric-figure">
            <strong>{formatNumber(metric.mean, 3)}</strong>
            <span>measured, against {formatNumber(metric.theoretical, 3)} predicted</span>
          </p>
          <MetricDotWhisker metric={metric} label={title} />
          {informational
            ? <p className="metric-check"><Lamp tone="off" />Shown for reference; not part of the verdict</p>
            : <p className={`metric-check${ok ? " is-ok" : " is-bad"}`}>
              <Lamp tone={ok ? "clear" : "danger"} />
              {metric.within_tolerance ? `${metric.rel_error_pct.toFixed(1)}% off, inside the ${metric.tolerance_pct}% allowed` : `${metric.rel_error_pct.toFixed(1)}% off, more than the ${metric.tolerance_pct}% allowed`}
              {metric.theoretical_in_ci ? "; theory is inside the 95% range" : "; theory is outside the 95% range"}
            </p>}
          <details className="metric-details">
            <summary>All numbers</summary>
            <dl className="number-list">
              <div><dt>Average over {metric.n} runs</dt><dd>{formatNumber(metric.mean)}</dd></div>
              <div><dt>Predicted by M/M/1</dt><dd>{formatNumber(metric.theoretical)}</dd></div>
              <div><dt>95% range for the average</dt><dd>{formatNumber(metric.ci95_low)} to {formatNumber(metric.ci95_high)}</dd></div>
              <div><dt>Standard deviation</dt><dd>{formatNumber(metric.stddev)}</dd></div>
            </dl>
          </details>
        </>
      ) : <p className="quiet-line">Needs at least two finished replications.</p>}
    </article>
  );
}

function SerialMatch({ report }: { report: NodeReport }) {
  const match = report.timing.serial_results_match_distributed;
  if (match === undefined) {
    return <p className="check-line"><Lamp tone="off" />{report.timing.serial_note ?? "The one-node check was not run for this batch."}</p>;
  }
  return match
    ? <p className="check-line is-ok"><Lamp tone="clear" />The same seeds on one node gave identical results, replication for replication.</p>
    : <div className="signal-banner signal-banner--danger" role="alert"><strong>The one-node results differ from the distributed results.</strong><p>The same seeds produced different numbers, so these results do not reproduce across nodes. Investigate before trusting this batch.</p></div>;
}

export function ReportPage({ runId, scenario }: { runId: string; scenario: MockScenario }) {
  const api = useMemo(() => createApiClient(scenario), [scenario]);
  const [record, setRecord] = useState<RunRecord | null>(null);
  const [report, setReport] = useState<RunReport | null>(null);
  const [error, setError] = useState<{ message: string; status: number | null } | null>(null);

  useEffect(() => {
    let active = true;
    setRecord(null);
    setReport(null);
    setError(null);
    api.getRun(runId).then((nextRecord) => {
      if (active) setRecord(nextRecord);
    }).catch(() => undefined);
    api.getReport(runId).then((nextReport) => {
      if (active) setReport(nextReport);
    }).catch((cause: unknown) => {
      if (active) setError({
        message: cause instanceof Error ? cause.message : "Could not load the report.",
        status: cause instanceof ApiError ? cause.status : null,
      });
    });
    return () => { active = false; };
  }, [api, runId]);

  if (error) {
    const lost = record?.state === "coordinator_lost";
    return (
      <EmptyState title={error.status === 404 ? "This run is not on record" : lost ? "No report: the coordinator was lost" : "The report could not be loaded"}>
        <span>{lost ? "The report lived on the coordinating node, which stopped answering. The seed still reproduces the run." : error.message}</span>
        {lost
          ? <a href={`#/new/queue?resubmit=${encodeURIComponent(runId)}`}>Run again with the same seed</a>
          : <a href={runHref(runId, "live")}>Open the live view</a>}
      </EmptyState>
    );
  }
  if (!report) return <LoadingState>Loading the report</LoadingState>;

  if (isNetworkReport(report)) return <NetworkReportView report={report} runId={runId} api={api} />;
  if ("kind" in report && report.kind === "pdes") return <PDESReportView report={report} runId={runId} api={api} />;
  if ("kind" in report && report.kind === "attack") return <AttackReportView report={report} runId={runId} />;

  const n = report.mean_wait_time?.n ?? report.tasks.complete;
  const verdictTone = report.verdict === "PASS" ? "clear" : report.verdict === "FAIL" ? "danger" : "active";
  const verdictWord = report.verdict === "PASS" ? "Matches theory" : report.verdict === "FAIL" ? "Does not match theory" : "Still running";
  const warnings: ReactNode[] = [];
  if (report.stale) warnings.push(<>This is a stored snapshot: the coordinator is unavailable, so the report may be out of date.</>);
  if (report.verdict === "PENDING") warnings.push(<>The batch is still running, so these numbers will change.</>);
  if (n < SMALL_SAMPLE) warnings.push(<>Only {n} replications finished. The 95% ranges here assume at least {SMALL_SAMPLE}, so read them loosely.</>);
  const rho = report.theoretical.rho;

  return (
    <div className="report">
      <ReportToolbar actions={<CopyJsonButton value={report} label="Copy report as JSON" />}>
        {n.toLocaleString()} independent replications of one M/M/1 queue, averaged and compared with the formula.
      </ReportToolbar>

      {warnings.length > 0 && (
        <Notice kind="warning" className="notice-list-notice">
          <ul className="notice-list">{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        </Notice>
      )}

      <section className={`verdict verdict--${verdictTone}`} aria-labelledby="verdict-word">
        <SignalHead aspect={aspectFor(verdictTone)} flashing={report.verdict === "PENDING"} label={`Signal: ${ASPECT_WORD[aspectFor(verdictTone)]}`} />
        <div>
          <h2 id="verdict-word" className="verdict-word">{verdictWord}</h2>
          <p>{verdictSentence(report).replace(/^(Matches|Does not match) queueing theory\.\s*/, "")}</p>
          {report.verdict_detail && <details className="tech-detail"><summary>Technical detail</summary><code>{report.verdict_detail}</code></details>}
        </div>
      </section>

      <SectionTitle title="Measured against the formula" note="Dot: average over all runs. Whiskers: 95% range for that average. Line: the prediction. Band: the error allowed." />
      <div className="metric-row">
        {report.mean_wait_time && <MetricColumn title="Time in system" symbol="W = 1 / (μ − λ)" metric={report.mean_wait_time} />}
        {report.mean_queue_length && <MetricColumn title="Number in system" symbol="L = ρ / (1 − ρ)" metric={report.mean_queue_length} />}
        {report.utilization && <MetricColumn title="Server busy" symbol="ρ = λ / μ" metric={report.utilization} informational />}
      </div>

      <div className="report-columns">
        <section aria-label="Work per node">
          <SectionTitle title="Work per node" note="Replications each node finished" />
          <WorkPerNode counts={report.tasks_per_peer}
            note={`${plural(report.timing.distributed_peers, "node", "nodes")} in the pool. ${plural(report.tasks.failed_attempts, "failed attempt was", "failed attempts were")} retried on another node; ${plural(report.tasks.failed, "replication", "replications")} failed for good.`} />
        </section>
        <section aria-label="Timing">
          <SectionTitle title="Time taken" note="Across the pool, and on one node" />
          <p className="big-figure big-figure--speed">
            <strong>{formatSpeedup(report.timing.speedup)}</strong>
            <span>{report.timing.speedup ? "faster than one node" : "speedup needs the one-node check"}</span>
          </p>
          <dl className="number-list">
            <div><dt>Across the pool</dt><dd>{formatDuration(report.timing.distributed_wall_clock_seconds)}</dd></div>
            <div><dt>On {report.timing.serial_peer ?? "one node"} alone</dt><dd>{formatDuration(report.timing.serial_wall_clock_seconds)}</dd></div>
            <div><dt>All replication runtimes added up</dt><dd>{formatDuration(report.timing.sum_replication_runtime_seconds)}</dd></div>
          </dl>
          <SerialMatch report={report} />
        </section>
      </div>

      {report.failed_tasks.length > 0 && (
        <>
          <SectionTitle title="Replications that failed for good" note={`${report.failed_tasks.length}`} />
          <div className="table-frame">
            <Table className="data-table">
              <TableHeader><TableRow><TableHead scope="col">Task</TableHead><TableHead scope="col">Seed</TableHead><TableHead scope="col">Attempts</TableHead><TableHead scope="col">Last error</TableHead></TableRow></TableHeader>
              <TableBody>{report.failed_tasks.map((task) => <TableRow key={task.task_id}><TableCell>{task.task_id}</TableCell><TableCell><code className="code-id">{task.seed}</code></TableCell><TableCell>{task.attempts}</TableCell><TableCell>{task.error}</TableCell></TableRow>)}</TableBody>
            </Table>
          </div>
        </>
      )}

      <SectionTitle title="Settings" note="Everything needed to run this again" />
      <Facts className="facts--grid">
        <Fact label="Arrival rate λ">{report.params.lambda}</Fact>
        <Fact label="Service rate μ">{report.params.mu}</Fact>
        <Fact label="Load ρ">{Number.isFinite(rho) ? `${(rho * 100).toFixed(0)}%` : "--"}</Fact>
        <Fact label="Simulated time">{report.params.sim_time}</Fact>
        <Fact label="Warm-up discarded">{report.params.warmup_time}</Fact>
        <Fact label="Replications">{report.replications_requested}</Fact>
        <Fact label="Error allowed">{formatPercent(report.tolerance_pct, 0)}</Fact>
        <Fact label="Seeds"><SeedPlate seed={report.base_seed} label="From" /></Fact>
      </Facts>
      <details className="tech-detail">
        <summary>Method</summary>
        <dl className="number-list">
          <div><dt>Confidence interval</dt><dd>{report.ci_method}</dd></div>
          <div><dt>Seed scheme</dt><dd>{report.seed_scheme}</dd></div>
        </dl>
      </details>
    </div>
  );
}
