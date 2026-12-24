import { Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ApiClient } from "../api/client";
import type { PDESMetrics } from "../api/types";
import { applyNetEvents, flowSlot, initialLive, playbackBlocker, playbackSpeeds, toWire, type NetLiveState, type NetStreamEvent, type Scenario } from "../lib/network";
import { EmptyState, Notice } from "./PagePrimitives";
import { StateBadge, type BadgeTone } from "./RunBits";
import { TopologyCanvas } from "./TopologyCanvas";
import { prefersReducedMotion, REDUCED_MOTION_STEP_MS } from "../lib/motion";
import { isUsable, keepOrPrefer, pickerNodes, type PickerNode } from "../lib/sharing";
import { readPool } from "./usePool";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";

type Status = "idle" | "connecting" | "playing" | "paused" | "finished" | "error";

const statusText: Record<Status, string> = {
  idle: "Ready", connecting: "Starting", playing: "Playing", paused: "Paused", finished: "Finished", error: "Error",
};

const statusTone: Record<Status, BadgeTone> = {
  idle: "neutral", connecting: "active", playing: "active", paused: "neutral", finished: "good", error: "bad",
};

interface Props {
  api: ApiClient;
  scenario: Scenario;
  /** Copies that can be replayed: seed per copy. One entry hides the copy picker. */
  copies: Array<{ label: string; seed: number }>;
  autoPlay?: boolean;
  defaultNode?: string;
  /** Extra controls rendered at the start of the control bar (e.g. "Back to editor"). */
  leading?: React.ReactNode;
  /** Where this copy's results are kept, shown above the board. */
  kept?: React.ReactNode;
}

/**
 * Plays one copy of a network run as an animation. A node simulates the copy
 * in real time and streams its packets; pausing stops the stream, and playing
 * or seeking restarts it at that simulated time. The seed fixes every packet,
 * so the same moment always looks the same.
 */
export function NetworkPlayer(props: Props) {
  // A network over the one-node limits (a split-only run) cannot be streamed:
  // say so here rather than offer a Play button the node will refuse.
  const blocker = playbackBlocker(props.scenario);
  if (blocker) {
    return <div className="player">
      {props.leading && <div className="transport">{props.leading}</div>}
      <EmptyState title="Playback is not available for this network"><span>{blocker}</span></EmptyState>
    </div>;
  }
  return <Player {...props} />;
}

/** The finished copy's totals, as the node measured them over the whole run. */
function PlayerResults({ metrics: { totals } }: { metrics: PDESMetrics }) {
  const show = (value: number | null | undefined, scale: number, digits: number) => (value == null ? "--" : (value * scale).toFixed(digits));
  return (
    <dl className="figures" aria-label="Results of this copy">
      <div><dt>Delivered</dt><dd>{show(totals.throughput, 1, 1)}<small> pkt/s</small></dd></div>
      <div><dt>Mean delay</dt><dd>{show(totals.mean_delay, 1000, 0)}<small> ms</small></dd></div>
      <div><dt>Packets lost</dt><dd>{show(totals.loss_rate, 100, 2)}<small> %</small></dd></div>
      <div><dt>Packets sent</dt><dd>{(totals.sent ?? 0).toLocaleString()}</dd></div>
    </dl>
  );
}

