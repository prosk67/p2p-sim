import { useEffect, useMemo, useState } from "react";
import { RunError } from "../components/RunError";
import { ApiError, createApiClient, type ApiClient } from "../api/client";
import type { AttackReport, AttackStatus, Estimate, GatewayConfig, MockScenario, NetworkReport, PDESReport, PDESStatus, RunRecord, RunState, RunStatus } from "../api/types";
import { isAttackScenario, isNetworkScenario } from "../api/types";
import { NetworkPlayer } from "../components/NetworkPlayer";
import { PartitionMap } from "../components/PartitionMap";
import { PartitionTimingList } from "../components/PartitionTiming";
import { LockstepTracks, ProgressBar, ReplicationTrack, TaskGrid } from "../components/RunBits";
import { EmptyState, LoadingState, Notice, SectionTitle } from "../components/PagePrimitives";
import { PoolBoard } from "../components/PoolBoard";
import { usePool } from "../components/usePool";
import { formatDuration } from "../lib/format";
import { runHref } from "../lib/routes";
import { batchStatus, LIVE_REPORT_MS, reportStillRunning } from "../lib/status";
import { Figure } from "./NetworkReport";
import { partitionBreakdown } from "../lib/pdes";
import { Button } from "@/components/ui/button";

const POLL_MS = 500;

/** The copies of a run that the player can replay: seed = base_seed + index. */
export function copyList(baseSeed: number, replications: number) {
  return Array.from({ length: Math.min(replications, 100) }, (_, i) => ({ label: `Copy ${i + 1}, seed ${baseSeed + i}`, seed: baseSeed + i }));
}
const MAX_BACKOFF_MS = 8000;

export function LivePage({ runId, scenario, mockEnabled }: { runId: string; scenario: MockScenario; mockEnabled: boolean }) {
  const api = useMemo(() => createApiClient(scenario), [scenario]);
  const [record, setRecord] = useState<RunRecord | null>(null);
  const [status, setStatus] = useState<RunStatus | null>(null);
  const [state, setState] = useState<RunState>("running");
  const [config, setConfig] = useState<GatewayConfig | null>(null);
  const [loadError, setLoadError] = useState<{ message: string; notFound: boolean } | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let failures = 0;
    setRecord(null);
    setStatus(null);
    setLoadError(null);
    setPollError(null);

    const failLoad = (cause: unknown) => {
      if (!active) return;
      setLoadError({
        message: cause instanceof Error ? cause.message : "Unable to load this run.",
        notFound: cause instanceof ApiError && cause.status === 404,
      });
    };

    // The gateway record carries the authoritative run state (e.g. coordinator_lost).
    const refreshRecord = async () => {
      const next = await api.getRun(runId);
      if (active) {
        setRecord(next);
        setState(next.state);
      }
      return next;
    };

    const tick = async () => {
      try {
        const next = await api.getStatus(runId);
        if (!active) return;
        failures = 0;
        setPollError(null);
        setStatus(next);
        if (next.state === "complete" || next.state === "failed") {
          setState(next.state);
          return;
        }
        if (next.stale) {
          const current = await refreshRecord();
          if (current.state !== "running") return;
        }
        timer = window.setTimeout(tick, POLL_MS);
      } catch (cause) {
        if (!active) return;
        failures += 1;
        setPollError(cause instanceof Error ? cause.message : "Status request failed.");
        try {
          const current = await refreshRecord();
          if (current.state !== "running") return;
        } catch (recordCause) {
          if (recordCause instanceof ApiError && recordCause.status === 404) {
            failLoad(recordCause);
            return;
          }
        }
        if (active) timer = window.setTimeout(tick, Math.min(POLL_MS * 2 ** failures, MAX_BACKOFF_MS));
      }
    };

    Promise.all([api.getRun(runId), api.getConfig().catch(() => null)])
      .then(([initial, nextConfig]) => {
        if (!active) return;
        setRecord(initial);
        setState(initial.state);
        setStatus(initial.status);
        setConfig(nextConfig);
        if (initial.state === "running") void tick();
      })
      .catch(failLoad);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [api, runId]);

  if (loadError) {
    return (
      <EmptyState title={loadError.notFound ? "This run is not on record" : "The run could not be loaded"}>
        <span>{loadError.notFound ? "The gateway has no run with this address. It may have been started on another gateway." : loadError.message}</span>
        <a href="#/new">Start a new run</a>
      </EmptyState>
    );
  }
  if (!record) {
    return <LoadingState>Loading the run</LoadingState>;
  }
  if (record.params.kind === "pdes" || record.params.kind === "attack") {
    return <SpecializedLiveView kind={record.params.kind} api={api} runId={runId} record={record} status={status} state={state} />;
  }
  return <BatchLiveView api={api} runId={runId} record={record} status={status} state={state} config={config} pollError={pollError} mockEnabled={mockEnabled} />;
}

