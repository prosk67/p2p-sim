// Network scenarios (sim/netsim.py) and the live network stream.

import type { PDESMetrics } from "../api/types";

export type NodeKind = "host" | "router";

export interface NetNode {
  id: string;
  kind: NodeKind;
  x: number;
  y: number;
  service_rate?: number; // routers: packets/s
  buffer?: number; // routers: packets
}

export interface NetLink {
  id: string;
  a: string;
  b: string;
  bandwidth: number; // packets/s per direction
  delay: number; // seconds
  buffer: number; // packets per direction
}

export type FlowPattern =
  | { type: "constant" }
  | { type: "schedule"; points: Array<{ t: number; rate: number }>; interpolate: "step" | "linear" }
  | { type: "onoff"; on_mean: number; off_mean: number };

export interface Flow {
  id: string;
  src: string;
  dst: string;
  rate: number;
  pattern: FlowPattern;
}

export interface NetEvent {
  t: number;
  target: string;
  action: "down" | "up";
}

export interface Scenario {
  duration: number;
  nodes: NetNode[];
  links: NetLink[];
  flows: Flow[];
  events: NetEvent[];
}

export interface GridOptions {
  topology: "grid" | "torus";
  rows: number;
  columns: number;
  hostsPerRouter: number;
  flowCount: number;
  flowRate: number;
  bandwidth: number;
  delay: number;
  serviceRate: number;
  buffer: number;
  duration: number;
  seed: number;
}

// Mirrors netsim.py's limits. LIMITS (validate()) apply to watching one copy
// live; SPLIT_LIMITS (validate(partitioned=True)) apply to averaged and split
// runs, whose copies may be large now that nodes have no memory cap.
export const LIMITS = { nodes: 60, links: 120, flows: 40, events: 60, duration: 3600, offered: 150_000, streamRate: 150, streamWallSeconds: 3600 };
const SINGLE_LIMITS = LIMITS;
export const VALUE_LIMITS = { rate: 100_000, capacity: 1_000_000, buffer: 10_000, delay: 60 };
export const SPLIT_LIMITS = { nodes: 2_000, links: 6_000, flows: 400, events: 200, duration: 3600, offered: 2_000_000 };
export const FLOW_COLORS = 8; // categorical slots; later flows fold into gray

export function flowSlot(index: number): string {
  return index < FLOW_COLORS ? `var(--flow-${index})` : "var(--flow-other)";
}

export function peakRate(flow: Flow): number {
  return flow.pattern.type === "schedule" ? Math.max(0, ...flow.pattern.points.map((p) => p.rate)) : flow.rate;
}

export function parseRateSchedule(text: string): Array<{ t: number; rate: number }> | null {
  const points = text.split(/[,\n]/).map((part) => part.trim()).filter(Boolean).map((part) => {
    const fields = part.split(":");
    if (fields.length !== 2) return { t: Number.NaN, rate: Number.NaN };
    const [t, rate] = fields.map((value) => Number(value.trim()));
    return { t, rate };
  });
  return points.length > 0 && points.every((point) =>
    Number.isFinite(point.t) && point.t >= 0 && Number.isFinite(point.rate) && point.rate >= 0,
  ) ? points : null;
}

/** One-line description of a flow's traffic, for collapsed list rows. */
export function flowSummary(flow: Flow): string {
  const fmt = (v: number) => `${Number(v.toFixed(2))}`;
  switch (flow.pattern.type) {
    case "schedule":
      return `${flow.pattern.interpolate === "linear" ? "ramps" : "steps"} up to ${fmt(peakRate(flow))} pkt/s`;
    case "onoff":
      return `bursts of ${fmt(flow.rate)} pkt/s (~${fmt(flow.pattern.on_mean)} s on, ${fmt(flow.pattern.off_mean)} s off)`;
    default:
      return `steady ${fmt(flow.rate)} pkt/s`;
  }
}

/** Failure events with their original indices, in time order (ties keep input order). */
export function eventsByTime(events: NetEvent[]): Array<{ index: number; event: NetEvent }> {
  return events.map((event, index) => ({ index, event })).sort((a, b) => a.event.t - b.event.t || a.index - b.index);
}

export function offeredPackets(sc: Scenario): number {
  return sc.flows.reduce((sum, f) => sum + peakRate(f), 0) * sc.duration;
}

export function nextId(prefix: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  for (let i = 1; ; i += 1) if (!used.has(`${prefix}${i}`)) return `${prefix}${i}`;
}

