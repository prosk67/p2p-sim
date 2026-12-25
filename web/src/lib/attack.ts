// Attack campaigns as the GUI sees them: the scenarios, the map layout, and the
// samples a node simulates (sim/attacksim.py).
//
// The browser computes no campaign itself. Every number on the page arrives
// from a node, live (/api/attackstream) or in a stored run's report. The map
// groups thousands of real hosts into a few dozen tokens.

export type AttackKind = "ddos" | "synflood" | "worm" | "exfil";

export type NodeRole = "target" | "service" | "endpoint" | "edge" | "bot";

export type TargetState = "secure" | "degraded" | "critical" | "offline";

export interface AttackPhase {
  id: string;
  label: string;
  /** Start of the phase as a fraction of the campaign. */
  at: number;
  /** A phase of the defenders: it moves with the detection time. */
  response?: boolean;
}

export interface AttackScenario {
  id: AttackKind;
  label: string;
  codename: string;
  tagline: string;
  description: string;
  severity: "high" | "critical" | "stealth";
  unit: string;
  scaleLabel: string;
  capacityLabel: string;
  attackLabel: string;
  impactLabel: string;
  impactUnit: string;
  /** What a sample's `blocked` share measures. */
  blockedLabel: string;
  accent: string;
  defaultScale: number;
  defaultIntensity: number;
  defaultCapacity: number;
  /** When the defenders react, as a fraction of the campaign. Same values as DETECT in attacksim.py. */
  defaultDetect: number;
  phases: AttackPhase[];
}

export const ATTACK_ORDER: AttackKind[] = ["ddos", "synflood", "worm", "exfil"];

