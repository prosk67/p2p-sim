import { ArrowLeft, ChevronDown, FilePlus2, Link2, MousePointer2, Plus, Redo, Server, Trash2, Undo, Upload, X, Download, CircleDot } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ApiError, createApiClient } from "../api/client";
import type { MockScenario, PartitionPlan } from "../api/types";
import { NetworkNumberInput as NumInput } from "../components/NetworkNumberInput";
import { NetworkScheduleInput as ScheduleInput } from "../components/NetworkScheduleInput";
import { NetworkPlayer } from "../components/NetworkPlayer";
import { Notice, PageHeading } from "../components/PagePrimitives";
import { NetworkRunPanel } from "../components/NetworkRunPanel";
import { TopologyCanvas, type Selection, type Tool } from "../components/TopologyCanvas";
import {
  checkScenario, cloneScenario, tooBigToWatch, eventsByTime, flowSlot, flowSummary, generateGridScenario, generateRegionsScenario, DEFAULT_REGION_OPTIONS, type RegionOptions, nextId, offeredPackets, parseScenario,
  SAMPLES, toWire, type Flow, type FlowPattern, type GridOptions, type Scenario,
} from "../lib/network";
import { loadSavedNetwork, saveNetworkScenario } from "../lib/networkStorage";
import { runHref } from "../lib/routes";
import { isUsable, keepOrPrefer, pickerNodes, usableIds, type PickerNode } from "../lib/sharing";
import { readPool } from "../components/usePool";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Hint } from "../components/Hint";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const UNDO_LIMIT = 100;

const patternLabel: Record<FlowPattern["type"], string> = { constant: "Steady", schedule: "Rate schedule", onoff: "Bursty on/off" };