function seededRandom(seed: number): () => number {
  let state = ((seed % 0x1_0000_0000) ^ Math.floor(seed / 0x1_0000_0000)) >>> 0;
  if (state === 0) state = 0x6d2b79f5;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

export interface RegionOptions {
  regions: number;
  accessPerRegion: number;
  hostsPerAccess: number;
  flowsPerRegion: number;
  flowRate: number;
  crossShare: number;
  wanDelay: number;
  duration: number;
  seed: number;
}

export const DEFAULT_REGION_OPTIONS: Omit<RegionOptions, "seed"> = {
  regions: 6, accessPerRegion: 4, hostsPerAccess: 6, flowsPerRegion: 40, flowRate: 27,
  crossShare: 0.1, wanDelay: 0.15, duration: 300,
};

export function labelMode(nodeCount: number): "all" | "routers" | "none" {
  if (nodeCount <= LIMITS.nodes) return "all";
  return nodeCount <= 300 ? "routers" : "none";
}

export const ONE_NODE_PACKETS_PER_SECOND = 18_000;

export function estimateOneNodeSeconds(sc: Scenario): number {
  return offeredPackets(sc) / ONE_NODE_PACKETS_PER_SECOND;
}

export function generateRegionsScenario(options: RegionOptions): Scenario {
  const { regions, accessPerRegion, hostsPerAccess, flowsPerRegion, flowRate, crossShare, wanDelay, duration, seed } = options;
  const integerIn = (value: number, low: number, high: number) => Number.isInteger(value) && value >= low && value <= high;
  if (!integerIn(regions, 2, 12)) throw new RangeError("Regions must be a whole number from 2 to 12.");
  if (!integerIn(accessPerRegion, 1, 8)) throw new RangeError("Access routers per region must be a whole number from 1 to 8.");
  if (!integerIn(hostsPerAccess, 1, 8)) throw new RangeError("Hosts per access router must be a whole number from 1 to 8.");
  if (accessPerRegion * hostsPerAccess < 2) throw new RangeError("Each region needs at least two hosts.");
  if (!Number.isInteger(flowsPerRegion) || flowsPerRegion < 1) throw new RangeError("Flows per region must be a positive whole number.");
  if (!(flowRate > 0 && flowRate <= VALUE_LIMITS.rate)) throw new RangeError(`Flow rate must be above 0 and at most ${VALUE_LIMITS.rate.toLocaleString()} packets/s.`);
  if (!(crossShare >= 0 && crossShare <= 0.5)) throw new RangeError("The share of flows between regions must be from 0 to 0.5.");
  if (!(wanDelay > 0.005 && wanDelay <= 1)) throw new RangeError("Long-haul delay must be above 5 ms and at most 1 s.");
  if (!(duration > 0 && duration <= SPLIT_LIMITS.duration)) throw new RangeError(`Duration must be between 0 and ${SPLIT_LIMITS.duration} s.`);
  if (!Number.isSafeInteger(seed) || seed < 0) throw new RangeError("Generator seed must be a nonnegative safe integer.");
  const hostsPerRegion = accessPerRegion * hostsPerAccess;
  const nodeCount = regions * (2 + accessPerRegion + hostsPerRegion);
  if (nodeCount > SPLIT_LIMITS.nodes) throw new RangeError(`Generated network has ${nodeCount.toLocaleString()} hosts and routers; the limit is ${SPLIT_LIMITS.nodes.toLocaleString()}.`);
  if (regions * flowsPerRegion > SPLIT_LIMITS.flows) throw new RangeError(`Generated network has ${regions * flowsPerRegion} flows; a split run allows ${SPLIT_LIMITS.flows} flows.`);
  const offered = regions * flowsPerRegion * flowRate * duration;
  if (offered > SPLIT_LIMITS.offered) throw new RangeError(`Generated traffic is about ${Math.round(offered).toLocaleString()} packets; a split run allows ${SPLIT_LIMITS.offered.toLocaleString()}.`);

  const random = seededRandom(seed);
  const pick = (n: number) => Math.floor(random() * n);
  const hostId = (r: number, h: number) => `r${r}-h${h}`;

  const flows: Flow[] = [];
  for (let r = 1; r <= regions; r += 1) {
    for (let n = 1; n <= flowsPerRegion; n += 1) {
      const src = 1 + pick(hostsPerRegion);
      let dstRegion = r;
      if (random() < crossShare) dstRegion = 1 + ((r - 1 + 1 + pick(regions - 1)) % regions);
      let dst = 1 + pick(hostsPerRegion);
      if (dstRegion === r && dst === src) dst = (dst % hostsPerRegion) + 1;
      const i = flows.length;
      const pattern: FlowPattern = i % 4 === 1 ? { type: "onoff", on_mean: 4, off_mean: 2 }
        : i % 4 === 3 ? { type: "schedule", interpolate: "linear", points: [{ t: 0, rate: flowRate / 2 }, { t: duration / 2, rate: flowRate }, { t: duration, rate: flowRate / 2 }] }
        : { type: "constant" };
      flows.push({ id: `r${r}-f${n}`, src: hostId(r, src), dst: hostId(dstRegion, dst), rate: flowRate, pattern });
    }
  }
  const regionLoad = new Array<number>(regions + 1).fill(0);
  const hostLoad = new Map<string, number>();
  let crossLoad = 0;
  for (const f of flows) {
    const a = Number(f.src.slice(1, f.src.indexOf("-"))), b = Number(f.dst.slice(1, f.dst.indexOf("-")));
    regionLoad[a] += f.rate;
    if (b !== a) { regionLoad[b] += f.rate; crossLoad += f.rate; }
    hostLoad.set(f.src, (hostLoad.get(f.src) ?? 0) + f.rate);
    hostLoad.set(f.dst, (hostLoad.get(f.dst) ?? 0) + f.rate);
  }
  const headroom = (load: number, floor: number) => {
    const capacity = Math.max(floor, Math.ceil(2 * load));
    if (capacity > VALUE_LIMITS.capacity) {
      throw new RangeError(`Too much traffic: a router or link would need ${capacity.toLocaleString()} packets/s, above the ${VALUE_LIMITS.capacity.toLocaleString()} limit. Lower the flow rate or the flows per region.`);
    }
    return capacity;
  };

  const nodes: NetNode[] = [];
  const links: NetLink[] = [];
  const regionWidth = Math.max(240, accessPerRegion * 110);
  const radius = Math.max(260, (regions * (regionWidth + 80)) / (2 * Math.PI));
  for (let r = 1; r <= regions; r += 1) {
    const angle = (2 * Math.PI * (r - 1)) / regions - Math.PI / 2;
    const cx = Math.round(radius + regionWidth / 2 + radius * Math.cos(angle));
    const cy = Math.round(radius + 80 + radius * Math.sin(angle));
    const core = headroom(regionLoad[r], 500);
    const access = headroom(regionLoad[r] / accessPerRegion, 300);
    nodes.push(
      { id: `r${r}-c1`, kind: "router", x: cx - 45, y: cy - 110, service_rate: core, buffer: 80 },
      { id: `r${r}-c2`, kind: "router", x: cx + 45, y: cy - 110, service_rate: core, buffer: 80 },
    );
    links.push({ id: `r${r}-core`, a: `r${r}-c1`, b: `r${r}-c2`, bandwidth: headroom(regionLoad[r], 1000), delay: 0.0005, buffer: 80 });
    for (let a = 1; a <= accessPerRegion; a += 1) {
      const ax = Math.round(cx - regionWidth / 2 + (regionWidth * (a - 0.5)) / accessPerRegion);
      const id = `r${r}-a${a}`;
      nodes.push({ id, kind: "router", x: ax, y: cy - 20, service_rate: access, buffer: 60 });
      links.push(
        { id: `${id}-up1`, a: id, b: `r${r}-c1`, bandwidth: headroom(regionLoad[r] / accessPerRegion, 1000), delay: 0.0005, buffer: 60 },
        { id: `${id}-up2`, a: id, b: `r${r}-c2`, bandwidth: headroom(regionLoad[r] / accessPerRegion, 1000), delay: 0.0005, buffer: 60 },
      );
      for (let h = 1; h <= hostsPerAccess; h += 1) {
        const index = (a - 1) * hostsPerAccess + h;
        const host = hostId(r, index);
        const spread = Math.min(26, (regionWidth / accessPerRegion - 10) / hostsPerAccess);
        nodes.push({ id: host, kind: "host", x: Math.round(ax + (h - (hostsPerAccess + 1) / 2) * spread), y: cy + 60 + (h % 2) * 30 });
        links.push({ id: `${host}-l`, a: host, b: id, bandwidth: headroom(hostLoad.get(host) ?? 0, 500), delay: 0.0005, buffer: 50 });
      }
    }
  }
  const longHaul = new Set<string>();
  const wanBandwidth = headroom(crossLoad / regions, 200);
  const addWan = (a: number, b: number, core: 1 | 2) => {
    const key = `${Math.min(a, b)}-${Math.max(a, b)}-${core}`;
    if (a === b || longHaul.has(key)) return;
    longHaul.add(key);
    links.push({ id: `wan-r${Math.min(a, b)}-r${Math.max(a, b)}-${core}`, a: `r${a}-c${core}`, b: `r${b}-c${core}`, bandwidth: wanBandwidth, delay: wanDelay, buffer: 100 });
  };
  for (let r = 1; r <= regions; r += 1) {
    const next = (r % regions) + 1;
    addWan(r, next, 1);
    addWan(r, next, 2);
  }
  if (regions >= 4) for (let r = 1; r <= regions / 2; r += 1) addWan(r, r + Math.floor(regions / 2), r % 2 === 0 ? 2 : 1);
  if (links.length > SPLIT_LIMITS.links) throw new RangeError(`Generated network has ${links.length} links; the limit is ${SPLIT_LIMITS.links}.`);
  return { duration, nodes, links, flows, events: [] };
}

/** Builds a repeatable grid/torus scenario and host-to-host traffic matrix. */
export function generateGridScenario(options: GridOptions): Scenario {
  const {
    topology, rows, columns, hostsPerRouter, flowCount, flowRate, bandwidth,
    delay, serviceRate, buffer, duration, seed,
  } = options;
  if (!Number.isInteger(rows) || rows < 2 || !Number.isInteger(columns) || columns < 2) {
    throw new RangeError("Grid rows and columns must both be integers of at least 2.");
  }
  if (!Number.isInteger(hostsPerRouter) || hostsPerRouter < 1) {
    throw new RangeError("Hosts per router must be a positive integer.");
  }
  if (rows * columns * (hostsPerRouter + 1) > LIMITS.nodes) throw new RangeError(`Generated topology exceeds ${LIMITS.nodes} nodes.`);
  if (!Number.isInteger(flowCount) || flowCount < 1 || flowCount > LIMITS.flows) {
    throw new RangeError(`Flow count must be an integer from 1 to ${LIMITS.flows}.`);
  }
  if (flowCount > (rows * columns * hostsPerRouter) * (rows * columns * hostsPerRouter - 1)) {
    throw new RangeError("Flow count exceeds the number of distinct directed host pairs.");
  }
  if (![flowRate, bandwidth, delay, serviceRate, duration].every(Number.isFinite) ||
      !(flowRate > 0) || !(bandwidth > 0) || !(delay >= 0) || !(serviceRate > 0) ||
      !Number.isInteger(buffer) || buffer < 1 || !(duration > 0) || duration > LIMITS.duration) {
    throw new RangeError("Rates, duration, delay, and buffer settings are outside the supported range.");
  }
  if (flowRate * flowCount * duration > LIMITS.offered) {
    throw new RangeError(`Generated traffic exceeds ${LIMITS.offered.toLocaleString()} offered packets.`);
  }
  if (!Number.isSafeInteger(seed) || seed < 0) throw new RangeError("Generator seed must be a nonnegative safe integer.");

  const nodes: NetNode[] = [];
  const links: NetLink[] = [];
  const routerIds: string[][] = [];
  const hosts: string[] = [];
  for (let row = 0; row < rows; row += 1) {
    routerIds[row] = [];
    for (let column = 0; column < columns; column += 1) {
      const id = `r${row * columns + column + 1}`;
      routerIds[row][column] = id;
      nodes.push({
        id, kind: "router",
        x: 120 + (760 * column) / (columns - 1),
        y: 90 + (460 * row) / (rows - 1),
        service_rate: serviceRate, buffer,
      });
    }
  }

  let linkIndex = 1;
  const linked = new Set<string>();
  const addLink = (a: string, b: string) => {
    const key = [a, b].sort().join(":");
    if (linked.has(key)) return;
    linked.add(key);
    links.push({ id: `l${linkIndex++}`, a, b, bandwidth, delay, buffer });
  };
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const here = routerIds[row][column];
      if (column + 1 < columns) addLink(here, routerIds[row][column + 1]);
      else if (topology === "torus") addLink(here, routerIds[row][0]);
      if (row + 1 < rows) addLink(here, routerIds[row + 1][column]);
      else if (topology === "torus") addLink(here, routerIds[0][column]);
    }
  }

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const router = nodes[row * columns + column];
      for (let index = 0; index < hostsPerRouter; index += 1) {
        const id = `h${hosts.length + 1}`;
        hosts.push(id);
        const angle = (2 * Math.PI * index) / hostsPerRouter;
        nodes.push({
          id, kind: "host",
          x: router.x + 36 * Math.cos(angle),
          y: router.y + 36 * Math.sin(angle),
        });
        addLink(router.id, id);
      }
    }
  }
  if (links.length > LIMITS.links) throw new RangeError(`Generated topology exceeds ${LIMITS.links} links.`);

  const random = seededRandom(seed);
  const pairs = new Set<string>();
  const flows: Flow[] = [];
  let attempts = 0;
  while (flows.length < flowCount && attempts < flowCount * 30) {
    attempts += 1;
    const srcIndex = Math.floor(random() * hosts.length);
    let dstIndex = Math.floor(random() * (hosts.length - 1));
    if (dstIndex >= srcIndex) dstIndex += 1;
    const key = `${srcIndex}:${dstIndex}`;
    if (pairs.has(key)) continue;
    pairs.add(key);
    flows.push({
      id: `f${flows.length + 1}`, src: hosts[srcIndex], dst: hosts[dstIndex],
      rate: flowRate, pattern: { type: "constant" },
    });
  }
  if (flows.length < flowCount) {
    for (let src = 0; src < hosts.length && flows.length < flowCount; src += 1) {
      for (let dst = 0; dst < hosts.length && flows.length < flowCount; dst += 1) {
        if (src === dst || pairs.has(`${src}:${dst}`)) continue;
        pairs.add(`${src}:${dst}`);
        flows.push({ id: `f${flows.length + 1}`, src: hosts[src], dst: hosts[dst], rate: flowRate, pattern: { type: "constant" } });
      }
    }
  }
  return { duration, nodes, links, flows, events: [] };
}