export const ATTACK_SCENARIOS: Record<AttackKind, AttackScenario> = {
  ddos: {
    id: "ddos",
    label: "Volumetric DDoS",
    codename: "OP. FLOODGATE",
    tagline: "A botnet flood against the public data core.",
    description:
      "A rented botnet concentrates garbage traffic on the internet edge. Links saturate, queues overflow, and legitimate requests time out while operators race to engage scrubbing.",
    severity: "critical",
    unit: "Gbps",
    scaleLabel: "Botnet size",
    capacityLabel: "Edge capacity",
    attackLabel: "Flood volume",
    impactLabel: "Packet loss",
    impactUnit: "%",
    blockedLabel: "Traffic blocked",
    accent: "#ff5a4e",
    defaultScale: 48_000,
    defaultIntensity: 5,
    defaultCapacity: 40,
    defaultDetect: 0.58,
    phases: [
      { id: "recon", label: "Reconnaissance", at: 0 },
      { id: "arming", label: "Botnet arming", at: 0.1 },
      { id: "flood", label: "Volumetric flood", at: 0.2 },
      { id: "detect", label: "Detection", at: 0.58, response: true },
      { id: "scrub", label: "Scrubbing", at: 0.7, response: true },
      { id: "recover", label: "Recovery", at: 0.86 },
    ],
  },
  synflood: {
    id: "synflood",
    label: "SYN flood",
    codename: "OP. HANDSHAKE",
    tagline: "Connection-table exhaustion at the API tier.",
    description:
      "A proxy swarm opens half-finished TCP handshakes through the edge. The API tier exhausts its connection table, legitimate clients are refused, and SYN cookies become the last line of defence.",
    severity: "high",
    unit: "Mpps",
    scaleLabel: "Proxy swarm",
    capacityLabel: "Handshake capacity",
    attackLabel: "SYN rate",
    impactLabel: "Dropped connections",
    impactUnit: "%",
    blockedLabel: "Traffic blocked",
    accent: "#ffb454",
    defaultScale: 32_000,
    defaultIntensity: 5,
    defaultCapacity: 8,
    defaultDetect: 0.55,
    phases: [
      { id: "recon", label: "Reconnaissance", at: 0 },
      { id: "swarm", label: "Proxy swarm", at: 0.12 },
      { id: "flood", label: "Connection flood", at: 0.22 },
      { id: "detect", label: "Detection", at: 0.55, response: true },
      { id: "limit", label: "Rate limiting", at: 0.66, response: true },
      { id: "recover", label: "Recovery", at: 0.84 },
    ],
  },
  worm: {
    id: "worm",
    label: "Ransomware worm",
    codename: "OP. RED THREAD",
    tagline: "Self-propagating lateral movement across the estate.",
    description:
      "A worm enters through a workstation and spreads over SMB and stolen credentials. It reaches the domain controller, encrypts file shares, and forces isolation of whole VLANs. An isolated host serves nobody until it comes back rebuilt.",
    severity: "critical",
    unit: "hosts/s",
    scaleLabel: "Exposed hosts",
    capacityLabel: "Containment rate",
    attackLabel: "New infections / s",
    impactLabel: "Hosts encrypted",
    impactUnit: "%",
    blockedLabel: "Hosts isolated",
    accent: "#ff4fa3",
    defaultScale: 12_000,
    defaultIntensity: 5,
    defaultCapacity: 260,
    defaultDetect: 0.64,
    phases: [
      { id: "access", label: "Initial access", at: 0 },
      { id: "foothold", label: "Foothold", at: 0.1 },
      { id: "lateral", label: "Lateral movement", at: 0.22 },
      { id: "escalate", label: "Domain escalation", at: 0.5 },
      { id: "contain", label: "Containment", at: 0.64, response: true },
      { id: "recover", label: "Recovery", at: 0.86, response: true },
    ],
  },
  exfil: {
    id: "exfil",
    label: "Data exfiltration",
    codename: "OP. SILENT EGRESS",
    tagline: "Low-and-slow theft through an inspected egress.",
    description:
      "An intruder stages records in the file service and smuggles them out through a regional peering link. Volume stays under most alert thresholds, so the damage is measured in gigabytes rather than downtime.",
    severity: "stealth",
    unit: "Gbps",
    scaleLabel: "Exposed hosts",
    capacityLabel: "Egress bandwidth",
    attackLabel: "Exfil rate",
    impactLabel: "Data exfiltrated",
    impactUnit: "GB",
    blockedLabel: "Uploads blocked",
    accent: "#57d5ff",
    defaultScale: 9_000,
    defaultIntensity: 5,
    defaultCapacity: 2.5,
    defaultDetect: 0.7,
    phases: [
      { id: "access", label: "Foothold", at: 0 },
      { id: "discover", label: "Discovery", at: 0.12 },
      { id: "collect", label: "Collection", at: 0.28 },
      { id: "exfil", label: "Exfiltration", at: 0.42 },
      { id: "detect", label: "Detection", at: 0.7, response: true },
      { id: "block", label: "Blocked", at: 0.84, response: true },
    ],
  },
};

export function getScenario(kind: AttackKind): AttackScenario {
  return ATTACK_SCENARIOS[kind];
}

/** The scenario with the defenders' phases moved to the campaign's detection time. */
function scenarioFor(config: Pick<AttackConfig, "kind" | "detect">): AttackScenario {
  const scenario = getScenario(config.kind);
  const shift = config.detect - scenario.defaultDetect;
  if (shift === 0) return scenario;
  const phases = scenario.phases
    .map((phase) => (phase.response ? { ...phase, at: Math.round((phase.at + shift) * 1000) / 1000 } : phase))
    .sort((a, b) => a.at - b.at);
  return { ...scenario, phases };
}

// ---------------------------------------------------------------------------
// Topology
// ---------------------------------------------------------------------------

export const VIEW_W = 1000;
export const VIEW_H = 620;
export const MAP_CENTER = { x: 500, y: 310 };

export interface AttackNode {
  id: string;
  label: string;
  role: NodeRole;
  x: number;
  y: number;
  /** Hosts represented by this token (a cluster of bots, a subnet, a service). */
  units: number;
  region: string;
  group: string;
}

