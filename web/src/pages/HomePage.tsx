import { useEffect, useMemo, useState } from "react";
import { createApiClient } from "../api/client";
import type { ClusterNode, MockScenario, RunRecord } from "../api/types";
import { Notice, PageHeading, SectionTitle } from "../components/PagePrimitives";
import { PoolBoard } from "../components/PoolBoard";
import { KindGlyph, RunLedger } from "../components/RunLedger";
import { LineBullet, Readout } from "../components/Signals";
import { startPolling } from "../lib/poll";
import { poolUsage } from "../lib/resources";
import { NEW_RUN_HREF } from "../lib/routes";
import type { RunKind } from "../lib/runs";
import { Button } from "@/components/ui/button";

/** Fixed seed for every example, so a demo shows the same numbers each time. */
const EXAMPLE_SEED = 2026;

/** Ready-made starting points: one click to a form filled with exact values and a seed. */
export const SAMPLES: Array<{ href: string; kind: RunKind | "live"; title: string; text: string; where: string }> = [
  {
    href: `${NEW_RUN_HREF.queue}?from=example&lambda=0.8&mu=1&replications=100&seed=${EXAMPLE_SEED}`,
    kind: "queue",
    title: "A queue at 80% load",
    text: "100 seeded runs of one server queue, spread over the nodes and checked against the M/M/1 formula.",
    where: "All nodes",
  },
  {
    href: `${NEW_RUN_HREF.network}?sample=isp&seed=${EXAMPLE_SEED}`,
    kind: "network",
    title: "A regional ISP",
    text: "23 routers and hosts with traffic that changes over time and links that fail. Watch it live, or average many copies.",
    where: "One node or all nodes",
  },
  {
    href: `${NEW_RUN_HREF.network}?sample=isp&seed=${EXAMPLE_SEED}&focus=split`,
    kind: "pdes",
    title: "One network, split between nodes",
    text: "Each node simulates one region and they advance in lock-step. The result must equal a single node's, value for value.",
    where: "All nodes in step",
  },
  {
    href: `${NEW_RUN_HREF.liveQueue}?lambda=0.8&mu=1&seed=${EXAMPLE_SEED}`,
    kind: "live",
    title: "Watch packets queue",
    text: "One router simulated in real time on a node, every packet streamed to this page. The idea in a minute.",
    where: "One node",
  },
];