export function allIds(sc: Scenario): string[] {
  return [...sc.nodes.map((n) => n.id), ...sc.links.map((l) => l.id)];
}

/** Client-side checks; the node re-validates with the simulator itself. */
export function checkScenario(sc: Scenario, limits: "single" | "split" = "single"): string[] {
  const LIMITS = limits === "split" ? SPLIT_LIMITS : SINGLE_LIMITS;
  const errors: string[] = [];
  const nodes = new Map(sc.nodes.map((n) => [n.id, n]));
  if (!(sc.duration > 0) || sc.duration > LIMITS.duration) errors.push(`Duration must be between 0 and ${LIMITS.duration} s.`);
  if (sc.nodes.length > LIMITS.nodes) errors.push(`At most ${LIMITS.nodes.toLocaleString()} hosts and routers.`);
  if (sc.links.length > LIMITS.links) errors.push(`At most ${LIMITS.links.toLocaleString()} links.`);
  if (sc.flows.length === 0) errors.push("Add at least one flow (a host sending to another host).");
  if (sc.flows.length > LIMITS.flows) errors.push(`At most ${LIMITS.flows.toLocaleString()} flows.`);
  if (sc.events.length > LIMITS.events) errors.push(`At most ${LIMITS.events.toLocaleString()} failures.`);
  for (const r of sc.nodes.filter((n) => n.kind === "router")) {
    if (!((r.service_rate ?? 0) > 0)) errors.push(`Router ${r.id}: service rate must be greater than zero.`);
    if (!((r.buffer ?? 0) >= 1)) errors.push(`Router ${r.id}: buffer must be at least 1.`);
    if ((r.service_rate ?? 0) > VALUE_LIMITS.capacity) errors.push(`Router ${r.id}: service rate must be at most ${VALUE_LIMITS.capacity.toLocaleString()}.`);
    if ((r.buffer ?? 0) > VALUE_LIMITS.buffer) errors.push(`Router ${r.id}: buffer must be at most ${VALUE_LIMITS.buffer.toLocaleString()}.`);
  }
  for (const l of sc.links) {
    if (!(l.bandwidth > 0)) errors.push(`Link ${l.id}: bandwidth must be greater than zero.`);
    if (!(l.delay >= 0)) errors.push(`Link ${l.id}: delay cannot be negative.`);
    if (!(l.buffer >= 1)) errors.push(`Link ${l.id}: buffer must be at least 1.`);
    if (l.bandwidth > VALUE_LIMITS.capacity) errors.push(`Link ${l.id}: bandwidth must be at most ${VALUE_LIMITS.capacity.toLocaleString()}.`);
    if (l.delay > VALUE_LIMITS.delay) errors.push(`Link ${l.id}: delay must be at most ${VALUE_LIMITS.delay} s.`);
    if (l.buffer > VALUE_LIMITS.buffer) errors.push(`Link ${l.id}: buffer must be at most ${VALUE_LIMITS.buffer.toLocaleString()}.`);
  }
  for (const f of sc.flows) {
    if (nodes.get(f.src)?.kind !== "host" || nodes.get(f.dst)?.kind !== "host") errors.push(`Flow ${f.id}: source and destination must be hosts.`);
    else if (f.src === f.dst) errors.push(`Flow ${f.id}: source and destination must differ.`);
    if (f.pattern.type === "schedule") {
      if (f.pattern.points.length === 0 || peakRate(f) <= 0) errors.push(`Flow ${f.id}: the schedule needs at least one point with a rate above zero.`);
    } else if (!(f.rate > 0)) errors.push(`Flow ${f.id}: rate must be greater than zero.`);
    if (peakRate(f) > VALUE_LIMITS.rate) errors.push(`Flow ${f.id}: rate must be at most ${VALUE_LIMITS.rate.toLocaleString()} packets/s.`);
    if (f.pattern.type === "onoff" && !(f.pattern.on_mean > 0 && f.pattern.off_mean > 0)) errors.push(`Flow ${f.id}: on and off times must be greater than zero.`);
  }
  for (const e of sc.events) {
    const isLink = sc.links.some((l) => l.id === e.target);
    if (!isLink && nodes.get(e.target)?.kind !== "router") errors.push(`Failure at t=${e.t}: pick a link or router.`);
    if (!(e.t >= 0 && e.t <= sc.duration)) errors.push(`Failure on ${e.target}: time must be within the run.`);
  }
  const offered = offeredPackets(sc);
  if (offered > LIMITS.offered) errors.push(`Too much traffic for one run (about ${Math.round(offered).toLocaleString()} packets, limit ${LIMITS.offered.toLocaleString()}); lower the rates or the duration.`);
  return errors;
}