export interface AttackLink {
  id: string;
  a: string;
  b: string;
  kind: "backbone" | "service" | "access" | "peer" | "lateral";
}

export interface AttackPath {
  id: string;
  /** Two or three consecutive nodes; the path is drawn as one continuous curve. */
  nodes: string[];
  weight: number;
}

export interface AttackTopology {
  nodes: AttackNode[];
  links: AttackLink[];
}

export interface AttackConfig {
  kind: AttackKind;
  seed: number;
  duration: number;
  scale: number;
  intensity: number;
  capacity: number;
  defense: number;
  /** When the defenders react, as a fraction of the campaign. */
  detect: number;
}

export const DEFAULT_DURATION = 300;
/** Detection times that keep every phase inside the campaign and in a sensible order. */
export const MIN_DETECT = 0.29;
export const MAX_DETECT = 0.72;
export const SAMPLE_STEP = 0.5;
export const MIN_SCALE = 500;
export const MAX_SCALE = 200_000;

export function normalizeConfig(raw: Partial<AttackConfig> & { kind: AttackKind }): AttackConfig {
  const scenario = getScenario(raw.kind);
  const finite = (value: number | undefined, fallback: number) =>
    value !== undefined && Number.isFinite(value) ? value : fallback;
  return {
    kind: raw.kind,
    seed: Number.isSafeInteger(raw.seed) && (raw.seed ?? -1) >= 0 ? raw.seed! : 2026,
    duration: Math.max(30, Math.min(900, Math.round(finite(raw.duration, DEFAULT_DURATION)))),
    scale: Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(finite(raw.scale, scenario.defaultScale)))),
    intensity: Math.max(1, Math.min(10, finite(raw.intensity, scenario.defaultIntensity))),
    capacity: Math.max(0.05, Math.min(scenario.defaultCapacity * 8, finite(raw.capacity, scenario.defaultCapacity))),
    defense: Math.max(0, Math.min(100, finite(raw.defense, 60))),
    detect: Math.max(MIN_DETECT, Math.min(MAX_DETECT, finite(raw.detect, scenario.defaultDetect))),
  };
}

/** The seed that will run for what was typed: whole, and small enough for a number to hold exactly. */
export function typedSeed(text: string): number {
  return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.round(Number(text) || 0)));
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

const SERVICE_DEFS = [
  { id: "api", label: "API" },
  { id: "auth", label: "AUTH" },
  { id: "db", label: "DB" },
  { id: "files", label: "FILES" },
  { id: "mail", label: "MAIL" },
  { id: "dns", label: "DNS" },
] as const;

const EDGE_DEFS = [
  { id: "edge-na", label: "EDGE NA", region: "North America", angle: Math.PI },
  { id: "edge-eu", label: "EDGE EU", region: "Europe", angle: -Math.PI / 2 },
  { id: "edge-apac", label: "EDGE APAC", region: "Asia-Pacific", angle: 0 },
] as const;

const BOT_GROUPS = [
  { id: "na", region: "North America", edge: "edge-na", angle: Math.PI },
  { id: "eu", region: "Europe", edge: "edge-eu", angle: -Math.PI / 2 },
  { id: "apac", region: "Asia-Pacific", edge: "edge-apac", angle: 0 },
] as const;

const BOTS_PER_GROUP = 7;

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