export function HomePage({ scenario }: { scenario: MockScenario }) {
  const api = useMemo(() => createApiClient(scenario), [scenario]);
  const [runs, setRuns] = useState<RunRecord[] | null>(null);
  const [stored, setStored] = useState<number | null>(null);
  const [nodes, setNodes] = useState<ClusterNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    // Runs and the cluster load apart: the cluster call waits on unreachable
    // nodes, and should not hold back the run list.
    const stop = startPolling(async () => {
      let failure: string | null = null;
      const fail = (cause: unknown) => { failure = cause instanceof Error ? cause.message : "Could not reach the gateway."; };
      await Promise.all([
        api.listRuns(8, 0).then((list) => {
          if (!active) return;
          setRuns(list.runs);
          setStored(list.total);
        }).catch(fail),
        api.getCluster().then((cluster) => {
          if (active) setNodes(cluster.nodes);
        }).catch(fail),
      ]);
      if (active) setError(failure);
    }, 4000);
    return () => { active = false; stop(); };
  }, [api]);

  const running = (runs ?? []).filter((run) => run.state === "running");
  const recent = (runs ?? []).filter((run) => run.state !== "running").slice(0, 5);
  const healthy = nodes?.filter((node) => node.healthy).length ?? 0;
  const usage = nodes ? poolUsage(nodes) : null;

  return (
    <section className="page-content home" aria-labelledby="home-heading">
      <div className="hero-panel">
        <div className="hero-panel-inner">
          <div className="home-hero-text">
            <h1 id="home-heading">Spread a simulation across every machine, then check the answer.</h1>
            <p className="lede">
              Every node in the pool runs the same program, and whichever one receives a run coordinates it.
              Runs are seeded, so they repeat exactly, and every report checks itself: against queueing theory,
              or against the same run on a single node.
            </p>
            <div className="home-actions">
              <Button asChild variant="signal" size="lg"><a href="#/new">Start a run</a></Button>
              <Button asChild variant="outline" size="lg"><a href="#/runs">Open past runs</a></Button>
            </div>
          </div>
          <div className="home-hero-board">
            {nodes ? <PoolBoard nodes={nodes} /> : <p className="hero-waiting">Looking for the nodes…</p>}
          </div>
        </div>
        <dl className="hero-readouts" aria-live="polite">
          <Readout label="Nodes healthy" value={nodes ? `${healthy}/${nodes.length}` : "-/-"} tone={nodes && healthy === nodes.length ? "clear" : nodes ? "caution" : undefined} />
          <Readout label="Simulation slots busy" value={usage && usage.reporting > 0 ? `${usage.slotsInUse}/${usage.slotsTotal}` : "-/-"} tone={usage && usage.slotsInUse > 0 ? "active" : undefined} />
          <Readout label="Running now" value={runs ? String(running.length) : "-"} tone={running.length > 0 ? "active" : undefined} />
          <Readout label="Runs on record" value={stored === null ? "-" : String(stored)} />
          <a className="hero-readouts-link" href="#/cluster">Node details</a>
        </dl>
      </div>

      {error && <Notice kind="error">{error}</Notice>}

      <SectionTitle title="Start from an example" note={`Each opens a filled-in form with seed ${EXAMPLE_SEED}, so the numbers repeat`} />
      <ul className="example-list">
        {SAMPLES.map((sample) => (
          <li key={sample.title}>
            <a className="example" href={sample.href}>
              <span className="example-text">
                <strong className="title-with-bullet"><LineBullet kind={sample.kind} />{sample.title}</strong>
                <span>{sample.text}</span>
              </span>
              <span className="example-where">{sample.where}</span>
            </a>
          </li>
        ))}
      </ul>

      {running.length > 0 && (
        <>
          <SectionTitle title="Running now" />
          <RunLedger runs={running} />
        </>
      )}

      <SectionTitle title="Recent runs" action={<a className="text-link" href="#/runs">All runs</a>} />
      {runs === null ? <p className="quiet-line">Loading runs…</p>
        : <RunLedger runs={recent} empty={<>No finished runs yet. Open an example above to make the first one.</>} />}
    </section>
  );
}

/** The New run chooser: what each kind of run shows, and where it runs. */
export function NewRunPage() {
  const kinds: Array<{ href: string; kind: RunKind | "live"; title: string; shows: string; where: string; stored: string }> = [
    { href: NEW_RUN_HREF.queue, kind: "queue", title: "Queue batch", shows: "Many seeded runs of a single-server (M/M/1) queue, averaged and compared with the formula. The clearest test that distributing work changes nothing.", where: "All nodes", stored: "Yes" },
    { href: NEW_RUN_HREF.network, kind: "network", title: "Network", shows: "Draw routers, hosts and links, give them traffic and failures. Watch one copy live, average many copies, or split one copy between nodes.", where: "One node, all nodes, or all nodes in step", stored: "Yes, except live viewing" },
    { href: NEW_RUN_HREF.attack, kind: "attack", title: "Attack campaign", shows: "A cyber-attack against a model organisation, from first foothold to recovery, replayable from its seed.", where: "This browser, one node, or all nodes in step", stored: "When it runs on nodes" },
    { href: NEW_RUN_HREF.liveQueue, kind: "live", title: "Live queue", shows: "One router queue simulated in real time, every packet streamed to the page as it arrives, waits and leaves.", where: "One node", stored: "No, it plays once" },
  ];
  return (
    <section className="page-content" aria-labelledby="new-heading">
      <PageHeading id="new-heading" title="What do you want to simulate?" lede="Each choice opens a form with working values already filled in." />
      <ul className="kind-list">
        {kinds.map((kind) => (
          <li key={kind.title}>
            <a className="kind-option" href={kind.href}>
              <KindGlyph kind={kind.kind} />
              <span className="kind-option-text">
                <strong className="title-with-bullet"><LineBullet kind={kind.kind} />{kind.title}</strong>
                <span>{kind.shows}</span>
              </span>
              <dl className="kind-option-facts">
                <div><dt>Runs on</dt><dd>{kind.where}</dd></div>
                <div><dt>Kept in Runs</dt><dd>{kind.stored}</dd></div>
              </dl>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
