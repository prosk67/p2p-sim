import { RunError } from "../components/RunError";
import type { ApiClient } from "../api/client";
import type { PDESReport } from "../api/types";
import { CopyJsonButton } from "../components/CopyJsonButton";
import { NetworkPlayer } from "../components/NetworkPlayer";
import { EmptyState, Notice, SectionTitle, Disclosure } from "../components/PagePrimitives";
import { PartitionMap } from "../components/PartitionMap";
import { PartitionTimingList } from "../components/PartitionTiming";
import { ReportToolbar } from "../components/ReportHeader";
import { ASPECT_WORD, SignalHead, aspectFor } from "../components/Signals";
import { formatDuration, formatSpeedup } from "../lib/format";
import { playbackBlocker } from "../lib/network";
import { metricsLoad, partitionBreakdown, singleBand } from "../lib/pdes";
import { BandChart, ChartLegend, Figure, FlowTable } from "./NetworkReport";
import { Button } from "@/components/ui/button";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";

/** A single merged value, scaled and rounded, or a dash when the run produced none. */
const val = (value: number | null | undefined, scale = 1, digits = 2) =>
  value === null || value === undefined ? "--" : (value * scale).toFixed(digits);

export function PDESReportView({ report, api }: { report: PDESReport; runId: string; api: ApiClient }) {
  const breakdown = partitionBreakdown(report.partitions);
  const metrics = report.metrics;
  const sc = report.scenario;
  const crossed = Object.values(report.cut_traffic ?? {}).reduce((sum, count) => sum + count, 0);
  const links = metrics ? [...sc.links].sort((a, b) => (metrics.links[b.id]?.utilization ?? 0) - (metrics.links[a.id]?.utilization ?? 0)) : [];
  const nodes = report.participants?.length ?? report.plan.parts;
  const identical = report.results_identical;
  const split = report.plan.parts > 1;
  const tone = report.state === "failed" || identical === false ? "danger" : identical === true ? "clear" : report.state === "complete" ? (split ? "off" : "clear") : "active";
  const word = report.state === "failed" ? (split ? "The split run failed" : "The run failed")
    : identical === true ? "Identical to one node"
      : identical === false ? "Differs from one node"
        : report.state === "complete" ? (split ? "Finished, not checked" : "Finished") : "Still running";

  return (
    <div className="report">
      <ReportToolbar actions={<>
        <Button asChild variant="outline"><a href="#/new/network">Open the network editor</a></Button>
        <CopyJsonButton value={report} label="Copy report as JSON" />
      </>}>
        {split
          ? <>One copy of the network, split into {report.plan.parts} regions on {nodes} nodes that advanced in lock-step and merged their results.</>
          : <>One copy of the network, simulated whole on {report.participants?.[0] ?? report.coordinator}.</>}
      </ReportToolbar>
      {report.stale && <Notice kind="warning">This is a stored snapshot: the coordinator is unavailable.</Notice>}

      <section className={`verdict verdict--${tone}`} aria-labelledby="pdes-verdict">
        <SignalHead aspect={aspectFor(tone)} label={`Signal: ${ASPECT_WORD[aspectFor(tone)]}`} />
        <div>
          <h2 id="pdes-verdict" className="verdict-word">{word}</h2>
          {report.state === "failed"
            ? <RunError title={`It stopped${report.failed_node ? ` on ${report.failed_node}` : ""}.`} raw={report.error} fallback="The coordinator reported a partition failure." />
            : identical === true ? <p>The merged results equal the whole network run on one node, value for value. Splitting changed nothing but the time it took.</p>
              : identical === false ? <p>The merged results do not equal the one-node run. The first value that differs is at <code>{report.first_difference ?? "an unknown path"}</code>.</p>
                : split ? <p>The one-node check was not run, so there is nothing to compare against.</p>
                  : <p>One node simulated every packet. Average many copies to see how much the figures vary, or split the network to check that dividing it changes nothing.</p>}
        </div>
      </section>

      <dl className="figures">
        <Figure label={split ? `Split over ${nodes} nodes` : "Took"} value={formatDuration(report.partitioned_wall_seconds)} />
        {split && <><Figure label="On one node" value={report.baseline_wall_seconds === undefined ? "Not run" : formatDuration(report.baseline_wall_seconds)} />
        <Figure label="Speedup" value={report.speedup === undefined ? "--" : formatSpeedup(report.speedup)} />
        <Figure label="Lock-step windows" value={report.plan.windows.toLocaleString()} unit={`of ${(report.plan.lookahead * 1000).toPrecision(3)} ms`} /></>}
      </dl>
      {report.speedup !== undefined && report.speedup < 1 && <Notice kind="info">
        Splitting was slower here. The nodes met at {report.plan.windows.toLocaleString()} barriers and each window held little work, so waiting outweighed computing.
        Splits pay off on large networks whose regions are joined by slow links; try the Three-site WAN sample.
      </Notice>}

      <SectionTitle title="Who simulated what" note={crossed ? `${crossed.toLocaleString()} packets were handed between nodes` : "Average load over the run"} />
      <PartitionMap scenario={sc} plan={report.plan} participants={report.participants}
        load={metrics ? metricsLoad(metrics) : undefined} cutTraffic={report.cut_traffic} />

      <SectionTitle title="Where each node's time went" note={`Computing ${breakdown.totalCompute.toFixed(2)} s in all, waiting for other nodes ${breakdown.totalWait.toFixed(2)} s`} />
      <PartitionTimingList breakdown={breakdown} messagesDetail />

      {metrics ? <>
        <SectionTitle title="Results of the run" note={`${metrics.duration.toLocaleString()} simulated seconds`} />
        <dl className="figures">
          <Figure label="Delivered" value={val(metrics.totals.throughput, 1, 1)} unit="pkt/s" />
          <Figure label="Mean delay" value={val(metrics.totals.mean_delay, 1000, 0)} unit="ms" />
          <Figure label="Packets lost" value={val(metrics.totals.loss_rate, 100, 2)} unit="%" />
          <Figure label="Packets sent" value={(metrics.totals.sent ?? 0).toLocaleString()} />
          <Figure label="Dropped" value={(metrics.totals.dropped ?? 0).toLocaleString()} />
        </dl>

        <div className="chart-pair">
          <section className="chart-panel" aria-label="Traffic over time">
            <h3>Traffic over time</h3>
            <p className="chart-note">Packets per second.</p>
            <BandChart label="Delivered and dropped packets per second over simulated time" unit="pkt/s" binWidth={metrics.series.bin_width} duration={sc.duration} events={sc.events}
              legend={<ChartLegend items={[{ label: "Delivered", color: "var(--series-good)" }, { label: "Dropped", color: "var(--series-bad)" }, { label: "Failure or recovery", kind: "event" }]} />}
              series={[{ name: "Delivered", color: "var(--series-good)", band: singleBand(metrics.series.delivered_rate) }, { name: "Dropped", color: "var(--series-bad)", band: singleBand(metrics.series.dropped_rate) }]} />
          </section>
          <section className="chart-panel" aria-label="Delay over time">
            <h3>Delay over time</h3>
            <p className="chart-note">Milliseconds, for the packets delivered in each interval.</p>
            <BandChart label="Mean packet delay over simulated time" unit="ms" scale={1000} binWidth={metrics.series.bin_width} duration={sc.duration} events={sc.events}
              series={[{ name: "Mean delay", color: "var(--series-main)", band: singleBand(metrics.series.mean_delay) }]} />
          </section>
        </div>

        <SectionTitle title="Flows" note={`${sc.flows.length}`} />
        <FlowTable scenario={sc} cell={(id, metric) => {
          const m = metrics.flows[id] ?? {};
          return metric === "throughput" ? val(m.throughput) : metric === "loss_rate" ? val(m.loss_rate, 100, 2) : val(m[metric], 1000, 1);
        }} />

        <Disclosure title="Every link and router" note={<>{sc.links.length} links, {Object.keys(metrics.routers).length} routers</>}>
          <div className="report-columns">
            <div className="table-frame table-scroll">
              <Table className="data-table">
                <TableHeader><TableRow><TableHead scope="col">Link</TableHead><TableHead scope="col" className="num">Load, %</TableHead><TableHead scope="col" className="num">Drops</TableHead><TableHead scope="col" className="num">Avg queue</TableHead><TableHead scope="col" className="num">Handed over</TableHead></TableRow></TableHeader>
                <TableBody>{links.map((l) => {
                  const m = metrics.links[l.id] ?? {};
                  return <TableRow key={l.id}><TableHead scope="row">{l.id}<small> {l.a} to {l.b}</small></TableHead><TableCell className="num">{val(m.utilization, 100, 1)}</TableCell><TableCell className="num">{m.drops ?? "--"}</TableCell><TableCell className="num">{val(m.mean_queue)}</TableCell>
                    <TableCell className="num">{report.cut_traffic?.[l.id] ? report.cut_traffic[l.id].toLocaleString() : ""}</TableCell></TableRow>;
                })}</TableBody>
              </Table>
            </div>
            <div className="table-frame table-scroll">
              <Table className="data-table">
                <TableHeader><TableRow><TableHead scope="col">Router</TableHead><TableHead scope="col">Simulated on</TableHead><TableHead scope="col" className="num">Load, %</TableHead><TableHead scope="col" className="num">Drops</TableHead><TableHead scope="col" className="num">Avg queue</TableHead></TableRow></TableHeader>
                <TableBody>{Object.entries(metrics.routers).map(([id, m]) => {
                  const part = report.plan.assignment[id];
                  return <TableRow key={id}><TableHead scope="row">{id}</TableHead><TableCell>{report.participants?.[part] ?? (part === undefined ? "--" : `part ${part + 1}`)}</TableCell>
                    <TableCell className="num">{val(m.utilization, 100, 1)}</TableCell><TableCell className="num">{m.drops ?? "--"}</TableCell><TableCell className="num">{val(m.mean_queue)}</TableCell></TableRow>;
                })}</TableBody>
              </Table>
            </div>
          </div>
        </Disclosure>
      </> : <EmptyState title="No merged results"><span>The run stopped before the partitions could merge their results. Run it again on the nodes that are left from the Live tab.</span></EmptyState>}

      <Disclosure title="Watch the traffic" note={playbackBlocker(sc) ? "Too large for one node to play back" : <>Replays seed {report.base_seed} on one node, packet for packet</>}>
        <NetworkPlayer api={api} scenario={sc} copies={[{ label: `Seed ${report.base_seed}`, seed: report.base_seed }]} />
      </Disclosure>
    </div>
  );
}