export function NetworkPage({ scenario: mockScenario, focus, sample: sampleId, initialSeed }: {
  scenario: MockScenario;
  focus?: string | null;
  /** ?sample=<id> loads that sample (asking first if it would replace other work). */
  sample?: string | null;
  /** ?seed= fixes the seed, so a Home example reproduces exactly. */
  initialSeed?: string | null;
}) {
  // #/new/network?focus=split opens with the "split across nodes" panel in view.
  useEffect(() => {
    if (focus !== "split") return;
    setRunMode("split");
    const timer = window.setTimeout(() => document.getElementById("net-run-panel")?.scrollIntoView({ behavior: "smooth", block: "start" }), 300);
    return () => window.clearTimeout(timer);
  }, [focus]);

  const api = useMemo(() => createApiClient(mockScenario), [mockScenario]);

  // ---- Scenario with undo history -----------------------------------------
  // Autosave makes every edit permanent, so every edit is undoable. Discrete
  // actions (place, link, delete, replace) each get an entry; a run of edits to
  // one field, or one drag, shares a key and collapses into a single entry.
  const [history, setHistory] = useState<{ past: Scenario[]; present: Scenario; future: Scenario[] }>(
    () => ({ past: [], present: loadSavedNetwork(), future: [] }),
  );
  const sc = history.present;
  const lastKey = useRef<string | null>(null);
  const commit = (next: (current: Scenario) => Scenario, key?: string) => {
    const merge = key !== undefined && key === lastKey.current;
    lastKey.current = key ?? null;
    setHistory((h) => ({
      past: merge ? h.past : [...h.past.slice(-(UNDO_LIMIT - 1)), h.present],
      present: next(h.present),
      future: merge ? h.future : [],
    }));
  };
  const undo = () => {
    lastKey.current = null;
    setHistory((h) => (h.past.length === 0 ? h : { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] }));
  };
  const redo = () => {
    lastKey.current = null;
    setHistory((h) => (h.future.length === 0 ? h : { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) }));
  };
  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  // Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z or Ctrl+Y redoes, except inside a form
  // field, where the browser's own text undo applies.
  const undoRef = useRef({ undo, redo });
  undoRef.current = { undo, redo };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) { e.preventDefault(); undoRef.current.undo(); }
      else if ((key === "z" && e.shiftKey) || key === "y") { e.preventDefault(); undoRef.current.redo(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // Replacing the whole canvas (New, a sample, Generate, Import) asks first.
  const [confirmReplace, setConfirmReplace] = useState<{ what: string; run: () => void } | null>(null);
  const confirmAndReplace = (what: string, done: string, nextScenario: Scenario, also?: () => void) => {
    const run = () => {
      commit(() => nextScenario);
      setSelected(null);
      setPendingLink(null);
      setPartitionPlan(null);
      also?.();
      setNotice({ kind: "info", text: `${done} Undo with Ctrl+Z or the Undo button.` });
      setConfirmReplace(null);
    };
    // An empty canvas has nothing to lose.
    if (sc.nodes.length === 0) run();
    else setConfirmReplace({ what, run });
  };

  // ---- Run state -----------------------------------------------------------
  const [tool, setTool] = useState<Tool>("select");
  const [selected, setSelected] = useState<Selection>(null);
  const [pendingLink, setPendingLink] = useState<string | null>(null);
  const [pool, setPool] = useState<PickerNode[]>([]);
  const [liveNode, setLiveNode] = useState("");
  const [coordinator, setCoordinator] = useState("");
  const [copies, setCopies] = useState(30);
  const [seed, setSeed] = useState(() => {
    const fixed = Number(initialSeed);
    return initialSeed && Number.isInteger(fixed) && fixed >= 0 ? fixed : Math.floor(Math.random() * 1_000_000);
  });
  const [parts, setParts] = useState(1);
  const [baseline, setBaseline] = useState(true);
  const [partitionPlan, setPartitionPlan] = useState<PartitionPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [grid, setGrid] = useState<Omit<GridOptions, "seed">>({
    topology: "grid", rows: 4, columns: 4, hostsPerRouter: 1, flowCount: 16,
    flowRate: 8, bandwidth: 20, delay: 2, serviceRate: 100, buffer: 50, duration: 600,
  });
  const [regionOptions, setRegionOptions] = useState<Omit<RegionOptions, "seed">>(DEFAULT_REGION_OPTIONS);
  const [view, setView] = useState<"edit" | "live">("edit");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [runMode, setRunMode] = useState<"watch" | "replicate" | "split">("watch");
  const [notice, setNotice] = useState<{ kind: "error" | "info"; text: string; at?: "pdes" } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  /** The run in the history that holds the watched copy's results. */
  const [watched, setWatched] = useState<{ key: string; runId: string | null; error: string | null } | null>(null);
  const [openFlow, setOpenFlow] = useState<string | null>(null);
  // Flow and failure lists start collapsed behind their counts; adding one opens its list.
  const [flowsOpen, setFlowsOpen] = useState(false);
  const [failsOpen, setFailsOpen] = useState(false);
  const [openEvent, setOpenEvent] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  useEffect(() => { saveNetworkScenario(sc); }, [sc]);

  // Fetch pool and coordinator.
  useEffect(() => {
    return readPool(api, (config, cluster) => {
      // Usable: up, and sharing or on this machine.
      const healthy = usableIds(cluster.nodes);
      const list = pickerNodes(config.peers, cluster.nodes);
      setPool(list);
      setParts(Math.max(1, Math.min(healthy.size, sc.nodes.filter((node) => node.kind === "router").length || 1)));
      setLiveNode((v) => keepOrPrefer(list, v, config.local_nodes));
      setCoordinator((v) => keepOrPrefer(list, v, config.local_nodes));
    });
  }, [api]);

  useEffect(() => { setPartitionPlan(null); }, [sc, parts, coordinator]);

  // A network over the live-stream limits can still be averaged or split.
  const watchBlocked = tooBigToWatch(sc);
  const errors = checkScenario(sc, watchBlocked ? "split" : "single");
  useEffect(() => { if (watchBlocked) setRunMode((mode) => (mode === "watch" ? "replicate" : mode)); }, [watchBlocked]);
  const maxParts = Math.min(pool.filter(isUsable).length, sc.nodes.filter((node) => node.kind === "router").length);
  const flowIndex = Object.fromEntries(sc.flows.map((f, i) => [f.id, i]));
  const hosts = sc.nodes.filter((n) => n.kind === "host");

  // ---- Scenario mutations with undo ---------------------------------------
  /** Applies fn to a copy of the scenario; edits sharing `key` collapse into one undo step. */
  const update = (fn: (draft: Scenario) => void, key?: string) => commit((current) => {
    const draft = cloneScenario(current);
    fn(draft);
    return draft;
  }, key);

  const place = (x: number, y: number) => {
    const kind = tool === "router" ? "router" : "host";
    const id = nextId(kind === "router" ? "r" : "h", sc.nodes.map((n) => n.id));
    update((d) => { d.nodes.push(kind === "router" ? { id, kind, x, y, service_rate: 100, buffer: 50 } : { id, kind, x, y }); });
    setSelected({ kind: "node", id });
  };

  const linkEnd = (id: string) => {
    if (!pendingLink) return setPendingLink(id);
    if (pendingLink === id) return setPendingLink(null);
    const exists = sc.links.some((l) => (l.a === pendingLink && l.b === id) || (l.a === id && l.b === pendingLink));
    if (!exists) {
      const lid = nextId("l", [...sc.links.map((l) => l.id), ...sc.nodes.map((n) => n.id)]);
      const a = pendingLink;
      update((d) => { d.links.push({ id: lid, a, b: id, bandwidth: 100, delay: 0.005, buffer: 50 }); });
      setSelected({ kind: "link", id: lid });
    }
    setPendingLink(null);
  };

  const remove = (sel: NonNullable<Selection>) => {
    update((d) => {
      if (sel.kind === "node") {
        const gone = new Set([sel.id, ...d.links.filter((l) => l.a === sel.id || l.b === sel.id).map((l) => l.id)]);
        d.nodes = d.nodes.filter((n) => n.id !== sel.id);
        d.links = d.links.filter((l) => !gone.has(l.id));
        d.flows = d.flows.filter((f) => f.src !== sel.id && f.dst !== sel.id);
        d.events = d.events.filter((e) => !gone.has(e.target));
      } else {
        d.links = d.links.filter((l) => l.id !== sel.id);
        d.events = d.events.filter((e) => e.target !== sel.id);
      }
    });
    setSelected(null);
  };

  // Shortcuts only fire while the canvas itself has focus, so they never
  // steal Delete/Escape from form fields in the inspector or run panel.
  const onCanvasKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (view !== "edit") return;
    if ((e.key === "Delete" || e.key === "Backspace") && selected) { e.preventDefault(); remove(selected); }
    if (e.key === "Escape") { setPendingLink(null); setSelected(null); }
  };

  const addFlow = () => {
    if (hosts.length < 2) return setNotice({ kind: "error", text: "Add at least two hosts first." });
    const id = nextId("f", sc.flows.map((f) => f.id));
    update((d) => { d.flows.push({ id, src: hosts[0].id, dst: hosts[hosts.length - 1].id, rate: 10, pattern: { type: "constant" } }); });
    setOpenFlow(id);
  };
  const addFailure = () => {
    setOpenEvent(sc.events.length);
    update((d) => { d.events.push({ t: Math.round(d.duration / 3), target: failTargets[0], action: "down" }); });
  };
  const setFlow = (id: string, patch: Partial<Flow>) => update((d) => { const f = d.flows.find((x) => x.id === id); if (f) Object.assign(f, patch); }, `flow:${id}:${Object.keys(patch).join(",")}`);
  const setPattern = (flow: Flow, type: FlowPattern["type"]) => {
    const pattern: FlowPattern = type === "schedule"
      ? { type, interpolate: "step", points: [{ t: 0, rate: flow.rate }, { t: Math.round(sc.duration / 2), rate: flow.rate * 2 }] }
      : type === "onoff" ? { type, on_mean: 5, off_mean: 5 } : { type };
    update((d) => { const f = d.flows.find((x) => x.id === flow.id); if (f) f.pattern = pattern; });
  };
  const failTargets = [...sc.links.map((l) => l.id), ...sc.nodes.filter((n) => n.kind === "router").map((n) => n.id)];

  // ---- Run handlers --------------------------------------------------------
  const startLive = () => {
    if (watchBlocked || errors.length || !liveNode) return;
    setSelected(null);
    setNotice(null);
    setView("live");
    setRunMode("watch");
    void keepWatched();
  };

  /**
   * Stores the copy being watched. The stream is paced for the eye and ends with
   * the page, so the same seed also runs at full speed as a stored run. Watching
   * the same copy again does not store it twice.
   */
  const keepWatched = async () => {
    const key = JSON.stringify([toWire(sc), seed]);
    if (watched?.key === key && !watched.error) return;
    setWatched({ key, runId: null, error: null });
    const settle = (result: { runId: string | null; error: string | null }) =>
      setWatched((current) => (current?.key === key ? { key, ...result } : current));
    try {
      const created = await api.createPDESRun(liveNode, toWire(sc), 1, seed, false);
      settle({ runId: created.run_id, error: null });
    } catch (cause) {
      const busy = cause instanceof ApiError && cause.status === 409;
      settle({ runId: null, error: busy ? `${liveNode} is already coordinating a run.` : cause instanceof Error ? cause.message : "The run could not be started." });
    }
  };

  const runCluster = async () => {
    if (errors.length || !coordinator) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const created = await api.createNetworkRun(coordinator, toWire(sc), copies, seed);
      window.location.hash = `#/runs/${encodeURIComponent(created.run_id)}?tab=live`;
    } catch (cause) {
      const busy = cause instanceof ApiError && cause.status === 409;
      setNotice({ kind: "error", text: busy ? `${coordinator} is already coordinating a run; pick another coordinator or wait.` : cause instanceof Error ? cause.message : "Could not start the run." });
    } finally {
      setSubmitting(false);
    }
  };

  const generate = () => {
    const generated = generateGridScenario({ ...grid, seed });
    confirmAndReplace(`a generated ${grid.topology} of ${generated.nodes.length} nodes`, `Generated a ${grid.topology} with ${generated.nodes.length} nodes and ${generated.flows.length} seeded flows.`, generated, () => {
      setParts(Math.max(1, Math.min(pool.filter(isUsable).length, generated.nodes.filter((node) => node.kind === "router").length)));
    });
  };

  const generateRegions = () => {
    const generated = generateRegionsScenario({ ...regionOptions, seed });
    confirmAndReplace(`a generated network of ${generated.nodes.length} nodes in ${regionOptions.regions} regions`,
      `Generated ${regionOptions.regions} regions with ${generated.nodes.length} hosts and routers and ${generated.flows.length} seeded flows.`, generated, () => {
        setParts(Math.max(1, Math.min(pool.filter(isUsable).length, regionOptions.regions)));
      });
  };

  const previewPartitions = async () => {
    if (errors.length || !coordinator || maxParts < 1 || parts > maxParts) return;
    setPlanning(true);
    setNotice(null);
    try {
      const plan = await api.planPDES(coordinator, toWire(sc), parts);
      setPartitionPlan(plan);
    } catch (cause) {
      setNotice({ kind: "error", at: "pdes", text: cause instanceof Error ? cause.message : "Could not plan partitions." });
    } finally {
      setPlanning(false);
    }
  };

  const runPDES = async () => {
    if (!partitionPlan || errors.length || !coordinator) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const created = await api.createPDESRun(coordinator, toWire(sc), parts, seed, baseline);
      window.location.hash = `#/runs/${encodeURIComponent(created.run_id)}?tab=live`;
    } catch (cause) {
      setNotice({ kind: "error", at: "pdes", text: cause instanceof Error ? cause.message : "Could not start the partitioned run." });
    } finally {
      setSubmitting(false);
    }
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(toWire(sc), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "network.json";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const importJson = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = parseScenario(JSON.parse(await file.text()));
      if (!parsed) throw new Error("not a network scenario");
      confirmAndReplace(file.name, `Loaded ${file.name}.`, parsed);
    } catch (cause) {
      setNotice({ kind: "error", text: `Could not import ${file.name}: ${cause instanceof Error ? cause.message : "invalid file"}.` });
    }
  };

  const loadSample = (id: string) => {
    const sample = SAMPLES.find((s) => s.id === id);
    if (!sample) return;
    confirmAndReplace(`the sample “${sample.label}”`, `Loaded the sample “${sample.label}”.`, cloneScenario(sample.scenario));
  };

  // A Home example names a sample: load it once, unless it is already on the canvas.
  const sampleLoaded = useRef(false);
  useEffect(() => {
    if (sampleLoaded.current || !sampleId) return;
    sampleLoaded.current = true;
    const wanted = SAMPLES.find((s) => s.id === sampleId);
    if (wanted && JSON.stringify(toWire(sc)) !== JSON.stringify(toWire(wanted.scenario))) loadSample(wanted.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sampleId]);

  const selNode = selected?.kind === "node" ? sc.nodes.find((n) => n.id === selected.id) : undefined;
  const selLink = selected?.kind === "link" ? sc.links.find((l) => l.id === selected.id) : undefined;
  const tools: Array<{ id: Tool; label: string; icon: React.ReactNode; hint: string }> = [
    { id: "select", label: "Select", icon: <MousePointer2 size={15} />, hint: "Click to select, drag to move" },
    { id: "router", label: "Router", icon: <CircleDot size={15} />, hint: "Click the canvas to place a router" },
    { id: "host", label: "Host", icon: <Server size={15} />, hint: "Click the canvas to place a host" },
    { id: "link", label: "Link", icon: <Link2 size={15} />, hint: pendingLink ? `Now click the node to connect to ${pendingLink}` : "Click two nodes to connect them" },
    { id: "delete", label: "Delete", icon: <Trash2 size={15} />, hint: "Click a node or link to delete it" },
  ];

  const viewLocked = view === "live";

  return (
    <section className="page-content network-content" aria-labelledby="network-heading">
      <PageHeading
        id="network-heading"
        back={{ href: "#/new", label: "New run" }}
        title="Network"
        lede="Draw routers, hosts and links, give them traffic that changes over time and failures to route around. Then watch one copy live, average many copies, or split one copy between the nodes."
      />

      {/* Single Run panel — replaces the old run bar + PDES panel */}
      <NetworkRunPanel
        mode={watchBlocked && runMode === "watch" ? "replicate" : runMode}
        onMode={setRunMode}
        watchBlocked={watchBlocked}
        copies={copies}
        onCopies={setCopies}
        seed={seed}
        onSeed={setSeed}
        node={liveNode}
        onNode={setLiveNode}
        pool={pool}
        parts={parts}
        onParts={setParts}
        baseline={baseline}
        onBaseline={setBaseline}
        coordinator={coordinator}
        onCoordinator={setCoordinator}
        maxParts={maxParts}
        healthyCount={pool.filter(isUsable).length}
        partitionPlan={partitionPlan}
        planning={planning}
        submitting={submitting}
        hasErrors={errors.length > 0}
        offeredPackets={offeredPackets(sc)}
        notice={notice ? <Notice kind={notice.kind}>{notice.text}</Notice> : undefined}
        onStartWatch={startLive}
        onRunReplicate={runCluster}
        onPreviewSplit={previewPartitions}
        onRunSplit={runPDES}
        onGenerate={generate}
        grid={grid}
        onGrid={setGrid}
        regions={regionOptions}
        onRegions={setRegionOptions}
        onGenerateRegions={generateRegions}
        advancedOpen={advancedOpen}
        onAdvancedOpen={setAdvancedOpen}
        viewLocked={viewLocked}
        scenarioDuration={sc.duration}
      />


      {/* Global errors from scenario validation */}
      {errors.length > 0 && (
        <div className="net-errors" role="status">
          <strong>Fix these before running:</strong>
          <ul>{errors.slice(0, 5).map((error) => <li key={error}>{error}</li>)}</ul>
        </div>
      )}

      {view === "live" ? (
        <div className="net-live-wrap">
          <NetworkPlayer api={api} scenario={sc} copies={[{ label: `Seed ${seed}`, seed }]} autoPlay defaultNode={liveNode}
            kept={watched?.error
              ? <Notice kind="info">This copy is not being kept in Runs: {watched.error}</Notice>
              : watched?.runId && <p className="net-help">This copy's results are kept in Runs. <a className="text-link" href={runHref(watched.runId, "results")}>Open the results</a></p>}
            leading={<Button type="button" variant="outline" onClick={() => { setView("edit"); setRunMode("watch"); }}><ArrowLeft size={14} aria-hidden="true" />Back to the editor</Button>} />
        </div>
      ) : (
        <div className="net-layout">
          <div className="net-stage">
            <div className="net-toolbar" role="toolbar" aria-label="Editing tools">
              <ToggleGroup type="single" variant="outline" spacing={0} aria-label="Tool" value={tool}
                onValueChange={(value) => { if (value) { setTool(value as typeof tool); setPendingLink(null); } }}>
                {tools.map((t) => (
                  <ToggleGroupItem key={t.id} value={t.id}>{t.icon}{t.label}</ToggleGroupItem>
                ))}
              </ToggleGroup>
              <span className="net-toolbar-sep" />
              <NativeSelect size="sm" className="w-52" aria-label="Load a sample network" value="" onChange={(e) => { const s = SAMPLES.find((x) => x.id === e.target.value); if (s) loadSample(s.id); }}>
                <NativeSelectOption value="">Samples…</NativeSelectOption>
                {SAMPLES.map((s) => <NativeSelectOption key={s.id} value={s.id}>{s.label}</NativeSelectOption>)}
              </NativeSelect>
              <Hint label="Start an empty network"><Button type="button" variant="outline" size="sm" onClick={() => confirmAndReplace("an empty network", "Started an empty network; place routers on the canvas.", { duration: 120, nodes: [], links: [], flows: [], events: [] }, () => setTool("router"))}><FilePlus2 size={15} />New</Button></Hint>
              <Hint label="Undo" keys="Ctrl Z"><Button type="button" variant="outline" size="sm" onClick={undo} disabled={!canUndo}><Undo size={15} />Undo</Button></Hint>
              <Hint label="Redo" keys="Ctrl Shift Z"><Button type="button" variant="outline" size="sm" onClick={redo} disabled={!canRedo}><Redo size={15} />Redo</Button></Hint>
              <Hint label="Download as JSON"><Button type="button" variant="outline" size="sm" onClick={exportJson}><Download size={15} />Export</Button></Hint>
              <Hint label="Load a JSON file"><Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}><Upload size={15} />Import</Button></Hint>
              <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => { void importJson(e.target.files?.[0]); e.target.value = ""; }} />
            </div>
            <p className="net-tool-hint">{tools.find((t) => t.id === tool)?.hint}{tool === "select" && selected ? ". The Delete key removes the selection." : ""}</p>
            <div
              className="board net-board net-canvas"
              ref={canvasRef}
              tabIndex={0}
              role="group"
              aria-label="Network editor canvas"
              onPointerDownCapture={() => canvasRef.current?.focus()}
              onKeyDown={onCanvasKeyDown}
            >
              <TopologyCanvas scenario={sc} mode="edit" tool={tool} selected={selected} pendingLink={pendingLink}
                partitionAssignment={partitionPlan?.assignment} cutLinks={partitionPlan?.cut_links}
                onSelect={setSelected} onPlace={place} onMove={(id, x, y) => update((d) => { const n = d.nodes.find((v) => v.id === id); if (n) { n.x = x; n.y = y; } }, `move:${id}`)}
                onLinkEnd={linkEnd} onDelete={remove} flowIndex={flowIndex} />
            </div>
          </div>

          <aside className="net-side">
            <section className="net-panel" aria-labelledby="inspect-heading">
              <h2 id="inspect-heading">{selNode ? `${selNode.kind === "router" ? "Router" : "Host"} ${selNode.id}` : selLink ? `Link ${selLink.id}` : "Selection"}</h2>
              {selNode?.kind === "router" && <div className="net-grid">
                <NumInput label="Service rate (pkt/s)" value={selNode.service_rate ?? 100} onChange={(v) => update((d) => { const n = d.nodes.find((x) => x.id === selNode.id)!; n.service_rate = v; }, `node:${selNode.id}:rate`)} />
                <NumInput label="Buffer (packets)" value={selNode.buffer ?? 50} min={1} step="1" onChange={(v) => update((d) => { const n = d.nodes.find((x) => x.id === selNode.id)!; n.buffer = Math.round(v); }, `node:${selNode.id}:buffer`)} />
              </div>}
              {selNode?.kind === "host" && <p className="net-help">Hosts send and receive flows. They never forward other traffic. {sc.flows.filter((f) => f.src === selNode.id).length} flows start here.</p>}
              {selLink && <div className="net-grid">
                <p className="net-help net-field-wide">Joins {selLink.a} and {selLink.b}</p>
                <NumInput label="Bandwidth (pkt/s)" value={selLink.bandwidth} onChange={(v) => update((d) => { d.links.find((x) => x.id === selLink.id)!.bandwidth = v; }, `link:${selLink.id}:bw`)} />
                <NumInput label="Delay (ms)" value={Math.round(selLink.delay * 10000) / 10} onChange={(v) => update((d) => { d.links.find((x) => x.id === selLink.id)!.delay = v / 1000; }, `link:${selLink.id}:delay`)} step="0.1" />
                <NumInput label="Buffer (packets)" value={selLink.buffer} min={1} step="1" onChange={(v) => update((d) => { d.links.find((x) => x.id === selLink.id)!.buffer = Math.round(v); }, `link:${selLink.id}:buffer`)} />
              </div>}
              {!selNode && !selLink && <p className="net-help">Click a router or link on the canvas to edit it.</p>}
              {selected && <Button type="button" variant="destructive" className="net-remove" onClick={() => remove(selected)}><Trash2 size={14} />Delete {selected.id}</Button>}
            </section>

            <section className="net-panel" aria-labelledby="flows-heading">
              <div className="net-panel-head">
                <h2 id="flows-heading"><button type="button" className="net-panel-toggle" aria-expanded={flowsOpen} aria-controls="net-flow-list" onClick={() => setFlowsOpen((v) => !v)}>
                  Flows <span className="net-count">{sc.flows.length}</span><ChevronDown size={14} className="net-row-chevron" aria-hidden="true" /></button></h2>
                <Button type="button" variant="outline" size="sm" onClick={() => { setFlowsOpen(true); addFlow(); }}><Plus size={14} aria-hidden="true" />Add flow</Button>
              </div>
              <div id="net-flow-list" hidden={!flowsOpen}>
              {sc.flows.length === 0 && <p className="net-help">A flow is traffic from one host to another.</p>}
              {sc.flows.map((f, i) => {
                const open = openFlow === f.id;
                return (
                  <div className={`net-flow ${open ? "is-open" : ""}`} key={f.id}>
                    <div className="net-flow-head">
                      <button type="button" className="net-row-toggle" aria-expanded={open} onClick={() => setOpenFlow(open ? null : f.id)}>
                        <i className="flow-swatch" style={{ background: flowSlot(i) }} />
                        <span className="net-row-text"><strong>{f.id}</strong><small>{f.src} to {f.dst}, {flowSummary(f)}</small></span>
                        <ChevronDown size={14} className="net-row-chevron" aria-hidden="true" />
                      </button>
                      <Button type="button" variant="outline" size="icon" className="net-x" aria-label={`Remove flow ${f.id}`} onClick={() => update((d) => { d.flows = d.flows.filter((x) => x.id !== f.id); })}><X size={14} /></Button>
                    </div>
                    {open && <div className="net-grid">
                      <label className="net-field"><span>From</span><NativeSelect className="w-full" value={f.src} onChange={(e) => setFlow(f.id, { src: e.target.value })}>{hosts.map((h) => <NativeSelectOption key={h.id}>{h.id}</NativeSelectOption>)}</NativeSelect></label>
                      <label className="net-field"><span>To</span><NativeSelect className="w-full" value={f.dst} onChange={(e) => setFlow(f.id, { dst: e.target.value })}>{hosts.map((h) => <NativeSelectOption key={h.id}>{h.id}</NativeSelectOption>)}</NativeSelect></label>
                      <label className="net-field"><span>Traffic</span><NativeSelect className="w-full" value={f.pattern.type} onChange={(e) => setPattern(f, e.target.value as FlowPattern["type"])}>
                        {Object.entries(patternLabel).map(([k, v]) => <NativeSelectOption key={k} value={k}>{v}</NativeSelectOption>)}</NativeSelect></label>
                      {f.pattern.type !== "schedule" && <NumInput label={f.pattern.type === "onoff" ? "Rate when on (pkt/s)" : "Rate (pkt/s)"} value={f.rate} onChange={(v) => setFlow(f.id, { rate: v })} />}
                      {f.pattern.type === "onoff" && <>
                        <NumInput label="Mean on (s)" value={f.pattern.on_mean} onChange={(v) => setFlow(f.id, { pattern: { ...(f.pattern as Extract<FlowPattern, { type: "onoff" }>), on_mean: v } })} />
                        <NumInput label="Mean off (s)" value={f.pattern.off_mean} onChange={(v) => setFlow(f.id, { pattern: { ...(f.pattern as Extract<FlowPattern, { type: "onoff" }>), off_mean: v } })} />
                      </>}
                      {f.pattern.type === "schedule" && <>
                        <ScheduleInput key={`${f.id}-${f.pattern.points.length}`} points={f.pattern.points} onChange={(points) => setFlow(f.id, { rate: Math.max(...points.map((p) => p.rate)), pattern: { ...(f.pattern as Extract<FlowPattern, { type: "schedule" }>), points } })} />
                        <label className="net-field"><span>Between points</span><NativeSelect className="w-full" value={f.pattern.interpolate} onChange={(e) => setFlow(f.id, { pattern: { ...(f.pattern as Extract<FlowPattern, { type: "schedule" }>), interpolate: e.target.value as "step" | "linear" } })}>
                          <NativeSelectOption value="step">Step</NativeSelectOption><NativeSelectOption value="linear">Ramp</NativeSelectOption></NativeSelect></label>
                      </>}
                    </div>}
                  </div>
                );
              })}
              </div>
            </section>

            <section className="net-panel" aria-labelledby="fail-heading">
              <div className="net-panel-head">
                <h2 id="fail-heading"><button type="button" className="net-panel-toggle" aria-expanded={failsOpen} aria-controls="net-fail-list" onClick={() => setFailsOpen((v) => !v)}>
                  Failures <span className="net-count">{sc.events.length}</span><ChevronDown size={14} className="net-row-chevron" aria-hidden="true" /></button></h2>
                <Button type="button" variant="outline" size="sm" disabled={failTargets.length === 0} onClick={() => { setFailsOpen(true); addFailure(); }}><Plus size={14} aria-hidden="true" />Add failure</Button>
              </div>
              <div id="net-fail-list" hidden={!failsOpen}>
              {sc.events.length === 0 && <p className="net-help">Take a link or router down at a given time, and bring it back later. Traffic is rerouted around it.</p>}
              {eventsByTime(sc.events).map(({ index: i, event: e }) => {
                const open = openEvent === i;
                return (
                  <div className={`net-flow net-event-row ${open ? "is-open" : ""}`} key={i}>
                    <div className="net-flow-head">
                      <button type="button" className="net-row-toggle" aria-expanded={open} onClick={() => setOpenEvent(open ? null : i)}>
                        <span className="net-event-time">{e.t} s</span>
                        <span className="net-row-text"><strong>{e.target}</strong><small>{e.action === "down" ? "goes down" : "comes back up"}</small></span>
                        <span className={`net-event-badge ${e.action === "down" ? "is-down" : "is-up"}`}>{e.action === "down" ? "down" : "up"}</span>
                        <ChevronDown size={14} className="net-row-chevron" aria-hidden="true" />
                      </button>
                      <Button type="button" variant="outline" size="icon" className="net-x" aria-label={`Remove failure of ${e.target} at ${e.t} s`} onClick={() => { setOpenEvent(null); update((d) => { d.events.splice(i, 1); }); }}><X size={14} /></Button>
                    </div>
                    {open && <div className="net-grid net-event">
                      <NumInput label="At t (s)" value={e.t} onChange={(v) => update((d) => { d.events[i].t = v; }, `event:${i}:t`)} />
                      <label className="net-field"><span>Element</span><NativeSelect className="w-full" value={e.target} onChange={(ev) => update((d) => { d.events[i].target = ev.target.value; })}>{failTargets.map((t) => <NativeSelectOption key={t}>{t}</NativeSelectOption>)}</NativeSelect></label>
                      <label className="net-field"><span>Goes</span><NativeSelect className="w-full" value={e.action} onChange={(ev) => update((d) => { d.events[i].action = ev.target.value as "down" | "up"; })}><NativeSelectOption value="down">down</NativeSelectOption><NativeSelectOption value="up">back up</NativeSelectOption></NativeSelect></label>
                    </div>}
                  </div>
                );
              })}
              </div>
            </section>
          </aside>
        </div>
      )}

      {confirmReplace && <ConfirmReplace what={confirmReplace.what} onConfirm={confirmReplace.run} onCancel={() => setConfirmReplace(null)} />}
    </section>
  );
}

/** Asks before the whole canvas is replaced. Escape or Cancel keeps the current network. */
function ConfirmReplace({ what, onConfirm, onCancel }: { what: string; onConfirm: () => void; onCancel: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); previous?.focus(); };
  }, [onCancel]);
  return (
    <div className="confirm-overlay" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-body">
        <h2 id="confirm-title">Replace the network on the canvas?</h2>
        <p id="confirm-body">The current network will be replaced by {what}. You can get it back with Undo.</p>
        <div className="confirm-actions">
          <Button ref={cancelRef} type="button" variant="outline" onClick={onCancel}>Keep the current network</Button>
          <Button type="button" onClick={onConfirm}>Replace it</Button>
        </div>
      </div>
    </div>
  );
}
