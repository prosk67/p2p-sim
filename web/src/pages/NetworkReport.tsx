import type { ReactNode } from "react";
import type { ApiClient } from "../api/client";
import type { Band, Estimate, NetworkReport } from "../api/types";
import { AxisFrame, type AxisGeometry } from "../components/charts/AxisFrame";
import { CopyJsonButton } from "../components/CopyJsonButton";
import { NetworkPlayer } from "../components/NetworkPlayer";
import { ReportToolbar } from "../components/ReportHeader";
import { TopologyCanvas } from "../components/TopologyCanvas";
import { Notice, SectionTitle } from "../components/PagePrimitives";
import { ASPECT_WORD, SignalHead, aspectFor } from "../components/Signals";
import { WorkPerNode } from "../components/WorkPerNode";
import { linePath, niceScale, placeMarkerLabels, seriesSummary, timeTicks } from "../lib/chart";
import { formatDuration, plural } from "../lib/format";
import { flowSlot, type Scenario } from "../lib/network";
import { Button } from "@/components/ui/button";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";

const pm = (e: Estimate | null | undefined, scale = 1, digits = 2, unit = "") =>
  e ? `${(e.mean * scale).toFixed(digits)}${unit} ± ${(e.ci95_half_width * scale).toFixed(digits)}` : "--";

/** A big number with its ± and unit, for the key-figure row of network reports. */
export function Figure({ label, value, unit, spread }: { label: string; value: string; unit?: string; spread?: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}{unit && <small> {unit}</small>}{spread && <span className="figure-spread">± {spread}</span>}</dd>
    </div>
  );
}