/** The network is too big to watch live but may be averaged or split. */
export function tooBigToWatch(sc: Scenario): boolean {
  return checkScenario(sc).length > 0 && checkScenario(sc, "split").length === 0;
}

/** The scenario as sent to the nodes. Positions are kept so a run can be redrawn. */
export function toWire(sc: Scenario): Scenario {
  return {
    duration: sc.duration,
    nodes: sc.nodes.map((n) => (n.kind === "router" ? { ...n } : { id: n.id, kind: n.kind, x: n.x, y: n.y })),
    links: sc.links.map((l) => ({ ...l })),
    flows: sc.flows.map((f) => ({ ...f })),
    events: [...sc.events].sort((a, b) => a.t - b.t),
  };
}

export function parseScenario(raw: unknown): Scenario | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Partial<Scenario>;
  if (!Array.isArray(s.nodes) || !Array.isArray(s.links) || typeof s.duration !== "number") return null;
  return {
    duration: s.duration,
    nodes: s.nodes.map((n, i) => ({ ...n, x: Number.isFinite(n.x) ? n.x : 100 + (i % 8) * 110, y: Number.isFinite(n.y) ? n.y : 100 + Math.floor(i / 8) * 110 })),
    links: s.links,
    flows: Array.isArray(s.flows) ? s.flows.map((f) => ({ ...f, pattern: f.pattern ?? { type: "constant" } })) : [],
    events: Array.isArray(s.events) ? s.events : [],
  };
}

