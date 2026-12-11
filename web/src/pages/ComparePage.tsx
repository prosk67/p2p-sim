import { Star } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createApiClient } from "../api/client";
import type { MockScenario, NodeReport, RunRecord } from "../api/types";
import { EmptyState, LoadingState, Notice, PageHeading } from "../components/PagePrimitives";
import { StateBadge } from "../components/RunBits";
import { LineBullet } from "../components/Signals";
import { getBaseline } from "../lib/baseline";
import { runHref } from "../lib/routes";
import { KIND_LABEL, runHeadline, runKind, runTitle } from "../lib/runs";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";

/** One comparable value per run; `null` means it does not apply to that run. */
type Cell = string | number | boolean | null;
interface Row { label: string; value: (run: RunRecord) => Cell; }

const show = (value: Cell): ReactNode =>
  value === null || value === undefined ? <span className="quiet">–</span> : typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);

const queueReport = (run: RunRecord): NodeReport | null =>
  run.report && "verdict" in run.report && "mean_wait_time" in run.report ? run.report : null;

const fixed = (value: number | null | undefined, digits = 3) =>
  value === null || value === undefined || !Number.isFinite(value) ? null : value.toFixed(digits);

const isQueue = (run: RunRecord) => runKind(run) === "queue";

const INPUTS: Row[] = [
  { label: "Kind", value: (run) => KIND_LABEL[runKind(run)] },
  { label: "Node in charge", value: (run) => run.coordinator },
  { label: "Base seed", value: (run) => run.params.base_seed },
  { label: "Runs", value: (run) => (runKind(run) === "pdes" || runKind(run) === "attack" ? null : run.params.replications) },
  { label: "Arrival rate (λ)", value: (run) => (isQueue(run) ? run.params.lambda : null) },
  { label: "Service rate (μ)", value: (run) => (isQueue(run) ? run.params.mu : null) },
  { label: "Simulated time", value: (run) => (isQueue(run) ? run.params.sim_time : null) },
  { label: "Warm-up time", value: (run) => (isQueue(run) ? run.params.warmup_time : null) },
  { label: "Allowed error (%)", value: (run) => (isQueue(run) ? run.params.tolerance_pct : null) },
  { label: "Partitions", value: (run) => run.params.parts ?? null },
  { label: "Also run on one node", value: (run) => (isQueue(run) ? run.params.serial_baseline : run.params.baseline ?? null) },
];

const RESULTS: Row[] = [
  { label: "Status", value: () => null },
  { label: "Headline", value: (run) => runHeadline(run.report) },
  { label: "Time in system (W), average", value: (run) => fixed(queueReport(run)?.mean_wait_time?.mean) },
  { label: "Time in system (W), 95% range", value: (run) => {
    const m = queueReport(run)?.mean_wait_time;
    return m ? `${m.ci95_low.toFixed(3)} – ${m.ci95_high.toFixed(3)}` : null;
  } },
  { label: "Time in system (W), theory", value: (run) => fixed(queueReport(run)?.mean_wait_time?.theoretical) },
  { label: "Number in system (L), average", value: (run) => fixed(queueReport(run)?.mean_queue_length?.mean) },
  { label: "Wall-clock time (s)", value: (run) => fixed(queueReport(run)?.timing.distributed_wall_clock_seconds, 2) },
  { label: "Speed-up vs one node", value: (run) => {
    const report = run.report;
    if (report && "kind" in report && (report.kind === "pdes" || report.kind === "attack")) return report.speedup ? `${report.speedup.toFixed(2)}×` : null;
    const t = queueReport(run)?.timing;
    return t?.serial_wall_clock_seconds && t.distributed_wall_clock_seconds ? `${(t.serial_wall_clock_seconds / t.distributed_wall_clock_seconds).toFixed(2)}×` : null;
  } },
];

const same = (run: RunRecord[], row: Row) => {
  const values = run.map((r) => JSON.stringify(row.value(r) ?? null));
  return values.every((v) => v === values[0]);
};

/** Runs side by side. Rows where every run agrees are greyed, so differences stand out. */
export function ComparePage({ scenario, ids }: { scenario: MockScenario; ids: string[] }) {
  const api = useMemo(() => createApiClient(scenario), [scenario]);
  const [runs, setRuns] = useState<RunRecord[] | null>(null);
  const [missing, setMissing] = useState(0);
  const baseline = getBaseline();
  const key = ids.join(",");

  useEffect(() => {
    let active = true;
    setRuns(null);
    Promise.all(key.split(",").filter(Boolean).map((id) => api.getRun(id).catch(() => null))).then((results) => {
      if (!active) return;
      const found = results.filter((r): r is RunRecord => r !== null);
      setMissing(results.length - found.length);
      setRuns(found);
    });
    return () => { active = false; };
  }, [api, key]);

  const table = (title: string, rows: Row[], list: RunRecord[]) => (
    <section className="compare-section" aria-label={title}>
      <h2>{title}</h2>
      <div className="compare-scroll">
        {/* Fixed widths keep the Inputs and Results columns lined up. */}
        <Table className="compare-table table-fixed" style={{ minWidth: `${16 + list.length * 15}rem` }}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="w-64"><span className="sr-only">Field</span></TableHead>
              {list.map((run) => (
                <TableHead scope="col" key={run.run_id}>
                  <a className="title-with-bullet" href={runHref(run.run_id)}><LineBullet kind={runKind(run)} />{runTitle(run)}</a>
                  {run.run_id === baseline && <span className="baseline-tag"><Star size={12} fill="currentColor" />Baseline</span>}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              if (row.label === "Status") {
                return <TableRow key={row.label}><TableHead scope="row">Status</TableHead>{list.map((run) => <TableCell key={run.run_id}><StateBadge state={run.state} /></TableCell>)}</TableRow>;
              }
              if (list.every((run) => row.value(run) === null)) return null;
              const agree = same(list, row);
              return (
                <TableRow key={row.label} className={agree ? "is-same" : "is-different"}>
                  <TableHead scope="row">{row.label}{!agree && <span className="sr-only"> (differs)</span>}</TableHead>
                  {list.map((run) => <TableCell key={run.run_id}>{show(row.value(run))}</TableCell>)}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </section>
  );

  return (
    <section className="page-content" aria-labelledby="compare-heading">
      <PageHeading
        id="compare-heading"
        back={{ href: "#/runs", label: "All runs" }}
        title="Compare runs"
        lede="Runs side by side. Rows where every run agrees are faded, so the differences stand out."
      />
      {missing > 0 && <Notice kind="warning">{missing} of the selected runs could not be loaded; they may have been removed.</Notice>}
      {ids.length < 2 ? (
        <EmptyState title="Pick at least two runs">
          <span>Tick two or more runs on the Runs page, then choose Compare.</span>
          <a href="#/runs">Go to Runs</a>
        </EmptyState>
      ) : runs === null ? (
        <LoadingState>Loading runs</LoadingState>
      ) : runs.length === 0 ? (
        <EmptyState title="None of these runs were found"><a href="#/runs">Go to Runs</a></EmptyState>
      ) : (
        <>
          {table("Inputs", INPUTS, runs)}
          {table("Results", RESULTS, runs)}
        </>
      )}
    </section>
  );
}