export function buildTopology(seed: number, scale: number): AttackTopology {
  const random = mulberry32(seed + 0x9e3779b9);
  const jitter = (amount: number) => (random() - 0.5) * amount;
  const nodes: AttackNode[] = [];
  const links: AttackLink[] = [];
  let linkIndex = 0;
  const link = (a: string, b: string, kind: AttackLink["kind"]) => {
    links.push({ id: `l${++linkIndex}`, a, b, kind });
  };

  nodes.push({
    id: "dc",
    label: "DC-CORE",
    role: "target",
    x: MAP_CENTER.x,
    y: MAP_CENTER.y,
    units: 1,
    region: "HQ",
    group: "core",
  });

  SERVICE_DEFS.forEach((service, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI) / 3;
    const radius = 96;
    nodes.push({
      id: service.id,
      label: service.label,
      role: "service",
      x: round(MAP_CENTER.x + Math.cos(angle) * radius),
      y: round(MAP_CENTER.y + Math.sin(angle) * radius),
      units: 1,
      region: "HQ",
      group: "service",
    });
    link("dc", service.id, "service");
  });

  EDGE_DEFS.forEach((edge) => {
    const rx = 340;
    const ry = 210;
    nodes.push({
      id: edge.id,
      label: edge.label,
      role: "edge",
      x: round(MAP_CENTER.x + Math.cos(edge.angle) * rx),
      y: round(MAP_CENTER.y + Math.sin(edge.angle) * ry),
      units: 1,
      region: edge.region,
      group: "edge",
    });
    link("dc", edge.id, "backbone");
  });
  link("edge-na", "edge-eu", "backbone");
  link("edge-eu", "edge-apac", "backbone");
  link("edge-apac", "edge-na", "backbone");

  for (let index = 0; index < 6; index += 1) {
    const angle = (60 + index * 12) * (Math.PI / 180);
    nodes.push({
      id: `ws${index + 1}`,
      label: `WS-0${index + 1}`,
      role: "endpoint",
      x: round(MAP_CENTER.x + Math.cos(angle) * 195 + jitter(5)),
      y: round(MAP_CENTER.y + Math.sin(angle) * 195 + jitter(5)),
      units: Math.max(1, Math.round(scale / 6)),
      region: "HQ",
      group: "endpoint",
    });
  }
  for (let index = 1; index <= 6; index += 1) {
    link("dc", `ws${index}`, "access");
    link(`ws${index}`, `ws${(index % 6) + 1}`, "lateral");
  }

  let botIndex = 0;
  for (const group of BOT_GROUPS) {
    for (let index = 0; index < BOTS_PER_GROUP; index += 1) {
      botIndex += 1;
      const spread = 0.95;
      const angle = group.angle + (index - (BOTS_PER_GROUP - 1) / 2) * (spread / (BOTS_PER_GROUP - 1));
      const rx = 358 + jitter(14);
      const ry = 246 + jitter(12);
      const id = `bot-${group.id}-${index + 1}`;
      nodes.push({
        id,
        label: `${group.id.toUpperCase()}-${String(index + 1).padStart(2, "0")}`,
        role: "bot",
        x: round(MAP_CENTER.x + Math.cos(angle) * rx),
        y: round(MAP_CENTER.y + Math.sin(angle) * ry),
        units: Math.max(1, Math.round(scale / (BOTS_PER_GROUP * 3))),
        region: group.region,
        group: group.id,
      });
      link(group.edge, id, "peer");
    }
  }

  return { nodes, links };
}