// ---------------------------------------------------------------------------
// Sample networks
// ---------------------------------------------------------------------------

const host = (id: string, x: number, y: number): NetNode => ({ id, kind: "host", x, y });
const router = (id: string, x: number, y: number, service_rate = 120, buffer = 50): NetNode => ({ id, kind: "router", x, y, service_rate, buffer });
const link = (id: string, a: string, b: string, bandwidth = 100, delay = 0.005, buffer = 50): NetLink => ({ id, a, b, bandwidth, delay, buffer });

/**
 * Three office sites joined by slow wide-area links, with heavy traffic inside
 * each site. Built for partitioned runs: the planner gives each node one site
 * and only the WAN links cross between nodes, so every synchronization window
 * (one WAN latency, 105 ms) holds plenty of local work.
 */
function threeSiteWan(): Scenario {
  const sites = [
    { id: "hq", x: 130, y: 50 },
    { id: "north", x: 650, y: 50 },
    { id: "south", x: 390, y: 380 },
  ];
  const nodes: NetNode[] = [], links: NetLink[] = [], flows: Flow[] = [];
  const pairs: Array<[number, number]> = [[1, 3], [2, 5], [3, 6], [4, 1], [5, 2], [6, 4], [1, 6], [3, 5]];
  for (const s of sites) {
    const at = (dx: number, dy: number) => [s.x + dx, s.y + dy] as const;
    nodes.push(router(`${s.id}-c1`, ...at(0, 0), 500, 80), router(`${s.id}-c2`, ...at(90, 0), 500, 80));
    links.push(link(`${s.id}-core`, `${s.id}-c1`, `${s.id}-c2`, 1000, 0.0005, 80));
    const access = [at(-70, 100), at(45, 100), at(160, 100)];
    access.forEach(([x, y], i) => {
      const a = `${s.id}-a${i + 1}`;
      nodes.push(router(a, x, y, 300, 60));
      links.push(link(`${a}-up1`, a, `${s.id}-c1`, 1000, 0.0005, 60), link(`${a}-up2`, a, `${s.id}-c2`, 1000, 0.0005, 60));
      for (const j of [0, 1]) {
        const h = `${s.id}-h${i * 2 + j + 1}`;
        // Stagger the pair vertically so their labels never collide.
        nodes.push(host(h, x - 30 + j * 60, y + 75 + j * 40));
        links.push(link(`${h}-l`, h, a, 500, 0.0005));
      }
    });
    pairs.forEach(([from, to], i) => {
      const pattern: FlowPattern = i % 4 === 1 ? { type: "onoff", on_mean: 4, off_mean: 2 }
        : i % 4 === 3 ? { type: "schedule", interpolate: "linear", points: [{ t: 0, rate: 8 }, { t: 150, rate: 16 }, { t: 300, rate: 8 }] }
        : { type: "constant" };
      flows.push({ id: `${s.id}-${from}to${to}`, src: `${s.id}-h${from}`, dst: `${s.id}-h${to}`, rate: 16, pattern });
    });
  }
  // WAN: both cores of every site reach the other sites; 100 ms + 5 ms transmission per hop.
  for (const [a, b] of [["hq", "north"], ["north", "south"], ["south", "hq"]]) {
    links.push(link(`wan-${a}-${b}-1`, `${a}-c1`, `${b}-c1`, 200, 0.1, 100), link(`wan-${a}-${b}-2`, `${a}-c2`, `${b}-c2`, 200, 0.1, 100));
    flows.push({ id: `${a}-to-${b}`, src: `${a}-h2`, dst: `${b}-h4`, rate: 8, pattern: { type: "constant" } },
      { id: `${b}-to-${a}`, src: `${b}-h5`, dst: `${a}-h3`, rate: 8, pattern: { type: "constant" } });
  }
  return {
    duration: 300, nodes, links, flows,
    events: [
      { t: 100, target: "wan-hq-north-1", action: "down" }, { t: 160, target: "wan-hq-north-1", action: "up" },
      { t: 200, target: "north-c1", action: "down" }, { t: 240, target: "north-c1", action: "up" },
    ],
  };
}

