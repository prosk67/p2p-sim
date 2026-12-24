import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ApiError, createApiClient } from "../api/client";
import type { AttackReport, AttackStatus, MockScenario, PartitionPlan } from "../api/types";
import { Notice, PageHeading, SectionTitle } from "../components/PagePrimitives";
import { SeedPlate } from "../components/Signals";
import { AttackCharts } from "../components/attack/AttackCharts";
import { AttackConfigure } from "../components/attack/AttackConfigure";
import { AttackExecution } from "../components/attack/AttackExecution";
import { AttackRuntime } from "../components/attack/AttackRuntime";
import type { ExecutionMode, PoolNode, RemoteCampaign } from "../components/attack/types";
import { useCampaign } from "../components/attack/useCampaign";
import {
  ATTACK_SCENARIOS, DEFAULT_DURATION, buildAttackScenario, getScenario, normalizeConfig,
  type AttackConfig, type AttackKind,
} from "../lib/attack";
import { startPolling } from "../lib/poll";
import { isUsable, keepOrPrefer, pickerNodes } from "../lib/sharing";
import { readPool } from "../components/usePool";

export function AttackPage({ scenario: mockScenario }: { scenario: MockScenario }) {
  const api = useMemo(() => createApiClient(mockScenario), [mockScenario]);
  const [kind, setKind] = useState<AttackKind>("ddos");
  const scenario = getScenario(kind);
  const [seed, setSeed] = useState(2026);
  const [scale, setScale] = useState(scenario.defaultScale);
  const [intensity, setIntensity] = useState(scenario.defaultIntensity);
  const [capacity, setCapacity] = useState(scenario.defaultCapacity);
  const [defense, setDefense] = useState(60);
  const [detect, setDetect] = useState(scenario.defaultDetect);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<ExecutionMode>("worker");
  const [pool, setPool] = useState<PoolNode[]>([]);
  const [coordinator, setCoordinator] = useState("");
  /** Null until chosen: a split uses every node that is up. */
  const [chosenParts, setParts] = useState<number | null>(null);
  const [baseline, setBaseline] = useState(true);
  const [plan, setPlan] = useState<PartitionPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [remote, setRemote] = useState<RemoteCampaign | null>(null);
  const [storedRunId, setStoredRunId] = useState<string | null>(null);
  /** Who simulated what is on screen. */
  const [shownOn, setShownOn] = useState("");
  const [notice, setNotice] = useState<{ kind: "error" | "info"; text: string } | null>(null);

  const config = useMemo(
    () => normalizeConfig({ kind, seed, duration: DEFAULT_DURATION, scale, intensity, capacity, defense, detect }),
    [kind, seed, scale, intensity, capacity, defense, detect],
  );
  const campaign = useCampaign(api, config);
  const { show, reset } = campaign;
  const healthyCount = pool.filter(isUsable).length;
  const maxParts = Math.max(1, healthyCount);
  const parts = Math.min(chosenParts ?? maxParts, maxParts);
  const effectiveParts = mode === "worker" ? 1 : parts;
  const nextRunLabel = !coordinator ? "Waiting for a node" : mode === "worker" ? `Runs on ${coordinator}` : `Runs split across ${effectiveParts} ${effectiveParts === 1 ? "node" : "nodes"}`;
  const remoteRunId = remote?.runId ?? null;
  const remoteState = remote?.status?.state ?? null;
  const remoteReport = remote?.report ?? null;
  const remoteConfig = remote?.config ?? null;

  useEffect(() => {
    let warned = false;
    return readPool(api, (config, cluster) => {
      const list = pickerNodes(config.peers, cluster.nodes);
      setPool(list);
      setCoordinator((current) => keepOrPrefer(list, current, config.local_nodes));
    }, (cause) => {
      if (warned) return;
      warned = true;
      setNotice({
        kind: "info",
        text: `The nodes cannot be reached, and a campaign needs at least one. ${cause instanceof Error ? cause.message : ""}`.trim(),
      });
    });
  }, [api]);

  useEffect(() => {
    setPlan(null);
  }, [kind, seed, scale, intensity, capacity, defense, detect, parts, coordinator, mode]);

  // A result only describes the settings it ran with, so changing one clears it.
  const hadResult = useRef(false);
  hadResult.current = campaign.stage !== "idle" || remote !== null;
  useEffect(() => {
    if (!hadResult.current) return;
    setNotice({ kind: "info", text: "Settings changed, so the last campaign was cleared. Run it to simulate the new one; earlier campaigns stay in Runs." });
    setRemote(null);
    setStoredRunId(null);
    reset();
  }, [config, reset]);

  useEffect(() => {
    if (!remoteRunId || remoteReport || remoteState === "failed") return;
    let active = true;
    const poll = async () => {
      try {
        const status = (await api.getStatus(remoteRunId)) as AttackStatus;
        if (!active) return;
        setRemote((current) => current && current.runId === remoteRunId ? { ...current, status } : current);
        if (status.state === "failed") {
          setNotice({ kind: "error", text: `The split campaign failed: ${status.error ?? "unknown error"}` });
          return;
        }
        if (status.state === "complete") {
          const report = (await api.getReport(remoteRunId)) as AttackReport;
          if (!active) return;
          setRemote((current) => current && current.runId === remoteRunId ? { ...current, report } : current);
        }
      } catch (cause) {
        if (!active) return;
        setNotice({ kind: "error", text: `No news of the split campaign: ${cause instanceof Error ? cause.message : "unknown error"} Trying again.` });
      }
    };
    const stop = startPolling(poll, 1200);
    return () => { active = false; stop(); };
  }, [api, remoteRunId, remoteReport, remoteState]);

  useEffect(() => {
    if (remoteReport?.metrics && remoteConfig) show(remoteConfig, remoteReport.metrics);
  }, [remoteReport, remoteConfig, show]);

  const chooseKind = (next: AttackKind) => {
    const definition = ATTACK_SCENARIOS[next];
    setKind(next);
    setScale(definition.defaultScale);
    setIntensity(definition.defaultIntensity);
    setCapacity(definition.defaultCapacity);
    setDefense(60);
    setDetect(definition.defaultDetect);
    setSelectedId(null);
  };

  const chooseMode = (next: ExecutionMode) => {
    setMode(next);
    setPlan(null);
    setNotice(null);
  };

  const previewPlan = async () => {
    if (!coordinator) return;
    setPlanning(true);
    setNotice(null);
    try {
      setPlan(await api.planAttack(coordinator, buildAttackScenario(config), effectiveParts));
    } catch (cause) {
      setNotice({ kind: "error", text: cause instanceof Error ? cause.message : "Could not plan the attack partitions." });
    } finally {
      setPlanning(false);
    }
  };

  const startRun = async (parts: number, withBaseline: boolean, of: AttackConfig) =>
    (await api.createAttackRun(coordinator, buildAttackScenario(of), parts, of.seed, withBaseline)).run_id;
  // Settings can change while a run is being created; its answer is then for a campaign no longer shown.
  const shownConfig = useRef(config);
  shownConfig.current = config;

  const runCampaign = async () => {
    if (!coordinator) return;
    setSubmitting(true);
    setNotice(null);
    setRemote(null);
    setStoredRunId(null);
    try {
      if (mode === "worker") {
        // The stream is paced for watching. The same seed also runs at full
        // speed as a stored run, which has exactly the samples streamed here.
        setShownOn(coordinator);
        campaign.start(coordinator, config);
        const runId = await startRun(1, false, config);
        if (shownConfig.current === config) setStoredRunId(runId);
      } else {
        reset();
        const runId = await startRun(effectiveParts, baseline, config);
        if (shownConfig.current !== config) return;
        setShownOn(`${effectiveParts} ${effectiveParts === 1 ? "node" : "nodes"}`);
        setStoredRunId(runId);
        setRemote({ runId, config, status: null, report: null });
      }
    } catch (cause) {
      const busy = cause instanceof ApiError && cause.status === 409;
      const why = busy ? `${coordinator} is already coordinating a campaign.` : cause instanceof Error ? cause.message : "The run could not be started.";
      setNotice({ kind: "error", text: mode === "worker" ? `This campaign is not being kept in Runs: ${why}` : why });
    } finally {
      setSubmitting(false);
    }
  };

  const computing = remote !== null && !remoteReport && remoteState !== "failed";
  const stage = computing ? "computing" : campaign.stage;
  const source = stage === "idle" ? "Nothing has run yet"
    : stage === "computing" ? `${shownOn} simulating`
      : stage === "connecting" || stage === "live" ? `${shownOn} is simulating`
        : stage === "complete" ? `Simulated by ${shownOn}` : `${shownOn} has stopped`;

  const resetTuning = () => {
    setScale(scenario.defaultScale);
    setIntensity(scenario.defaultIntensity);
    setCapacity(scenario.defaultCapacity);
    setDefense(60);
    setDetect(scenario.defaultDetect);
  };

  return (
    <section className="page-content attack-content" aria-labelledby="attack-heading">
      <PageHeading
        id="attack-heading"
        back={{ href: "#/new", label: "New run" }}
        title="Attack campaign"
        lede="Simulate a large-scale cyber-attack against a model organisation, from first foothold to recovery. The nodes work through every burst of traffic and every infected host; the seed replays the campaign exactly."
        meta={<div className="attack-head-tags"><span className="attack-head-tag">{nextRunLabel}</span><SeedPlate seed={seed} /></div>}
      />

      <section className="attack-zone" aria-label="The campaign">
        <SectionTitle title="The campaign" note="Pick an attack, then tune its size and the defences" />
        <AttackConfigure
          kind={kind}
          scenario={scenario}
          scale={scale}
          intensity={intensity}
          capacity={capacity}
          defense={defense}
          detect={detect}
          seed={seed}
          onKind={chooseKind}
          onScale={setScale}
          onIntensity={setIntensity}
          onCapacity={setCapacity}
          onDefense={setDefense}
          onDetect={setDetect}
          onSeed={setSeed}
          onReset={resetTuning}
        />
      </section>

      <section className="attack-zone" aria-label="Where it runs">
        <AttackExecution
          mode={mode}
          pool={pool}
          coordinator={coordinator}
          parts={parts}
          baseline={baseline}
          plan={plan}
          planning={planning}
          submitting={submitting}
          remote={remote}
          storedRunId={storedRunId}
          effectiveParts={effectiveParts}
          healthyCount={healthyCount}
          maxParts={maxParts}
          onMode={chooseMode}
          onCoordinator={setCoordinator}
          onParts={setParts}
          onBaseline={setBaseline}
          onPreview={() => void previewPlan()}
          onRun={() => void runCampaign()}
        />
      </section>

      {notice && <Notice kind={notice.kind}>{notice.text}</Notice>}
      {campaign.error && <Notice kind="error">The simulation on {shownOn} stopped. {campaign.error}</Notice>}

      <section className="attack-zone" aria-label="Watch it unfold">
        <SectionTitle title="Watch it unfold" note="Select any asset on the map to inspect it; select an event or a phase to jump there" />
        <div className="attack-console" style={{ "--attack-accent": scenario.accent } as CSSProperties}>
          <AttackRuntime
            run={campaign.run}
            clock={campaign.clock}
            stage={stage}
            replaying={campaign.replaying}
            speed={campaign.speed}
            selectedId={selectedId}
            source={source}
            canPlay={!computing && !submitting && (campaign.stage !== "idle" || Boolean(coordinator))}
            onSelect={setSelectedId}
            onSeek={campaign.seek}
            onTogglePlay={() => (campaign.stage === "idle" ? void runCampaign() : campaign.togglePlay())}
            onRestart={campaign.restart}
            onSpeed={campaign.setSpeed}
          />
        </div>
      </section>

      <section className="attack-zone" aria-label="The impact">
        <SectionTitle title="The impact" note="Select a point on either chart to move the campaign there" />
        <AttackCharts run={campaign.run} clock={campaign.clock} onSeek={campaign.seek} />
      </section>
    </section>
  );
}