function Player({ api, scenario, copies, autoPlay = false, defaultNode, leading, kept }: Props) {
  const speeds = playbackSpeeds(scenario);
  const [pool, setPool] = useState<PickerNode[]>([]);
  const [node, setNode] = useState(defaultNode ?? "");
  const [copy, setCopy] = useState(0);
  const [speed, setSpeed] = useState(() => (speeds.includes(1) ? 1 : speeds[speeds.length - 1]));
  const [status, setStatus] = useState<Status>("idle");
  const [live, setLive] = useState<NetLiveState>(initialLive);
  const [now, setNow] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null);
  const buffer = useRef<NetStreamEvent[]>([]);
  const closeRef = useRef<(() => void) | null>(null);
  const started = useRef(false);
  const flowIndex = Object.fromEntries(scenario.flows.map((f, i) => [f.id, i]));
  const duration = scenario.duration;
  const seed = copies[copy]?.seed ?? 0;

  useEffect(() => {
    return readPool(api, (config, cluster) => {
      // A machine whose owner switched sharing off refuses live streams from
      // this GUI, so only usable nodes can be picked.
      const list = pickerNodes(config.peers, cluster.nodes);
      setPool(list);
      setNode((current) => keepOrPrefer(list, current, config.local_nodes));
    });
  }, [api]);

  const play = (from: number, overrides: { speed?: number; seed?: number; node?: string } = {}) => {
    const target = overrides.node ?? node;
    if (!target) return;
    closeRef.current?.();
    buffer.current = [];
    setStatus("connecting");
    const start = Math.max(0, Math.min(from, duration - 0.01));
    closeRef.current = api.openNetworkTraffic(target, toWire(scenario), overrides.speed ?? speed, overrides.seed ?? seed, start, (e) => buffer.current.push(e));
  };
  const pause = () => {
    closeRef.current?.();
    closeRef.current = null;
    setStatus("paused");
  };

  // Reduced motion: never start on its own, and step packets instead of gliding them.
  const [reducedMotion] = useState(prefersReducedMotion);
  useEffect(() => {
    if (autoPlay && !reducedMotion && node && !started.current) {
      started.current = true;
      play(0);
    }
  }, [autoPlay, node]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => closeRef.current?.(), []);

  // Apply streamed events once per frame. Paused: nothing moves.
  useEffect(() => {
    if (status !== "playing" && status !== "connecting") return;
    let raf = 0;
    let shown = 0;
    const tick = () => {
      const events = buffer.current.splice(0);
      const t = performance.now();
      setLive((s) => applyNetEvents(s, events, t));
      if (!reducedMotion || t - shown >= REDUCED_MOTION_STEP_MS) {
        shown = t;
        setNow(t);
      }
      for (const e of events) {
        if (e.type === "error") setStatus("error");
        else if (e.type === "done") setStatus("finished");
        else if (e.type !== "meta") setStatus((s) => (s === "connecting" ? "playing" : s));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [status, reducedMotion]);

  const running = status === "playing" || status === "connecting";
  const shownT = scrub ?? live.clock;
  const commitScrub = () => {
    if (scrub === null) return;
    const t = scrub;
    setScrub(null);
    play(t);
  };

  return (
    <div className="player">
      {reducedMotion && <p className="net-help">Your system asks for reduced motion, so the player waits for Play and moves packets in one-second steps.</p>}
      <div className="transport">
        {leading}
        {running
          ? <Button type="button" className="transport-play" onClick={pause}><Pause size={14} fill="currentColor" aria-hidden="true" />Pause</Button>
          : status === "finished"
            ? <Button type="button" className="transport-play" onClick={() => play(0)}><RotateCcw size={14} aria-hidden="true" />Replay</Button>
            : <Button type="button" className="transport-play" disabled={!node} onClick={() => play(status === "paused" ? live.clock : 0)}><Play size={14} fill="currentColor" aria-hidden="true" />{status === "paused" ? "Resume" : "Play"}</Button>}
        <StateBadge label={status === "connecting" && live.clock > 0 ? "Seeking" : statusText[status]} tone={statusTone[status]} busy={status === "connecting"} />
        <label className="transport-scrub">
          <span className="sr-only">Simulated time</span>
          <input type="range" min={0} max={duration} step={duration / 1000} value={shownT}
            onChange={(e) => setScrub(Number(e.target.value))} onPointerUp={commitScrub} onKeyUp={commitScrub} onBlur={commitScrub} />
        </label>
        <span className="transport-time"><strong>{shownT.toFixed(1)}</strong> of {duration} s</span>
        <label className="inline-select"><span>Speed</span>
          <NativeSelect size="sm" value={speed} onChange={(e) => { const v = Number(e.target.value); setSpeed(v); if (running) play(live.clock, { speed: v }); }}>
            {speeds.map((v) => <NativeSelectOption key={v} value={v}>{v}×</NativeSelectOption>)}
          </NativeSelect></label>
        {copies.length > 1 && <label className="inline-select"><span>Copy</span>
          <NativeSelect size="sm" value={copy} onChange={(e) => { const i = Number(e.target.value); setCopy(i); if (running || status === "finished" || status === "paused") play(0, { seed: copies[i].seed }); }}>
            {copies.map((c, i) => <NativeSelectOption key={c.seed} value={i}>{c.label}</NativeSelectOption>)}
          </NativeSelect></label>}
        <label className="inline-select"><span>On</span>
          <NativeSelect size="sm" value={node} onChange={(e) => { setNode(e.target.value); if (running) play(live.clock, { node: e.target.value }); }}>
            {pool.map((n) => <NativeSelectOption key={n.id} value={n.id} disabled={!isUsable(n)}>{n.id}{!n.healthy ? " (down)" : isUsable(n) ? "" : " (not sharing)"}</NativeSelectOption>)}
          </NativeSelect></label>
      </div>
      {live.error && <Notice kind="error">{live.error}</Notice>}
      {kept}
      {live.metrics && <PlayerResults metrics={live.metrics} />}

      <div className="player-layout">
        <div className="board net-board player-board">
          <TopologyCanvas scenario={scenario} mode="live" live={live} now={now} flowIndex={flowIndex} />
          {status === "idle" && <button type="button" className="player-overlay" onClick={() => play(0)} disabled={!node}>
            <span className="player-overlay-disc"><Play size={26} fill="currentColor" aria-hidden="true" /></span>
            <span>Play {copies.length > 1 ? copies[copy].label.toLowerCase() : "the traffic"}</span>
          </button>}
        </div>
        <aside className="player-rail">
          <section>
            <h3>Flows</h3>
            <div className="table-scroll">
              <Table className="data-table data-table--compact [&_td]:px-2 [&_td]:pt-1.5 [&_td]:pb-[5px] [&_th]:px-2 [&_th]:pt-1.5 [&_th]:pb-[5px]">
                <TableHeader><TableRow><TableHead scope="col">Flow</TableHead><TableHead scope="col" className="num">Sent</TableHead><TableHead scope="col" className="num">Delivered</TableHead><TableHead scope="col" className="num">Dropped</TableHead><TableHead scope="col" className="num">Delay</TableHead></TableRow></TableHeader>
                <TableBody>{scenario.flows.map((f, i) => {
                  const st = live.flows[f.id];
                  const noRoute = live.routes[f.id]?.length === 0;
                  return <TableRow key={f.id}><TableHead scope="row"><i className="flow-swatch" style={{ background: flowSlot(i) }} /><span className="flow-name" title={f.id}>{f.id}</span>{noRoute && <span className="no-route" title="No route to the destination right now">no route</span>}</TableHead>
                    <TableCell className="num">{st?.sent ?? 0}</TableCell><TableCell className="num">{st?.delivered ?? 0}</TableCell><TableCell className={`num${st?.dropped ? " is-bad" : ""}`}>{st?.dropped ?? 0}</TableCell><TableCell className="num">{st?.mean_delay != null ? `${(st.mean_delay * 1000).toFixed(0)} ms` : "--"}</TableCell></TableRow>;
                })}</TableBody>
              </Table>
            </div>
          </section>
          <section>
            <h3>Reading the board</h3>
            <ul className="board-legend">
              <li><i className="legend-dot" />A packet, in its flow's colour</li>
              <li><i className="legend-load" />Brighter, thicker link: more load right now</li>
              <li><span className="congested-chip">92%</span>Link at 85% or more</li>
              <li><span className="queue-chip">7</span>Packets waiting at a router</li>
              <li><span className="drop-chip">×</span>A packet dropped there</li>
              <li><span className="down-chip">down</span>Failed link or router</li>
            </ul>
          </section>
          <section>
            <h3>Events</h3>
            {live.feed.length === 0 ? <p className="net-help">Failures, reroutes and drops appear here as they happen.</p>
              : <ol className="event-feed">{live.feed.slice().reverse().map((line, i) => <li key={`${live.feed.length}-${i}`}>{line}</li>)}</ol>}
          </section>
        </aside>
      </div>
    </div>
  );
}