/** Paths for every attack kind, in ATTACK_ORDER. */
export function buildAttackPaths(nodes: AttackNode[], links: AttackLink[]): [AttackPath[], AttackPath[], AttackPath[], AttackPath[]] {
  const bots = nodes.filter((node) => node.role === "bot");
  const endpoints = nodes.filter((node) => node.role === "endpoint");
  const services = nodes.filter((node) => node.role === "service");
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const edgeForGroup = new Map<string, string>();
  for (const link of links) {
    if (link.kind !== "peer") continue;
    const a = nodeById.get(link.a);
    const b = nodeById.get(link.b);
    if (a?.role === "bot" && b?.role === "edge") edgeForGroup.set(a.group, b.id);
    else if (b?.role === "bot" && a?.role === "edge") edgeForGroup.set(b.group, a.id);
  }

  const botPaths = (sink: string): AttackPath[] =>
    bots.map((bot, index) => ({
      id: `attack-${sink}-${index}`,
      nodes: [bot.id, edgeForGroup.get(bot.group) ?? "edge-na", sink],
      weight: 1 / bots.length,
    }));

  const nearestService = (endpoint: AttackNode): AttackNode =>
    services.reduce((best, service) => {
      const distance = (endpoint.x - service.x) ** 2 + (endpoint.y - service.y) ** 2;
      const bestDistance = (endpoint.x - best.x) ** 2 + (endpoint.y - best.y) ** 2;
      return distance < bestDistance ? service : best;
    }, services[0]);

  const wormPaths = endpoints.map((endpoint, index) => ({
    id: `worm-${index}`,
    nodes: [endpoint.id, nearestService(endpoint).id, "dc"],
    weight: 1 / endpoints.length,
  }));

  const exfilPaths: AttackPath[] = [
    ...endpoints.map((endpoint, index) => ({
      id: `collect-${index}`,
      nodes: [endpoint.id, "files"],
      weight: 0.35 / endpoints.length,
    })),
    ...bots
      .filter((bot) => bot.group === "apac")
      .map((bot, index) => ({
        id: `egress-${index}`,
        nodes: ["files", "edge-apac", bot.id],
        weight: 0.65 / bots.filter((item) => item.group === "apac").length,
      })),
  ];

  return [botPaths("dc"), botPaths("api"), wormPaths, exfilPaths];
}

// ---------------------------------------------------------------------------
// Campaign model
// ---------------------------------------------------------------------------

export interface NodeState {
  /** 0..1+ (1 ≈ at capacity). */
  load: number;
  /** 0..1 fraction of the token's hosts that are compromised. */
  compromise: number;
}

export interface AttackSample {
  t: number;
  phase: string;
  threat: number;
  attackLoad: number;
  legitLoad: number;
  capacity: number;
  loadRatio: number;
  /** Scenario-specific impact value (loss %, encrypted % or exfiltrated GB). */
  impact: number;
  /** 0..100 representation of impact, for charts. */
  impactPct: number;
  latencyMs: number;
  availability: number;
  compromised: number;
  botsActive: number;
  /** Share stopped over the last two seconds, or longer in a slow exfiltration; for a worm, hosts isolated so far. */
  blocked: number;
  /** The same share since the start. Older stored runs have none. */
  blockedTotal?: number;
  targetState: TargetState;
  nodes: Record<string, NodeState>;
  /** Events simulated since the start, and what assets reported since the last sample. Older stored runs have neither. */
  events?: number;
  log?: Array<{ t: number; level: AttackEvent["level"]; node: string; text: string }>;
}

export interface AttackEvent {
  t: number;
  level: "info" | "warn" | "critical" | "success";
  text: string;
}

export interface AttackSummary {
  peakThreat: number;
  peakLoadRatio: number;
  peakImpact: number;
  peakCompromised: number;
  timeAboveCapacity: number;
  recoverySeconds: number | null;
  exfiltratedGb: number;
  blockedPct: number;
}