/** Chart legend entries: a swatch or a line style, and a name. */
export function ChartLegend({ items }: { items: Array<{ label: string; color?: string; kind?: "swatch" | "event" }> }) {
  return (
    <ul className="chart-legend">
      {items.map((item) => (
        <li key={item.label}>
          {item.kind === "event" ? <i className="legend-event" /> : <i className="legend-swatch" style={{ background: item.color }} />}
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/** The flows table, shared by the replicated and the split network reports. */
export function FlowTable({ scenario, cell }: { scenario: Scenario; cell: (flowId: string, metric: "throughput" | "mean_delay" | "p95_delay" | "loss_rate") => string }) {
  return (
    <div className="table-frame table-scroll">
      <Table className="data-table">
        <TableHeader><TableRow><TableHead scope="col">Flow</TableHead><TableHead scope="col">From, to</TableHead><TableHead scope="col" className="num">Delivered, pkt/s</TableHead><TableHead scope="col" className="num">Mean delay, ms</TableHead><TableHead scope="col" className="num">95th pct delay, ms</TableHead><TableHead scope="col" className="num">Lost, %</TableHead></TableRow></TableHeader>
        <TableBody>{scenario.flows.map((f, i) => (
          <TableRow key={f.id}>
            <TableHead scope="row"><i className="flow-swatch" style={{ background: flowSlot(i) }} />{f.id}</TableHead>
            <TableCell>{f.src} to {f.dst}</TableCell>
            <TableCell className="num">{cell(f.id, "throughput")}</TableCell><TableCell className="num">{cell(f.id, "mean_delay")}</TableCell>
            <TableCell className="num">{cell(f.id, "p95_delay")}</TableCell><TableCell className="num">{cell(f.id, "loss_rate")}</TableCell>
          </TableRow>
        ))}</TableBody>
      </Table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Time-series chart: mean line with a 95% CI band per series, one y-axis.
// ---------------------------------------------------------------------------

const W = 640, H = 240, PAD = { left: 48, right: 14, top: 14, bottom: 28 };

interface SeriesDef { name: string; color: string; band: Band }

export function BandChart({ series, binWidth, duration, events, unit, scale = 1, label, legend }: {
  series: SeriesDef[]; binWidth: number; duration: number; events: Scenario["events"]; unit: string; scale?: number; label: string; legend?: ReactNode;
}) {
  const bins = Math.max(0, ...series.map((s) => s.band.mean.length));
  const values = series.flatMap((s) => s.band.high.filter((v): v is number => v !== null).map((v) => v * scale));
  const yScale = niceScale(Math.max(0, ...values) || 1);
  const xAt = (i: number) => (i + 0.5) * binWidth;
  const path = (vals: Array<number | null>, geometry: AxisGeometry) =>
    linePath(vals.map((v, i) => ({ x: xAt(i), y: v === null ? null : v * scale })), geometry.x, geometry.y);
  const area = (band: Band, geometry: AxisGeometry) => {
    const idx = band.mean.map((v, i) => (v !== null && band.low[i] !== null && band.high[i] !== null ? i : -1)).filter((i) => i >= 0);
    if (idx.length < 2) return "";
    return idx.map((i, index) => `${index === 0 ? "M" : "L"}${geometry.x(xAt(i))},${geometry.y(band.high[i]! * scale)}`).join("")
      + [...idx].reverse().map((i) => `L${geometry.x(xAt(i))},${geometry.y(Math.max(0, band.low[i]! * scale))}`).join("") + "Z";
  };
  const fmt = (v: number | null) => (v === null ? "--" : (v * scale).toFixed(scale === 1 ? 1 : 0));
  const summary = series.map((s) => seriesSummary(s.name, s.band.mean.filter((v): v is number => v !== null).map((v) => v * scale))).join(" ");
  return (
    <AxisFrame
      width={W}
      height={H}
      pad={PAD}
      xDomain={[0, duration]}
      xTicks={timeTicks(duration)}
      yMax={yScale.max}
      yStep={yScale.step}
      xFormat={(value) => String(Math.round(value))}
      className="live-chart"
      ariaLabel={`${label}. ${summary}`}
      legend={legend}
      indexCount={bins}
      indexAtX={(domainX) => {
        const index = Math.floor(domainX / binWidth);
        return index >= 0 && index < bins ? index : null;
      }}
    >
      {(geometry, hover) => (
        <>
          {(() => {
            const markers = events.map((e) => ({ x: geometry.x(e.t), text: `${e.target} ${e.action === "down" ? "down" : "up"}` }));
            const labels = placeMarkerLabels(markers, geometry.plotRight);
            return markers.map((m, i) => (
              <g key={i} className="chart-event">
                <line x1={m.x} x2={m.x} y1={geometry.plotTop} y2={geometry.plotBottom} />
                <text x={labels[i].x} y={geometry.plotTop + 12 + labels[i].row * 14} textAnchor={labels[i].anchor}>{m.text}</text>
              </g>
            ));
          })()}
          {series.map((s) => <path key={`${s.name}-band`} d={area(s.band, geometry)} style={{ fill: s.color }} className="chart-band-fill" />)}
          {series.map((s) => <path key={s.name} d={path(s.band.mean, geometry)} style={{ stroke: s.color }} className="chart-series" />)}
          {hover !== null && (
            <g className="chart-hover">
              <line x1={geometry.x(xAt(hover))} x2={geometry.x(xAt(hover))} y1={geometry.plotTop} y2={geometry.plotBottom} />
              {series.map((s) => s.band.mean[hover] !== null && <circle key={s.name} cx={geometry.x(xAt(hover))} cy={geometry.y(s.band.mean[hover]! * scale)} r={4} style={{ fill: s.color }} />)}
              <g transform={`translate(${Math.min(geometry.x(xAt(hover)) + 10, geometry.plotRight - 196)}, ${geometry.plotTop + 4})`}>
                <rect width={196} height={22 + series.length * 17} rx={4} />
                <text x={9} y={17}>t = {(hover * binWidth).toFixed(0)}–{((hover + 1) * binWidth).toFixed(0)} s</text>
                {series.map((s, i) => <text key={s.name} x={9} y={34 + i * 17}>{s.name}: {fmt(s.band.mean[hover])} {unit}</text>)}
              </g>
            </g>
          )}
        </>
      )}
    </AxisFrame>
  );
}

// ---------------------------------------------------------------------------

export function NetworkReportView({ report, api }: { report: NetworkReport; runId: string; api: ApiClient }) {
  const sc = report.scenario;
  const totals = report.totals;
  const flowIndex = Object.fromEntries(sc.flows.map((f, i) => [f.id, i]));
  const heat = Object.fromEntries(Object.entries(report.links).map(([id, m]) => [id, { value: m.utilization?.mean ?? 0, detail: `average load ${pm(m.utilization, 100, 1, "%")}` }]));
  const routerHeat = Object.fromEntries(Object.entries(report.routers).map(([id, m]) => [id, { value: m.utilization?.mean ?? 0, detail: `average load ${pm(m.utilization, 100, 1, "%")}` }]));
  const links = [...sc.links].sort((a, b) => (report.links[b.id]?.utilization?.mean ?? 0) - (report.links[a.id]?.utilization?.mean ?? 0));
  const done = report.tasks.complete;
  const hot = Object.values(report.links).filter((metric) => (metric.utilization?.mean ?? 0) >= 0.85).length;
  const tone = report.verdict === "FAIL" ? "danger" : report.verdict === "COMPLETE" ? "clear" : "active";
  const scaled = (e: Estimate | null | undefined, scale: number, digits: number) => e ? (e.mean * scale).toFixed(digits) : "--";
  const spread = (e: Estimate | null | undefined, scale: number, digits: number) => e ? (e.ci95_half_width * scale).toFixed(digits) : undefined;

  return (
    <div className="report">
      <ReportToolbar actions={<>
        <Button asChild variant="outline"><a href="#/new/network">Open the network editor</a></Button>
        <CopyJsonButton value={report} label="Copy report as JSON" />
      </>}>
        {done.toLocaleString()} independent copies of the network, each with its own seed, combined into means with 95% confidence intervals.
      </ReportToolbar>
      {report.stale && <Notice kind="warning">This is a stored snapshot: the coordinator is unavailable.</Notice>}
      {done > 0 && done < 10 && <Notice kind="warning">Only {done} copies finished, so the ± ranges are wide. 30 or more give tighter estimates.</Notice>}

      <section className={`verdict verdict--${tone}`} aria-labelledby="net-verdict">
        <SignalHead aspect={aspectFor(tone)} flashing={report.verdict === "PENDING"} label={`Signal: ${ASPECT_WORD[aspectFor(tone)]}`} />
        <div>
          <h2 id="net-verdict" className="verdict-word">{report.verdict === "COMPLETE" ? "All copies combined" : report.verdict === "FAIL" ? "The batch failed" : "Still running"}</h2>
          <p>{report.verdict_detail}.</p>
        </div>
      </section>

      <dl className="figures">
        <Figure label="Delivered" value={scaled(totals.throughput, 1, 1)} unit="pkt/s" spread={spread(totals.throughput, 1, 1)} />
        <Figure label="Mean delay" value={scaled(totals.mean_delay, 1000, 0)} unit="ms" spread={spread(totals.mean_delay, 1000, 0)} />
        <Figure label="Packets lost" value={scaled(totals.loss_rate, 100, 2)} unit="%" spread={spread(totals.loss_rate, 100, 2)} />
        <Figure label="Copies" value={`${done}`} unit={`of ${report.replications_requested}`} />
        <Figure label="Wall-clock time" value={formatDuration(report.timing.distributed_wall_clock_seconds)} />
        <Figure label="Work done in parallel" value={report.timing.parallelism ? `${report.timing.parallelism.toFixed(2)}×` : "--"} unit={`on ${report.timing.distributed_peers} nodes`} />
      </dl>

      <SectionTitle title="Average load across the copies" note={`${sc.links.length} links, ${Object.keys(report.routers).length} routers, ${hot} links at 85% or more`} />
      <div className="board-frame">
        <div className="board net-board"><TopologyCanvas scenario={sc} mode="heat" heat={heat} routerHeat={routerHeat} flowIndex={flowIndex} /></div>
        <div className="heat-legend" aria-hidden="true"><span>Idle</span><i /><span>Saturated</span><span className="congested-chip">85% or more</span></div>
      </div>

      <div className="chart-pair">
        <section className="chart-panel" aria-label="Traffic over time">
          <h3>Traffic over time</h3>
          <p className="chart-note">Packets per second. The line is the mean over all copies, the band its 95% range.</p>
          <BandChart label="Delivered and dropped packets per second over simulated time" unit="pkt/s" binWidth={report.series.bin_width} duration={sc.duration} events={sc.events}
            legend={<ChartLegend items={[{ label: "Delivered", color: "var(--series-good)" }, { label: "Dropped", color: "var(--series-bad)" }, { label: "Failure or recovery", kind: "event" }]} />}
            series={[{ name: "Delivered", color: "var(--series-good)", band: report.series.delivered_rate }, { name: "Dropped", color: "var(--series-bad)", band: report.series.dropped_rate }]} />
        </section>
        <section className="chart-panel" aria-label="Delay over time">
          <h3>Delay over time</h3>
          <p className="chart-note">Milliseconds, for the packets delivered in each interval.</p>
          <BandChart label="Mean packet delay over simulated time" unit="ms" scale={1000} binWidth={report.series.bin_width} duration={sc.duration} events={sc.events}
            series={[{ name: "Mean delay", color: "var(--series-main)", band: report.series.mean_delay }]} />
        </section>
      </div>

      <SectionTitle title="Flows" note={`${sc.flows.length}, each value ± its 95% range`} />
      <FlowTable scenario={sc} cell={(id, metric) => {
        const m = report.flows[id] ?? {};
        return metric === "throughput" ? pm(m.throughput, 1, 2) : metric === "loss_rate" ? pm(m.loss_rate, 100, 2) : pm(m[metric], 1000, 1);
      }} />

      <div className="report-columns">
        <section aria-label="Links">
          <SectionTitle title="Links" note="Busiest first" />
          <div className="table-frame table-scroll">
            <Table className="data-table">
              <TableHeader><TableRow><TableHead scope="col">Link</TableHead><TableHead scope="col" className="num">Load, %</TableHead><TableHead scope="col" className="num">Drops</TableHead><TableHead scope="col" className="num">Avg queue</TableHead></TableRow></TableHeader>
              <TableBody>{links.map((l) => { const m = report.links[l.id] ?? {}; return <TableRow key={l.id}><TableHead scope="row">{l.id}<small> {l.a} to {l.b}</small></TableHead><TableCell className="num">{pm(m.utilization, 100, 1)}</TableCell><TableCell className="num">{m.drops ? m.drops.mean.toFixed(1) : "--"}</TableCell><TableCell className="num">{m.mean_queue ? m.mean_queue.mean.toFixed(2) : "--"}</TableCell></TableRow>; })}</TableBody>
            </Table>
          </div>
        </section>
        <section aria-label="Routers and nodes">
          <SectionTitle title="Routers" />
          <div className="table-frame table-scroll">
            <Table className="data-table">
              <TableHeader><TableRow><TableHead scope="col">Router</TableHead><TableHead scope="col" className="num">Load, %</TableHead><TableHead scope="col" className="num">Drops</TableHead><TableHead scope="col" className="num">Avg queue</TableHead></TableRow></TableHeader>
              <TableBody>{Object.entries(report.routers).map(([id, m]) => <TableRow key={id}><TableHead scope="row">{id}</TableHead><TableCell className="num">{pm(m.utilization, 100, 1)}</TableCell><TableCell className="num">{m.drops ? m.drops.mean.toFixed(1) : "--"}</TableCell><TableCell className="num">{m.mean_queue ? m.mean_queue.mean.toFixed(2) : "--"}</TableCell></TableRow>)}</TableBody>
            </Table>
          </div>
          <SectionTitle title="Work per node" note="Copies each node simulated" />
          <WorkPerNode counts={report.tasks_per_peer}
            note={`${plural(report.tasks.failed_attempts, "failed attempt was", "failed attempts were")} retried on another node; ${plural(report.tasks.failed, "copy", "copies")} failed for good. Seeds ${report.base_seed} to ${report.base_seed + report.replications_requested - 1}.`} />
        </section>
      </div>

      <SectionTitle title="Watch the traffic" note="Replay any copy: the same seed gives the same packets" />
      <NetworkPlayer api={api} scenario={sc} copies={Array.from({ length: Math.min(report.replications_requested, 100) }, (_, i) => ({ label: `Copy ${i + 1}, seed ${report.base_seed + i}`, seed: report.base_seed + i }))} />
    </div>
  );
}