export const SAMPLES: Array<{ id: string; label: string; scenario: Scenario }> = [
  {
    id: "dumbbell",
    label: "Dumbbell with backup path",
    scenario: {
      duration: 300,
      nodes: [host("h1", 120, 170), host("h2", 120, 450), router("r1", 330, 310), router("r3", 500, 500, 80), router("r2", 670, 310), host("h3", 880, 170), host("h4", 880, 450)],
      links: [link("l1", "h1", "r1"), link("l2", "h2", "r1"), link("l3", "r1", "r2", 60, 0.01), link("l4", "r1", "r3", 60, 0.02), link("l5", "r3", "r2", 60, 0.02), link("l6", "r2", "h3"), link("l7", "r2", "h4")],
      flows: [
        { id: "f1", src: "h1", dst: "h3", rate: 20, pattern: { type: "constant" } },
        { id: "f2", src: "h2", dst: "h4", rate: 10, pattern: { type: "schedule", interpolate: "step", points: [{ t: 0, rate: 10 }, { t: 100, rate: 40 }, { t: 200, rate: 10 }] } },
        { id: "f3", src: "h1", dst: "h4", rate: 15, pattern: { type: "onoff", on_mean: 5, off_mean: 5 } },
      ],
      events: [{ t: 150, target: "l3", action: "down" }, { t: 220, target: "l3", action: "up" }],
    },
  },
  {
    id: "campus",
    label: "Campus: core, access, server",
    scenario: {
      duration: 240,
      nodes: [
        router("core1", 400, 240, 300, 80), router("core2", 600, 240, 300, 80),
        router("acc1", 200, 420, 120), router("acc2", 500, 440, 120), router("acc3", 800, 420, 120),
        host("srv", 500, 70), host("lab1", 110, 560), host("lab2", 290, 560), host("dorm1", 430, 580), host("dorm2", 570, 580), host("lib1", 710, 560), host("lib2", 890, 560),
      ],
      links: [
        link("up1", "srv", "core1", 300, 0.001), link("up2", "srv", "core2", 300, 0.001), link("core", "core1", "core2", 300, 0.001),
        link("a1c1", "acc1", "core1", 120, 0.002), link("a2c1", "acc2", "core1", 120, 0.002), link("a2c2", "acc2", "core2", 120, 0.002), link("a3c2", "acc3", "core2", 120, 0.002),
        link("e1", "lab1", "acc1"), link("e2", "lab2", "acc1"), link("e3", "dorm1", "acc2"), link("e4", "dorm2", "acc2"), link("e5", "lib1", "acc3"), link("e6", "lib2", "acc3"),
      ],
      flows: [
        { id: "lab1", src: "lab1", dst: "srv", rate: 25, pattern: { type: "schedule", interpolate: "linear", points: [{ t: 0, rate: 5 }, { t: 120, rate: 45 }, { t: 240, rate: 5 }] } },
        { id: "lab2", src: "lab2", dst: "srv", rate: 20, pattern: { type: "constant" } },
        { id: "dorm", src: "dorm1", dst: "srv", rate: 40, pattern: { type: "onoff", on_mean: 3, off_mean: 4 } },
        { id: "dorm2", src: "dorm2", dst: "lib2", rate: 10, pattern: { type: "constant" } },
        { id: "lib", src: "lib1", dst: "srv", rate: 15, pattern: { type: "constant" } },
        { id: "reply", src: "srv", dst: "lab2", rate: 30, pattern: { type: "constant" } },
      ],
      events: [{ t: 90, target: "core1", action: "down" }, { t: 150, target: "core1", action: "up" }],
    },
  },
  {
    id: "ring",
    label: "Ring backbone with a cut",
    scenario: {
      duration: 300,
      nodes: [
        router("A", 500, 110), router("B", 760, 220), router("C", 760, 440), router("D", 500, 550), router("E", 240, 440), router("F", 240, 220),
        host("nyc", 500, 20), host("lon", 920, 330), host("tok", 500, 640), host("syd", 80, 330),
      ],
      links: [
        link("AB", "A", "B", 80, 0.02), link("BC", "B", "C", 80, 0.02), link("CD", "C", "D", 80, 0.02), link("DE", "D", "E", 80, 0.02), link("EF", "E", "F", 80, 0.02), link("FA", "F", "A", 80, 0.02),
        link("nycA", "nyc", "A", 200, 0.001), link("lonBC", "lon", "B", 200, 0.001), link("tokD", "tok", "D", 200, 0.001), link("sydE", "syd", "E", 200, 0.001),
      ],
      flows: [
        { id: "nyc-tok", src: "nyc", dst: "tok", rate: 30, pattern: { type: "constant" } },
        { id: "lon-syd", src: "lon", dst: "syd", rate: 25, pattern: { type: "constant" } },
        { id: "tok-lon", src: "tok", dst: "lon", rate: 15, pattern: { type: "onoff", on_mean: 8, off_mean: 4 } },
      ],
      events: [{ t: 100, target: "CD", action: "down" }, { t: 200, target: "CD", action: "up" }],
    },
  },
  {
    id: "isp",
    label: "Regional ISP: core mesh, data center, peering, failures",
    scenario: {
      duration: 300,
      nodes: [
        // Core: four routers in a ring with one diagonal.
        router("c1", 380, 250, 400, 100), router("c2", 620, 250, 400, 100), router("c3", 620, 420, 400, 100), router("c4", 380, 420, 400, 100),
        // Data center, upstream peering router, and four access routers.
        router("dc1", 500, 120, 350, 80), router("peer", 800, 335, 120, 30),
        router("a1", 190, 200, 150, 40), router("a2", 190, 470, 150, 40), router("a3", 430, 570, 150, 40), router("a4", 640, 570, 150, 40),
        // Servers in the data center, and the Internet beyond the peering link.
        host("web", 360, 40), host("video", 500, 30), host("cdn", 640, 40), host("backup", 780, 110), host("inet", 920, 335),
        // Customers behind the access routers.
        host("lab", 60, 130), host("office", 60, 270), host("dorm", 60, 410), host("cafe", 60, 540),
        host("home1", 360, 650), host("home2", 500, 650), host("iot", 600, 650), host("cam", 760, 640),
      ],
      links: [
        link("c1c2", "c1", "c2", 250, 0.004, 80), link("c2c3", "c2", "c3", 250, 0.004, 80), link("c3c4", "c3", "c4", 250, 0.004, 80),
        link("c4c1", "c4", "c1", 250, 0.004, 80), link("c1c3", "c1", "c3", 200, 0.006, 80),
        link("dc1c1", "dc1", "c1", 300, 0.001, 80), link("dc1c2", "dc1", "c2", 300, 0.001, 80),
        link("pc2", "peer", "c2", 60, 0.01, 40), link("pc3", "peer", "c3", 60, 0.01, 40),
        link("transit", "peer", "inet", 28, 0.02, 30), // the bottleneck: saturates during the flash crowd
        link("a1c1", "a1", "c1", 120, 0.002), link("a2c4", "a2", "c4", 120, 0.002), link("a1a2", "a1", "a2", 25, 0.008, 20),
        link("a3c4", "a3", "c4", 120, 0.002), link("a4c3", "a4", "c3", 120, 0.002), link("a3a4", "a3", "a4", 60, 0.008, 30),
        link("webl", "web", "dc1", 400, 0.0005), link("videol", "video", "dc1", 400, 0.0005), link("cdnl", "cdn", "dc1", 400, 0.0005),
        link("backupl", "backup", "dc1", 400, 0.0005),
        link("labl", "lab", "a1"), link("officel", "office", "a1"), link("dorml", "dorm", "a2"), link("cafel", "cafe", "a2"),
        link("home1l", "home1", "a3"), link("home2l", "home2", "a3"), link("iotl", "iot", "a4"), link("caml", "cam", "a4"),
      ],
      flows: [
        { id: "lab-web", src: "lab", dst: "web", rate: 12, pattern: { type: "constant" } },
        { id: "web-lab", src: "web", dst: "lab", rate: 10, pattern: { type: "constant" } },
        { id: "office-day", src: "office", dst: "web", rate: 18, pattern: { type: "schedule", interpolate: "linear", points: [{ t: 0, rate: 4 }, { t: 100, rate: 18 }, { t: 200, rate: 18 }, { t: 300, rate: 4 }] } },
        { id: "dorm-video", src: "dorm", dst: "video", rate: 20, pattern: { type: "onoff", on_mean: 6, off_mean: 4 } },
        { id: "video-dorm", src: "video", dst: "dorm", rate: 15, pattern: { type: "constant" } },
        { id: "flash-crowd", src: "home1", dst: "inet", rate: 30, pattern: { type: "schedule", interpolate: "step", points: [{ t: 0, rate: 5 }, { t: 120, rate: 30 }, { t: 180, rate: 5 }] } },
        { id: "office-inet", src: "office", dst: "inet", rate: 10, pattern: { type: "onoff", on_mean: 10, off_mean: 10 } },
        { id: "inet-home2", src: "inet", dst: "home2", rate: 10, pattern: { type: "constant" } },
        { id: "cafe-cdn", src: "cafe", dst: "cdn", rate: 8, pattern: { type: "onoff", on_mean: 3, off_mean: 6 } },
        { id: "iot-cdn", src: "iot", dst: "cdn", rate: 5, pattern: { type: "constant" } },
        { id: "cam-backup", src: "cam", dst: "backup", rate: 8, pattern: { type: "constant" } },
      ],
      events: [
        { t: 70, target: "a1c1", action: "down" }, { t: 130, target: "a1c1", action: "up" }, // west uplink cut: reroute over a1-a2
        { t: 150, target: "c2", action: "down" }, { t: 210, target: "c2", action: "up" }, // core router failure
        { t: 240, target: "a3c4", action: "down" }, { t: 270, target: "a3c4", action: "up" }, // south uplink cut: reroute over a3-a4
        { t: 255, target: "dc1c1", action: "down" }, { t: 285, target: "dc1c1", action: "up" }, // data-center uplink flap
      ],
    },
  },
  { id: "wan", label: "Three-site WAN (fast when split across nodes)", scenario: threeSiteWan() },
  { id: "backbone", label: "Large multi-region backbone (split runs)", scenario: generateRegionsScenario({ ...DEFAULT_REGION_OPTIONS, seed: 2026 }) },
];