export interface AttackRun {
  config: AttackConfig;
  scenario: AttackScenario;
  topology: AttackTopology;
  paths: AttackPath[];
  samples: AttackSample[];
  events: AttackEvent[];
  summary: AttackSummary;
  step: number;
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
// Wire scenario sent to the node's attack planner/worker. Presentation-only
// fields (labels, colours) stay in the browser; the Python model only needs the
// campaign inputs and the topology tokens.
export interface AttackNodeSpec {
  id: string;
  index: number;
  role: NodeRole;
  units: number;
}

export interface AttackPhaseSpec {
  id: string;
  at: number;
}

export interface AttackScenarioWire {
  kind: AttackKind;
  duration: number;
  step: number;
  seed: number;
  scale: number;
  intensity: number;
  capacity: number;
  defense: number;
  /** Runs stored before this was a setting have none: they used the default. */
  detect?: number;
  phases: AttackPhaseSpec[];
  nodes: AttackNodeSpec[];
}

/** What the simulated events add up to. Older stored runs have none. */
export interface AttackTotals {
  events: number;
  attack_sent: number;
  attack_blocked: number;
  legit_sent: number;
  legit_served: number;
  legit_failed: number;
  infections: number;
  /** Real workstations that fell, rebuilt or not. Older stored runs have none. */
  workstations_infected?: number;
}

/** Metrics returned by attacksim.py (single worker or merged PDES). */
export interface AttackMetrics {
  kind: AttackKind;
  duration: number;
  step: number;
  /** What the figures mean (REVISION in attacksim.py). Older stored runs have none. */
  revision?: number;
  samples: AttackSample[];
  summary: AttackSummary;
  totals?: AttackTotals;
}

/** A stored exfiltration without a revision left the uploads that a full egress dropped out of its load. */
export function understatesLoad(metrics: AttackMetrics): boolean {
  return metrics.kind === "exfil" && metrics.revision === undefined && metrics.totals !== undefined
    && metrics.samples.some((sample) => sample.availability < 100);
}

export function buildAttackScenario(config: AttackConfig): AttackScenarioWire {
  const scenario = scenarioFor(config);
  const topology = buildTopology(config.seed, config.scale);
  return {
    kind: config.kind,
    duration: config.duration,
    step: SAMPLE_STEP,
    seed: config.seed,
    scale: config.scale,
    intensity: config.intensity,
    capacity: config.capacity,
    defense: config.defense,
    detect: config.detect,
    phases: scenario.phases.map((phase) => ({ id: phase.id, at: phase.at })),
    nodes: topology.nodes.map((node, index) => ({
      id: node.id,
      index,
      role: node.role,
      units: node.units,
    })),
  };
}

/** The state of the estate before anything has happened. */
export function idleSample(config: AttackConfig): AttackSample {
  return {
    t: 0, phase: getScenario(config.kind).phases[0].id, threat: 0, attackLoad: 0, legitLoad: 0,
    capacity: config.capacity, loadRatio: 0, impact: 0, impactPct: 0, latencyMs: Number.NaN, availability: 100,
    compromised: 0, botsActive: 0, blocked: 0, targetState: "secure", nodes: {},
  };
}

/** What the page draws for the samples received so far; summary is the node's own once it has finished. */
export function attackRun(config: AttackConfig, samples: AttackSample[], step: number, summary: AttackSummary | null): AttackRun {
  const scenario = scenarioFor(config);
  const topology = buildTopology(config.seed, config.scale);
  return {
    config,
    scenario,
    topology,
    paths: buildAttackPaths(topology.nodes, topology.links)[ATTACK_ORDER.indexOf(config.kind)],
    samples,
    events: buildEvents(samples, scenario, config, topology.nodes, summary !== null),
    // Older nodes stored other rules for these two, so they are always worked out from the samples.
    summary: summary
      ? { ...summary, recoverySeconds: recovery(samples, config.duration).seconds, timeAboveCapacity: timeAboveCapacity(samples) }
      : summarize(samples, config),
    step,
  };
}

export function attackRunFromMetrics(config: AttackConfig, metrics: AttackMetrics): AttackRun {
  return attackRun(config, metrics.samples, metrics.step, metrics.summary);
}

/**
 * The worst moment: the highest threat. A heavy flood holds the threat index at
 * its limit of 100 for a while; the heaviest load then decides. Same rule as
 * worst_index in attacksim.py.
 */
export function worstSample(samples: AttackSample[]): AttackSample | null {
  let worst: AttackSample | null = null;
  for (const sample of samples) {
    if (!worst || sample.threat > worst.threat || (sample.threat === worst.threat && sample.loadRatio > worst.loadRatio)) worst = sample;
  }
  return worst;
}

const serviceUp = (sample: AttackSample) => sample.loadRatio < 0.95 && sample.availability > 99;

/** Service must stay up for this fraction of the campaign to count as recovered; SETTLE in attacksim.py. */
const SETTLE = 0.05;

/**
 * From the worst moment without service until service is back for good (`at`):
 * up in every later sample, for at least SETTLE of the campaign. 0 when
 * service never failed; null when it has not settled. Same rule as
 * recovery_seconds in attacksim.py.
 */
function recovery(samples: AttackSample[], duration: number): { seconds: number | null; at: number | null } {
  const down = samples.filter((sample) => !serviceUp(sample));
  const worst = worstSample(down);
  if (!worst) return { seconds: samples.length ? 0 : null, at: null };
  const back = samples[samples.lastIndexOf(down[down.length - 1]) + 1];
  if (!back || samples[samples.length - 1].t - back.t < SETTLE * duration) return { seconds: null, at: null };
  return { seconds: back.t - worst.t, at: back.t };
}

/** How long the samples were over capacity. The last interval may be shorter than a step. */
function timeAboveCapacity(samples: AttackSample[]): number {
  return samples.reduce((sum, sample, index) => sum + (index && sample.loadRatio > 1 ? sample.t - samples[index - 1].t : 0), 0);
}

/** Recovery in words. 0 means service never failed, as in a quiet theft, so nothing recovered. */
export function recoveryText(seconds: number | null, format: (seconds: number) => string): string {
  if (seconds === null) return "Not reached";
  return seconds === 0 ? "Service was up" : format(seconds);
}

/**
 * Real workstations that fell, servers not included; null for a flood, which
 * infects none. totals.infections counts simulated hosts, each of which may
 * stand for several real ones.
 */
export function workstationsInfected(metrics: AttackMetrics): number | null {
  if (metrics.kind !== "worm" && metrics.kind !== "exfil") return null;
  // Before hosts could be rebuilt, the peak was everyone who fell.
  return metrics.totals?.workstations_infected ?? Math.round(metrics.summary.peakCompromised);
}

/** The summary of an unfinished campaign, as attacksim.py computes it at the end. */
function summarize(samples: AttackSample[], { kind, duration }: AttackConfig): AttackSummary {
  const worst = worstSample(samples);
  const result: AttackSummary = {
    peakThreat: 0, peakLoadRatio: 0, peakImpact: 0, peakCompromised: 0,
    timeAboveCapacity: timeAboveCapacity(samples), recoverySeconds: recovery(samples, duration).seconds, exfiltratedGb: 0, blockedPct: 0,
  };
  for (const sample of samples) {
    result.peakLoadRatio = Math.max(result.peakLoadRatio, sample.loadRatio);
    result.peakImpact = Math.max(result.peakImpact, sample.impact);
    result.peakCompromised = Math.max(result.peakCompromised, sample.compromised);
    result.blockedPct = sample.blockedTotal ?? Math.max(result.blockedPct, sample.blocked);
  }
  if (!worst) return result;
  result.peakThreat = worst.threat;
  if (kind === "exfil") result.exfiltratedGb = samples[samples.length - 1].impact;
  return result;
}

/** The campaign log: what the simulated assets reported, plus the moments the samples cross a limit. */
function buildEvents(samples: AttackSample[], scenario: AttackScenario, config: AttackConfig, nodes: AttackNode[], finished: boolean): AttackEvent[] {
  if (samples.length === 0) return [];
  const labels = new Map(nodes.map((node) => [node.id, node.label]));
  const events: AttackEvent[] = [{
    t: 0, level: "info",
    text: `${scenario.codename}: ${compact(config.scale)} ${config.kind === "worm" || config.kind === "exfil" ? "exposed hosts" : "bots"}`,
  }];
  for (const sample of samples) {
    for (const entry of sample.log ?? []) {
      events.push({ t: Math.round(entry.t * 10) / 10, level: entry.level, text: `${labels.get(entry.node) ?? entry.node}: ${entry.text}` });
    }
  }
  const firstOver = samples.find((sample) => sample.loadRatio > 1);
  if (firstOver) events.push({ t: firstOver.t, level: "critical", text: `Capacity exceeded: ${firstOver.loadRatio.toFixed(2)}× the limit` });
  // The peak and the recovery are only known once the whole campaign has run.
  const peak = finished ? worstSample(samples) : null;
  if (peak) {
    if (peak.threat > 0) events.push({ t: peak.t, level: "critical", text: `Worst moment: threat index ${peak.threat.toFixed(0)}` });
    const { at } = recovery(samples, config.duration);
    if (at !== null) events.push({ t: at, level: "success", text: "Service restored: availability above 99%" });
  }
  return events.sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------------------
// Live stream (attacksim.py --stream)
// ---------------------------------------------------------------------------

export type AttackStreamEvent =
  | { type: "meta"; seed: number; speed: number; duration: number; step: number; start: number }
  | { type: "sample"; sample: AttackSample }
  | { type: "done"; t: number; summary: AttackSummary; totals: AttackTotals }
  | { type: "error"; message: string };

export interface AttackLive {
  samples: AttackSample[];
  step: number;
  /** Simulated time the current stream has reached. */
  frontier: number;
  /** Set once the node has simulated the whole campaign. */
  summary: AttackSummary | null;
  error: string | null;
}

export const initialAttackLive: AttackLive = { samples: [], step: SAMPLE_STEP, frontier: 0, summary: null, error: null };

/**
 * Adds streamed events. Resuming or seeking opens a new stream of the same
 * seed, which sends the samples from the start again; those already here are
 * the same, so only newer ones are added.
 */
export function applyAttackEvents(state: AttackLive, events: AttackStreamEvent[]): AttackLive {
  if (events.length === 0) return state;
  const next: AttackLive = { ...state, samples: [...state.samples] };
  for (const event of events) {
    switch (event.type) {
      case "meta":
        next.step = event.step;
        next.frontier = event.start;
        next.error = null;
        break;
      case "sample": {
        const last = next.samples[next.samples.length - 1];
        if (!last || event.sample.t > last.t) next.samples.push(event.sample);
        next.frontier = Math.max(next.frontier, event.sample.t);
        break;
      }
      case "done":
        next.summary = event.summary;
        break;
      case "error":
        next.error = event.message;
        break;
    }
  }
  return next;
}

/** The theft drawn as 100% on the impact chart; `impact / 75` in attacksim.py. */
export const FULL_THEFT_GB = 75;

/** What to show until a new stream answers: its frontier is where it will start, not how far the old one got. */
export function resumeAt(state: AttackLive, start: number): AttackLive {
  return { ...state, frontier: start, error: null };
}

/** Glides the shown time towards the simulated one, never past it and never far behind. */
export function followClock(clock: number, frontier: number, step: number, advance: number): number {
  return Math.min(frontier, Math.max(clock + advance, frontier - 2 * step));
}

export function sampleIndexAt(run: Pick<AttackRun, "samples" | "step">, time: number): number {
  return clamp(Math.round(time / run.step), 0, run.samples.length - 1);
}

export function sampleAt(run: AttackRun, time: number): AttackSample {
  if (run.samples.length === 0) return idleSample(run.config);
  return run.samples[sampleIndexAt(run, time)];
}

export function phaseFor(scenario: AttackScenario, u: number): AttackPhase {
  let current = scenario.phases[0];
  for (const phase of scenario.phases) if (u >= phase.at) current = phase;
  return current;
}

export function phaseIndex(scenario: AttackScenario, phaseId: string): number {
  return Math.max(0, scenario.phases.findIndex((phase) => phase.id === phaseId));
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export function compact(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return "--";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(digits)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(digits)}M`;
  if (abs >= 10_000) return `${(value / 1_000).toFixed(digits)}K`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(digits)}K`;
  if (abs >= 100) return value.toFixed(0);
  return value.toFixed(digits);
}

export function percent(value: number, digits = 0): string {
  return `${clamp(value, 0, 100).toFixed(digits)}%`;
}