/**
 * The network batch's results so far: the headline estimates over every copy
 * finished, fetched again every few seconds while the batch runs.
 */
function LiveNetworkResults({ api, runId, running }: { api: ApiClient; runId: string; running: boolean }) {
  const [report, setReport] = useState<NetworkReport | null>(null);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      api.getReport(runId).then((next) => {
        if (!active) return;
        if ("kind" in next && next.kind === "network") setReport(next);
        if (running && reportStillRunning(next)) timer = setTimeout(load, LIVE_REPORT_MS);
      }).catch(() => {
        if (active && running) timer = setTimeout(load, LIVE_REPORT_MS);
      });
    };
    load();
    return () => { active = false; clearTimeout(timer); };
  }, [api, runId, running]);

  const done = report?.tasks.complete ?? 0;
  const totals = report?.totals ?? {};
  const value = (e: Estimate | null | undefined, scale: number, digits: number) => e ? (e.mean * scale).toFixed(digits) : "--";
  const spread = (e: Estimate | null | undefined, scale: number, digits: number) => e && done > 1 ? (e.ci95_half_width * scale).toFixed(digits) : undefined;
  return (
    <section aria-label="Results so far">
      <SectionTitle title="Results so far" note={done === 0 ? "Waiting for the first copy to finish" : `Averaged over ${done} of ${report?.replications_requested ?? "?"} copies${running ? ", updating as more finish" : ""}`} />
      <dl className="figures">
        <Figure label="Delivered" value={value(totals.throughput, 1, 1)} unit="pkt/s" spread={spread(totals.throughput, 1, 1)} />
        <Figure label="Mean delay" value={value(totals.mean_delay, 1000, 0)} unit="ms" spread={spread(totals.mean_delay, 1000, 0)} />
        <Figure label="Packets lost" value={value(totals.loss_rate, 100, 2)} unit="%" spread={spread(totals.loss_rate, 100, 2)} />
        <Figure label="Copies" value={`${done}`} unit={`of ${report?.replications_requested ?? "?"}`} />
      </dl>
      {done > 0 && <p className="live-phase"><a href={runHref(runId, "results")}>Open every flow, link and chart so far</a></p>}
    </section>
  );
}

/** Where to go after a lost or failed queue or network batch: the same seed on another node. */
const resubmitHref = (runId: string) => `#/new/queue?resubmit=${encodeURIComponent(runId)}`;

function BatchLiveView({ api, runId, record, status, state, config, pollError, mockEnabled }: {
  api: ApiClient;
  runId: string;
  record: RunRecord;
  status: RunStatus | null;
  state: RunState;
  config: GatewayConfig | null;
  pollError: string | null;
  mockEnabled: boolean;
}) {
  const pool = usePool(api, state === "running");
  const legacyStatus = batchStatus(status);
  const total = legacyStatus?.replications ?? record.params.replications;
  const counts = legacyStatus ?? { pending: total, assigned: 0, complete: 0, failed: 0, failed_attempts: 0 };
  const peers = config?.peers.map((peer) => peer.id) ?? [];
  const isNetwork = record.params.kind === "network";
  const phaseLabel = legacyStatus?.phase === "serial_baseline"
    ? `Now repeating the same seeds on ${record.coordinator} alone, to check the results match and to time it`
    : legacyStatus?.phase === "complete" || state === "complete"
      ? "All replications are in"
      : `Each node takes the next replication as soon as it is free. Seeds run from ${record.params.base_seed} to ${record.params.base_seed + total - 1}.`;

  return (
    <div className="live-view">
      {state === "coordinator_lost" && (
        <div className="signal-banner signal-banner--danger" role="alert">
          <strong>{record.coordinator} stopped answering, so this batch cannot finish.</strong>
          <p>A batch's state lives only on the node that coordinates it. The seeds fix every result, so running it again with the same seed on another node gives exactly the same numbers.</p>
          <Button asChild><a href={resubmitHref(runId)}>Run again on another node</a></Button>
        </div>
      )}
      {state === "complete" && (
        <div className="signal-banner signal-banner--clear" role="status">
          <strong>{isNetwork ? "Every copy is in." : "Every replication is in."}</strong>
          <Button asChild><a href={runHref(runId, "results")}>Read the results</a></Button>
        </div>
      )}
      {(state === "failed" || state === "unknown") && (
        <Notice kind="error"><span>The gateway lost track of this batch before it finished, so its result is unknown. <a href={resubmitHref(runId)}>Run it again with the same seed</a>, or <a href="#/cluster">check the nodes</a>.</span></Notice>
      )}
      {pollError && state === "running" && <Notice kind="warning">No status from {record.coordinator}: {pollError} Trying again.</Notice>}
      {legacyStatus?.stale && state !== "coordinator_lost" && <Notice kind="warning">This is the last stored snapshot; the coordinator did not answer.</Notice>}

      <div className="live-split">
        <section className="live-main" aria-label="Progress">
          <SectionTitle title={isNetwork ? "Copies of the network" : "Replications"} note={`${formatDuration(legacyStatus?.elapsed_seconds)} elapsed`} />
          <p className="live-phase">{phaseLabel}</p>
          <ReplicationTrack counts={counts} total={total} />
          {legacyStatus?.serial_baseline && (
            <ProgressBar counts={legacyStatus.serial_baseline} total={total} label={`Check run on ${record.coordinator} alone`} />
          )}
        </section>
        <aside className="live-aside" aria-label="The pool">
          {pool && <PoolBoard nodes={pool} coordinator={record.coordinator} size="compact"
            caption={`${record.coordinator} coordinates; every healthy node, itself included, runs replications.`} />}
        </aside>
      </div>

      {isNetwork && (state === "running" || state === "complete") && <LiveNetworkResults api={api} runId={runId} running={state === "running"} />}

      {isNetworkScenario(record.params.scenario) ? (
        <>
          <SectionTitle title="Watch the traffic" note="While the copies compute, play any one of them here" />
          <NetworkPlayer api={api} scenario={record.params.scenario} copies={copyList(record.params.base_seed, record.params.replications)} />
        </>
      ) : config?.features?.task_grid ? (
        <>
          <SectionTitle title="Each replication" note={`${total.toLocaleString()} tasks`} />
          <TaskGrid tasks={legacyStatus?.tasks} enabled peers={peers} mock={mockEnabled} />
        </>
      ) : null}
    </div>
  );
}