/** The network the lab opens with when nothing is saved. */
export const DEFAULT_SAMPLE = "isp";

export function cloneScenario(sc: Scenario): Scenario {
  return JSON.parse(JSON.stringify(sc)) as Scenario;
}

// ---------------------------------------------------------------------------
// Live stream (netsim.py --stream)
// ---------------------------------------------------------------------------

export interface FlowLive { sent: number; delivered: number; dropped: number; mean_delay: number | null }

export type NetStreamEvent =
  | { type: "meta"; seed: number; speed: number; duration: number; start?: number; routes: Record<string, string[]> }
  | { type: "seek"; t: number; down: string[]; routes: Record<string, string[]>; links: Record<string, { util: number; queue: number }>; routers: Record<string, { util: number; queue: number }>; flows: Record<string, FlowLive> }
  | { type: "send"; t: number; pkt: number; flow: string; at: string }
  | { type: "hop"; t: number; pkt: number; flow: string; link: string; from: string; to: string }
  | { type: "deliver"; t: number; pkt: number; flow: string; delay: number }
  | { type: "drop"; t: number; pkt: number; flow: string; at: string; reason: string }
  | { type: "failure"; t: number; target: string; action: "down" | "up"; routes: Record<string, string[]> }
  | { type: "stats"; t: number; links: Record<string, { util: number; queue: number }>; routers: Record<string, { util: number; queue: number }>; flows: Record<string, FlowLive> }
  | { type: "done"; t: number; metrics: PDESMetrics }
  | { type: "error"; message: string };