/**
 * Shared live view for partitioned runs. Network PDES runs and attack
 * campaigns report the same window and partition shape, so they differ only
 * in their wording, their rerun call and the network-only map.
 */
function SpecializedLiveView({ kind, api, runId, record, status, state }: {
  kind: "pdes" | "attack";
  api: ApiClient;
  runId: string;
  record: RunRecord;
  status: RunStatus | null;
  state: RunState;
}) {
  const [report, setReport] = useState<PDESReport | AttackReport | null>(null);
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);
  const partitionedStatus: PDESStatus | AttackStatus | null =
    status && "kind" in status && status.kind === kind ? status as PDESStatus | AttackStatus : null;
  const timing = partitionBreakdown(partitionedStatus?.partitions ?? report?.partitions ?? {});
  const pdesStatus = partitionedStatus?.kind === "pdes" ? partitionedStatus : null;
  const pdesReport = report?.kind === "pdes" ? report : null;
  const pdesTotals = pdesStatus?.totals ?? pdesReport?.totals;
  const crossed = Object.values(pdesStatus?.cut_traffic ?? pdesReport?.cut_traffic ?? {}).reduce((sum, count) => sum + count, 0);
  const networkScenario = isNetworkScenario(record.params.scenario) ? record.params.scenario : undefined;
  const attackScenario = isAttackScenario(record.params.scenario) ? record.params.scenario : undefined;
  const duration = kind === "pdes" ? networkScenario?.duration ?? 0 : attackScenario?.duration ?? 0;
  const canRerun = kind === "pdes" ? Boolean(networkScenario) : Boolean(attackScenario);
  const participants = pdesStatus?.participants ?? pdesReport?.participants;
  const windowsTotal = partitionedStatus?.windows_total || report?.plan.windows || 0;
  const windowsDone = state === "complete" ? windowsTotal : partitionedStatus?.windows_done ?? 0;

  useEffect(() => {
    let active = true;
    api.getReport(runId).then((next) => {
      if (!active || !("kind" in next) || next.kind !== kind) return;
      if (next.kind === "pdes" || next.kind === "attack") setReport(next);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [api, runId, kind]);

  const rerun = async () => {
    setRerunning(true);
    setRerunError(null);
    try {
      const cluster = await api.getCluster();
      const excludedNode = partitionedStatus?.failed_node ?? (state === "coordinator_lost" ? record.coordinator : undefined);
      const survivors = cluster.nodes.filter((node) => node.healthy && node.id !== excludedNode);
      if (kind === "pdes") {
        if (!networkScenario) return;
        const routerCount = networkScenario.nodes.filter((node) => node.kind === "router").length;
        const parts = Math.min(survivors.length, routerCount);
        if (parts < 1 || survivors.length < 1) throw new Error("No surviving nodes are available to run this network again.");
        const created = await api.createPDESRun(
          survivors[0].id, networkScenario, parts, record.params.base_seed, record.params.baseline ?? true,
        );
        window.location.hash = runHref(created.run_id, "live");
      } else {
        if (!attackScenario) return;
        const parts = Math.min(survivors.length, attackScenario.nodes.length);
        if (parts < 1 || survivors.length < 1) throw new Error("No surviving nodes are available to run this campaign again.");
        const created = await api.createAttackRun(
          survivors[0].id, attackScenario, parts, record.params.base_seed, record.params.baseline ?? true,
        );
        window.location.hash = runHref(created.run_id, "live");
      }
    } catch (cause) {
      setRerunError(cause instanceof Error ? cause.message : "Could not start the run again on the surviving nodes.");
    } finally {
      setRerunning(false);
    }
  };

  const rerunButton = canRerun && (
    <Button type="button" disabled={rerunning} onClick={() => void rerun()}>
      {rerunning ? "Starting…" : "Run again on the surviving nodes"}
    </Button>
  );

  return (
    <div className="live-view">
      {state === "failed" && (
        <div className="signal-banner signal-banner--danger" role="alert">
          <RunError title={`${kind === "attack" ? "The campaign" : record.params.parts === 1 ? "The run" : "The split run"} failed${partitionedStatus?.failed_node ? ` on ${partitionedStatus.failed_node}` : ""}.`} raw={partitionedStatus?.error ?? report?.error} fallback="The coordinator reported a worker failure." />
          <p>Partitions keep no checkpoints, so the run stops as a whole. The same scenario and seed give the same result on fewer nodes.</p>
          <div className="banner-actions">{rerunButton}<Button asChild variant="outline"><a href={runHref(runId, "results")}>Read the failure report</a></Button></div>
        </div>
      )}
      {state === "coordinator_lost" && (
        <div className="signal-banner signal-banner--danger" role="alert">
          <strong>{record.coordinator} stopped answering.</strong>
          <p>{kind === "pdes" ? "The partitions' state lived only in memory." : "The campaign's state lived only in memory."} Start the same {kind === "pdes" ? "scenario" : "campaign"} with the same seed on the nodes that are left.</p>
          {rerunButton && <div className="banner-actions">{rerunButton}</div>}
        </div>
      )}
      {rerunError && <Notice kind="error">{rerunError}</Notice>}
      {state === "complete" && (
        <div className="signal-banner signal-banner--clear" role="status">
          <strong>{record.params.parts === 1 ? "The node has finished the run." : kind === "pdes" ? "Every partition has finished and the results are merged." : "Every partition has finished and the campaign samples are merged."}</strong>
          <Button asChild><a href={runHref(runId, "results")}>Read the results</a></Button>
        </div>
      )}
      {partitionedStatus?.stale && <Notice kind="warning">This is the last stored snapshot; the coordinator is unavailable.</Notice>}

      <SectionTitle
        title={`${kind === "pdes" ? "One network" : "One campaign"}, ${record.params.parts === 1 ? "simulated on one node" : "advancing in lock-step"}`}
        note={partitionedStatus?.phase ? `Phase: ${partitionedStatus.phase}` : "Waiting for the first status"}
      />
      <LockstepTracks
        participants={participants}
        partitions={partitionedStatus?.partitions ?? report?.partitions ?? {}}
        done={windowsDone}
        total={windowsTotal}
        simulated={state === "complete" ? duration : partitionedStatus?.simulated_time ?? 0}
        duration={duration}
        running={state === "running"}
      />
      {pdesStatus?.phase === "baseline" && (
        <ProgressBar label={`Checking on ${record.coordinator} alone`} done={Math.floor(pdesStatus.baseline_time ?? 0)} total={duration} />
      )}

      {kind === "pdes" && (
        <dl className="figures">
          <div><dt>Packets sent</dt><dd>{(pdesTotals?.sent ?? 0).toLocaleString()}</dd></div>
          <div><dt>Delivered</dt><dd>{(pdesTotals?.delivered ?? 0).toLocaleString()}</dd></div>
          <div><dt>Dropped</dt><dd>{(pdesTotals?.dropped ?? 0).toLocaleString()}</dd></div>
          <div><dt>Handed between nodes</dt><dd>{crossed.toLocaleString()}</dd></div>
        </dl>
      )}

      {kind === "pdes" && networkScenario && pdesReport?.plan && <>
        <SectionTitle title="Who simulates what" note={pdesStatus?.live
          ? `Load at ${pdesStatus.live.simulated_time.toFixed(1)} s of simulated time`
          : "Load appears once the run starts"} />
        <PartitionMap scenario={networkScenario} plan={pdesReport.plan} participants={participants}
          load={pdesStatus?.live} cutTraffic={pdesStatus?.cut_traffic ?? pdesReport.cut_traffic} />
      </>}

      <SectionTitle title="Where each node's time goes" note="Computing its region, or waiting at the barrier for the slowest node" />
      <PartitionTimingList breakdown={timing} legend />
    </div>
  );
}