export interface MovingPacket { pkt: number; flow: string; from: string; to: string; start: number }
export interface DropMark { at: string; reason: string; start: number }

export interface NetLiveState {
  meta: Extract<NetStreamEvent, { type: "meta" }> | null;
  clock: number;
  moving: MovingPacket[];
  drops: DropMark[];
  links: Record<string, { util: number; queue: number }>;
  routers: Record<string, { util: number; queue: number }>;
  flows: Record<string, FlowLive>;
  down: string[];
  routes: Record<string, string[]>;
  throughput: Array<{ t: number; v: number }>;
  feed: string[];
  done: boolean;
  /** The whole copy's results, once the node has finished it. */
  metrics: PDESMetrics | null;
  error: string | null;
}

export const initialLive: NetLiveState = {
  meta: null, clock: 0, moving: [], drops: [], links: {}, routers: {}, flows: {}, down: [], routes: {},
  throughput: [], feed: [], done: false, metrics: null, error: null,
};

export const HOP_MS = 450;
export const DROP_MS = 700;
const MAX_MOVING = 400;

const dropLabels: Record<string, string> = {
  link_buffer: "link buffer full", router_buffer: "router buffer full", link_down: "link down",
  router_down: "router down", no_route: "no route",
};

export function applyNetEvents(state: NetLiveState, events: NetStreamEvent[], now: number): NetLiveState {
  let s: NetLiveState = { ...state, moving: state.moving.filter((p) => now - p.start < HOP_MS), drops: state.drops.filter((d) => now - d.start < DROP_MS) };
  if (events.length === 0) return s.moving.length === state.moving.length && s.drops.length === state.drops.length ? state : s;
  const feed = [...s.feed];
  const log = (t: number, text: string) => feed.push(`${t.toFixed(2).padStart(8)}  ${text}`);
  for (const e of events) {
    switch (e.type) {
      case "meta":
        s = { ...initialLive, meta: e, routes: e.routes, clock: e.start ?? 0 };
        feed.length = 0;
        break;
      case "seek":
        s = { ...s, clock: e.t, down: e.down, routes: e.routes, links: e.links, routers: e.routers, flows: e.flows, throughput: [] };
        if (e.down.length) log(e.t, `jumped here · down: ${e.down.join(", ")}`);
        break;
      case "hop":
        s.moving.push({ pkt: e.pkt, flow: e.flow, from: e.from, to: e.to, start: now });
        s.clock = e.t;
        break;
      case "send":
      case "deliver":
        s.clock = e.t;
        break;
      case "drop":
        s.drops.push({ at: e.at, reason: e.reason, start: now });
        s.clock = e.t;
        break;
      case "failure": {
        s.down = e.action === "down" ? [...new Set([...s.down, e.target])] : s.down.filter((d) => d !== e.target);
        s.routes = e.routes;
        s.clock = e.t;
        const unreachable = Object.entries(e.routes).filter(([, path]) => path.length === 0).map(([f]) => f);
        log(e.t, `${e.target} ${e.action === "down" ? "FAILED" : "restored"} · routes recomputed${unreachable.length ? ` · no route for ${unreachable.join(", ")}` : ""}`);
        break;
      }
      case "stats": {
        const prev = s.flows;
        const delivered = Object.values(e.flows).reduce((sum, f) => sum + f.delivered, 0);
        const prevDelivered = Object.values(prev).reduce((sum, f) => sum + f.delivered, 0);
        const dt = e.t - s.clock || (s.meta ? s.meta.speed * 0.25 : 1);
        const lastT = s.throughput.length ? s.throughput[s.throughput.length - 1].t : 0;
        s.throughput = [...s.throughput, { t: e.t, v: Math.max(0, (delivered - prevDelivered) / Math.max(1e-9, e.t - lastT || dt)) }];
        for (const [fid, f] of Object.entries(e.flows)) {
          const before = prev[fid];
          if (before && f.dropped > before.dropped) log(e.t, `${fid}: ${f.dropped - before.dropped} dropped`);
        }
        s.links = e.links;
        s.routers = e.routers;
        s.flows = e.flows;
        s.clock = e.t;
        break;
      }
      case "done":
        s.done = true;
        s.metrics = e.metrics;
        s.clock = e.t;
        log(e.t, "run finished");
        break;
      case "error":
        s.error = e.message;
        s.done = true;
        break;
    }
  }
  if (s.moving.length > MAX_MOVING) s.moving = s.moving.slice(-MAX_MOVING);
  s.feed = feed.slice(-14);
  return s;
}

export function dropLabel(reason: string): string {
  return dropLabels[reason] ?? reason;
}

/**
 * Why a node cannot play this scenario back, or null when it can. Playback
 * runs one copy on one node in real time, so it takes only networks within
 * the one-node limits. Within them a usable speed always exists: offered
 * packets (peak x duration) are capped, so the packet-rate cap never forces a
 * speed too slow to finish within the node's hour of real time.
 */
export function playbackBlocker(sc: Scenario): string | null {
  if (checkScenario(sc).length === 0) return null;
  return `This network is larger than one node can play back (at most ${LIMITS.nodes} hosts and routers, ${LIMITS.links} links and ${LIMITS.flows} flows). Its results come from the averaged or split run; replay a smaller network to watch packets move.`;
}

/** Playback speeds the live view can draw for this scenario (peak packets/s x speed <= limit). */
export function playbackSpeeds(sc: Scenario): number[] {
  const peak = sc.flows.reduce((sum, f) => sum + peakRate(f), 0);
  const max = peak > 0 ? LIMITS.streamRate / peak : 20;
  // The node refuses playback longer than an hour of real time.
  const min = sc.duration / LIMITS.streamWallSeconds;
  const options = [0.25, 0.5, 1, 2, 5, 10, 20].filter((v) => v <= max + 1e-9 && v >= min - 1e-9);
  return options.length ? options : [Math.floor(max * 100) / 100];
}
