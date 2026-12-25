import { describe, expect, it } from "vitest";
import {
  ATTACK_ORDER, ATTACK_SCENARIOS, SAMPLE_STEP, VIEW_H, VIEW_W, applyAttackEvents, attackRun,
  attackRunFromMetrics, buildAttackPaths, buildAttackScenario, buildTopology, compact, followClock, getScenario, workstationsInfected,
  initialAttackLive, normalizeConfig, percent, phaseFor, recoveryText, resumeAt, sampleAt, typedSeed, understatesLoad, worstSample,
  type AttackKind, type AttackMetrics, type AttackSample, type AttackStreamEvent, type AttackSummary,
} from "./attack";

const config = normalizeConfig({ kind: "ddos", seed: 7, duration: 30 });

const sample = (t: number, more: Partial<AttackSample> = {}): AttackSample => ({
  t, phase: "flood", threat: 0, attackLoad: 0, legitLoad: 10, capacity: 40, loadRatio: 0.2, impact: 0, impactPct: 0,
  latencyMs: 20, availability: 100, compromised: 0, botsActive: 0, blocked: 0, targetState: "secure", nodes: {}, events: t * 100, log: [], ...more,
});

/** A short flood: over capacity from 1.0 s, worst at 1.5 s, recovered at 2.5 s. */
const FLOOD = [
  sample(0), sample(0.5),
  sample(1, { loadRatio: 1.4, threat: 60, impact: 20, blocked: 10, log: [{ t: 0.93, level: "critical", node: "dc", text: "queue is full; traffic is being dropped" }] }),
  sample(1.5, { loadRatio: 2.1, threat: 90, impact: 70, availability: 30, blocked: 40 }),
  sample(2, { loadRatio: 0.9, threat: 40, availability: 80, blocked: 80 }),
  ...[2.5, 3, 3.5, 4].map((t) => sample(t, { loadRatio: 0.3, threat: 5, blocked: 80 })),
];

const SUMMARY: AttackSummary = {
  peakThreat: 90, peakLoadRatio: 2.1, peakImpact: 70, peakCompromised: 0,
  timeAboveCapacity: 1, recoverySeconds: 1, exfiltratedGb: 0, blockedPct: 80,
};

const meta = (start = 0): AttackStreamEvent => ({ type: "meta", seed: 7, speed: 4, duration: 30, step: 0.5, start });
const samplesOf = (samples: AttackSample[]): AttackStreamEvent[] => samples.map((item) => ({ type: "sample", sample: item }));
const done: AttackStreamEvent = {
  type: "done", t: 30, summary: SUMMARY,
  totals: { events: 3000, attack_sent: 0, attack_blocked: 0, legit_sent: 0, legit_served: 0, legit_failed: 0, infections: 0 },
};

describe("normalizeConfig", () => {
  it("clamps every input into the supported range", () => {
    const loose = normalizeConfig({ kind: "ddos", seed: -1, duration: 5, scale: 1, intensity: 99, capacity: 1_000, defense: 400 });
    expect(loose.seed).toBe(2026);
    expect(loose.duration).toBe(30);
    expect(loose.scale).toBe(500);
    expect(loose.intensity).toBe(10);
    expect(loose.capacity).toBe(ATTACK_SCENARIOS.ddos.defaultCapacity * 8);
    expect(loose.defense).toBe(100);

    const negative = normalizeConfig({ kind: "worm", duration: -20, scale: -1, intensity: -4, capacity: -2, defense: -1 });
    expect(negative.duration).toBe(30);
    expect(negative.scale).toBe(500);
    expect(negative.intensity).toBe(1);
    expect(negative.capacity).toBe(0.05);
    expect(negative.defense).toBe(0);
  });

  it("uses scenario defaults for missing values", () => {
    for (const kind of ATTACK_ORDER) {
      const config = normalizeConfig({ kind });
      expect(config.scale).toBe(getScenario(kind).defaultScale);
      expect(config.intensity).toBe(getScenario(kind).defaultIntensity);
      expect(config.capacity).toBe(getScenario(kind).defaultCapacity);
    }
  });

  it.each([
    ["9007199254740993", Number.MAX_SAFE_INTEGER], ["1e999", Number.MAX_SAFE_INTEGER], ["-3", 0], ["", 0], ["12.4", 12],
  ])("runs the seed the field shows for %j", (text, seed) => {
    expect(typedSeed(text)).toBe(seed);
    expect(normalizeConfig({ kind: "ddos", seed: typedSeed(text) }).seed).toBe(seed);
  });

  it("rejects fractional seeds", () => {
    expect(normalizeConfig({ kind: "exfil", seed: 12.5 }).seed).toBe(2026);
  });
});

describe("buildTopology", () => {
  it("builds a deterministic, fully-connected map inside the viewport", () => {
    const first = buildTopology(2026, 48_000);
    expect(buildTopology(2026, 48_000)).toEqual(first);

    const ids = new Set(first.nodes.map((node) => node.id));
    expect(ids.size).toBe(first.nodes.length);
    expect(first.nodes.filter((node) => node.role === "bot")).toHaveLength(21);
    expect(first.nodes.filter((node) => node.role === "endpoint")).toHaveLength(6);
    expect(first.nodes.filter((node) => node.role === "service")).toHaveLength(6);
    expect(first.nodes.filter((node) => node.role === "edge")).toHaveLength(3);

    for (const node of first.nodes) {
      expect(node.x).toBeGreaterThan(0);
      expect(node.x).toBeLessThan(VIEW_W);
      expect(node.y).toBeGreaterThan(0);
      expect(node.y).toBeLessThan(VIEW_H);
      expect(node.units).toBeGreaterThan(0);
    }
    for (const link of first.links) {
      expect(ids.has(link.a)).toBe(true);
      expect(ids.has(link.b)).toBe(true);
      expect(link.a).not.toBe(link.b);
    }
    expect(new Set(first.links.map((link) => link.id)).size).toBe(first.links.length);
  });

  it("represents the requested scale with clustered units", () => {
    const topology = buildTopology(7, 60_000);
    const endpointUnits = topology.nodes.filter((node) => node.role === "endpoint").reduce((sum, node) => sum + node.units, 0);
    const botUnits = topology.nodes.filter((node) => node.role === "bot").reduce((sum, node) => sum + node.units, 0);
    expect(endpointUnits).toBeGreaterThanOrEqual(59_000);
    expect(botUnits).toBeGreaterThanOrEqual(59_000);
  });

  it("produces attack paths that only reference existing nodes", () => {
    const topology = buildTopology(2026, 48_000);
    const paths = buildAttackPaths(topology.nodes, topology.links);
    const ids = new Set(topology.nodes.map((node) => node.id));
    expect(paths.map((group) => group.length)).toEqual([21, 21, 6, 13]);
    for (const group of paths) {
      for (const path of group) {
        expect(path.nodes.length).toBeGreaterThanOrEqual(2);
        expect(path.weight).toBeGreaterThan(0);
        for (const id of path.nodes) expect(ids.has(id)).toBe(true);
      }
    }
  });
});

describe("attackRun", () => {
  it("shows a quiet estate, not a made-up campaign, before anything has run", () => {
    const run = attackRun(config, [], SAMPLE_STEP, null);
    expect(run.samples).toEqual([]);
    expect(run.events).toEqual([]);
    expect(run.summary.peakThreat).toBe(0);
    expect(sampleAt(run, 12)).toMatchObject({ t: 0, threat: 0, attackLoad: 0, targetState: "secure", nodes: {} });
  });

  it("names the asset behind each entry a node logged", () => {
    const run = attackRun(config, FLOOD, 0.5, null);
    const label = run.topology.nodes.find((node) => node.id === "dc")!.label;
    expect(run.events).toContainEqual({ t: 0.9, level: "critical", text: `${label}: queue is full; traffic is being dropped` });
  });

  it("calls the worst moment and the recovery only once the campaign has finished", () => {
    const texts = (summary: AttackSummary | null) => attackRun(config, FLOOD, 0.5, summary).events.map((event) => event.text).join("\n");
    expect(texts(null)).toContain("Capacity exceeded: 1.40×");
    expect(texts(null)).not.toMatch(/Worst moment|Service restored/);
    expect(texts(SUMMARY)).toMatch(/Worst moment: threat index 90/);
    expect(texts(SUMMARY)).toMatch(/Service restored/);
  });

  it("takes the heaviest load as the worst moment while the threat index is at its limit", () => {
    const saturated = [
      sample(0), sample(0.5, { loadRatio: 1.5, threat: 100, availability: 60 }),
      sample(1, { loadRatio: 2.2, threat: 100, availability: 40 }), sample(1.5, { loadRatio: 1.6, threat: 100, availability: 55 }),
      ...[2, 2.5, 3, 3.5].map((t) => sample(t)),
    ];
    expect(worstSample(saturated)?.t).toBe(1);
    expect(worstSample([])).toBeNull();
    const run = attackRun(config, saturated, 0.5, null);
    expect(run.summary.recoverySeconds).toBe(1);
    const finished = attackRun(config, saturated, 0.5, run.summary);
    expect(finished.events.find((event) => event.text.startsWith("Worst moment"))?.t).toBe(1);
    expect(finished.events.find((event) => event.text.startsWith("Service restored"))?.t).toBe(2);
  });

  it("counts recovery from the worst moment on screen, whatever an older run stored", () => {
    expect(attackRun(config, FLOOD, 0.5, { ...SUMMARY, recoverySeconds: 153 }).summary.recoverySeconds).toBe(1);
  });

  it("sums up the blocked share since the start, not its highest reading", () => {
    const filtered = [sample(0), sample(0.5, { blocked: 70, blockedTotal: 9 }), sample(1, { blocked: 60, blockedTotal: 12 })];
    expect(attackRun(config, filtered, 0.5, null).summary.blockedPct).toBe(12);
  });

  it("reports no restoration when service was up at the worst moment", () => {
    const quiet = [sample(0), sample(0.5, { threat: 40 }), sample(1, { threat: 20 })];
    const run = attackRun(config, quiet, 0.5, { ...SUMMARY, recoverySeconds: 0 });
    expect(run.events.map((event) => event.text).join()).not.toContain("Service restored");
    expect(recoveryText(run.summary.recoverySeconds, String)).toBe("Service was up");
    expect(recoveryText(null, String)).toBe("Not reached");
    expect(recoveryText(30.5, String)).toBe("30.5");
  });

  // u: service is up. d: it is down. D: down, at the worst moment. The same cases, with
  // the same results, are in sim/test_attacksim.py.
  it.each([
    ["never failed", "uuuuuuuuuu", 0],
    ["back for good", "uuDduuuuuu", 1],
    ["one good sample, then down to the end", "uuDduddddd", null],
    ["a dip after the first return", "uuDuuduuuu", 2],
    ["back too late to call it settled", "uuDdddduuu", null],
    ["down at the last sample", "uuDuuuuuud", null],
  ])("recovery means that service stayed up: %s", (_name, shape, seconds) => {
    const samples = [...shape].map((mark, index) => sample(index / 2, mark === "u" ? {} : { availability: 50, threat: mark === "D" ? 90 : 60 }));
    const run = attackRun(config, samples, 0.5, SUMMARY);
    expect(run.summary.recoverySeconds).toBe(seconds);
    expect(attackRun(config, samples, 0.5, null).summary.recoverySeconds).toBe(seconds);
    const restored = run.events.filter((event) => event.text.startsWith("Service restored")).map((event) => event.t);
    expect(restored).toEqual(seconds ? [1 + seconds] : []);
  });

  it("counts a short last interval over capacity at its length, in stored runs too", () => {
    const samples = [sample(0), sample(2, { loadRatio: 2 }), sample(3, { loadRatio: 2 })];
    expect(attackRun(config, samples, 2, null).summary.timeAboveCapacity).toBe(3);
    expect(attackRun(config, samples, 2, { ...SUMMARY, timeAboveCapacity: 4 }).summary.timeAboveCapacity).toBe(3);
  });

  it("keeps the log in time order", () => {
    const times = attackRun(config, FLOOD, 0.5, SUMMARY).events.map((event) => event.t);
    expect(times).toEqual([...times].sort((x, y) => x - y));
  });

  it("sums up an unfinished campaign the way the node does at the end", () => {
    expect(attackRun(config, FLOOD, 0.5, null).summary).toEqual(SUMMARY);
  });

  it("clamps sampling to the samples received so far", () => {
    const run = attackRun(config, FLOOD, 0.5, null);
    expect(sampleAt(run, -100).t).toBe(0);
    expect(sampleAt(run, 1.1).t).toBe(1);
    expect(sampleAt(run, 1_000_000).t).toBe(4);
  });
});

describe("applyAttackEvents", () => {
  it("collects samples and takes the summary from the node", () => {
    const partial = applyAttackEvents(initialAttackLive, [meta(), ...samplesOf(FLOOD.slice(0, 3))]);
    expect(partial).toMatchObject({ frontier: 1, summary: null, error: null });
    const whole = applyAttackEvents(partial, [...samplesOf(FLOOD.slice(3)), done]);
    expect(whole.samples).toEqual(FLOOD);
    expect(whole.summary).toEqual(SUMMARY);
    expect(initialAttackLive.samples).toEqual([]);
  });

  it("does not repeat samples when a resumed stream sends them again", () => {
    const paused = applyAttackEvents(initialAttackLive, [meta(), ...samplesOf(FLOOD.slice(0, 3))]);
    const resumed = applyAttackEvents(paused, [meta(1), ...samplesOf(FLOOD)]);
    expect(resumed.samples).toEqual(FLOOD);
    expect(resumed.frontier).toBe(4);
  });

  it("holds the shown time at the new start until the new stream answers", () => {
    const old = applyAttackEvents(initialAttackLive, [meta(), ...samplesOf(FLOOD)]);
    const waiting = resumeAt({ ...old, error: "the node left" }, 1);
    expect(followClock(1, waiting.frontier, 0.5, 0.1)).toBe(1);
    expect(waiting.samples).toEqual(FLOOD);
    expect(waiting.error).toBeNull();
  });

  it("reports a node's error and keeps what it had simulated", () => {
    const failed = applyAttackEvents(initialAttackLive, [meta(), ...samplesOf(FLOOD.slice(0, 2)), { type: "error", message: "boom" }]);
    expect(failed.error).toBe("boom");
    expect(failed.samples).toHaveLength(2);
    expect(applyAttackEvents(failed, [meta(0.5)]).error).toBeNull();
  });
});

describe("followClock", () => {
  it("never runs past what the node has simulated, nor falls far behind it", () => {
    expect(followClock(1, 2, 0.5, 0.1)).toBeCloseTo(1.1);
    expect(followClock(1.95, 2, 0.5, 0.2)).toBe(2);
    expect(followClock(0, 60, 0.5, 0.1)).toBe(59);
  });
});

describe("wire scenario and remote metrics", () => {
  it("serializes the campaign inputs and topology tokens for the nodes", () => {
    const exfil = normalizeConfig({ kind: "exfil", seed: 11, scale: 9_000, intensity: 4, capacity: 2.5, defense: 35 });
    const wire = buildAttackScenario(exfil);
    const topology = buildTopology(exfil.seed, exfil.scale);

    expect(wire.kind).toBe("exfil");
    expect(wire.duration).toBe(exfil.duration);
    expect(wire.step).toBe(SAMPLE_STEP);
    expect(wire.seed).toBe(exfil.seed);
    expect(wire.capacity).toBe(exfil.capacity);
    expect(wire.phases).toEqual(getScenario("exfil").phases.map((phase) => ({ id: phase.id, at: phase.at })));
    expect(wire.nodes.map((node) => node.id)).toEqual(topology.nodes.map((node) => node.id));
    expect(wire.nodes.map((node) => node.role)).toEqual(topology.nodes.map((node) => node.role));
    // The node model only needs numbers and strings: no presentation metadata leaks in.
    expect(JSON.parse(JSON.stringify(wire))).toEqual(wire);
    expect(wire.nodes.every((node, index) => node.index === index)).toBe(true);
  });

  it("draws a stored campaign from its metrics", () => {
    const run = attackRunFromMetrics(config, { kind: "ddos", duration: 30, step: 0.5, samples: FLOOD, summary: SUMMARY });
    expect(run.samples).toEqual(FLOOD);
    expect(run.summary).toEqual(SUMMARY);
    expect(run.topology).toEqual(buildTopology(config.seed, config.scale));
  });

  it("counts infected workstations in real ones, and none for a flood", () => {
    const metrics = (kind: AttackKind): AttackMetrics => ({
      kind, duration: 30, step: 0.5, samples: FLOOD, summary: { ...SUMMARY, peakCompromised: 8920.8 },
      totals: { events: 3000, attack_sent: 0, attack_blocked: 0, legit_sent: 0, legit_served: 0, legit_failed: 0, infections: 2986 },
    });
    expect(workstationsInfected(metrics("exfil"))).toBe(8921);
    expect(workstationsInfected(metrics("worm"))).toBe(8921);
    expect(workstationsInfected(metrics("ddos"))).toBeNull();
    // Rebuilt hosts leave the peak, but they did fall.
    const rebuilt = metrics("worm");
    expect(workstationsInfected({ ...rebuilt, totals: { ...rebuilt.totals!, workstations_infected: 9500 } })).toBe(9500);
  });

  it("knows the stored exfiltrations whose load is too low", () => {
    const metrics = (more: Partial<AttackMetrics>): AttackMetrics => ({
      kind: "exfil", duration: 30, step: 0.5, samples: [sample(0), sample(0.5, { availability: 40 })], summary: SUMMARY,
      totals: { events: 1, attack_sent: 0, attack_blocked: 0, legit_sent: 0, legit_served: 0, legit_failed: 0, infections: 0 }, ...more,
    });
    expect(understatesLoad(metrics({}))).toBe(true);
    expect(understatesLoad(metrics({ revision: 2 }))).toBe(false);
    expect(understatesLoad(metrics({ kind: "ddos" }))).toBe(false);
    expect(understatesLoad(metrics({ totals: undefined }))).toBe(false);
    expect(understatesLoad(metrics({ samples: [sample(0)] }))).toBe(false);
  });

  it("still draws runs stored before samples carried a log", () => {
    const old = FLOOD.map(({ log: _log, events: _events, ...rest }) => rest);
    const run = attackRunFromMetrics(config, { kind: "ddos", duration: 30, step: 0.5, samples: old, summary: SUMMARY });
    expect(run.events.map((event) => event.text).join("\n")).toContain("Capacity exceeded");
  });
});

describe("detection time", () => {
  it("moves the defenders' phases, and only those", () => {
    const starts = (detect: number) => Object.fromEntries(
      attackRun(normalizeConfig({ kind: "ddos", detect }), [], 0.5, null).scenario.phases.map((phase) => [phase.id, phase.at]));
    expect(starts(0.4)).toEqual({ recon: 0, arming: 0.1, flood: 0.2, detect: 0.4, scrub: 0.52, recover: 0.86 });
    expect(starts(0.58)).toEqual({ recon: 0, arming: 0.1, flood: 0.2, detect: 0.58, scrub: 0.7, recover: 0.86 });
  });

  it("sends the node its phases in order, inside the campaign, for every allowed time", () => {
    for (const kind of ATTACK_ORDER) for (const detect of [0, 0.25, 0.4, 0.72, 1]) {
      const wire = buildAttackScenario(normalizeConfig({ kind, detect }));
      const starts = wire.phases.map((phase) => phase.at);
      expect(starts).toEqual([...starts].sort((a, b) => a - b));
      expect(starts[starts.length - 1]).toBeLessThan(1);
      expect(wire.detect).toBeGreaterThanOrEqual(0.29);
      expect(wire.detect).toBeLessThanOrEqual(0.72);
    }
  });

  it("ends every campaign in the defenders' last phase, even at the earliest detection", () => {
    const last = (kind: AttackKind) => buildAttackScenario(normalizeConfig({ kind, detect: 0 })).phases.at(-1)?.id;
    expect(ATTACK_ORDER.map((kind) => [kind, last(kind)])).toEqual(
      ATTACK_ORDER.map((kind) => [kind, kind === "exfil" ? "block" : "recover"]));
  });

  it("starts from the default of the campaign", () => {
    for (const kind of ATTACK_ORDER) expect(normalizeConfig({ kind }).detect).toBe(getScenario(kind).defaultDetect);
  });
});

describe("phaseFor", () => {
  it("walks the scenario phases in order", () => {
    const scenario = getScenario("ddos");
    expect(phaseFor(scenario, 0).id).toBe("recon");
    expect(phaseFor(scenario, 0.2).id).toBe("flood");
    expect(phaseFor(scenario, 0.7).id).toBe("scrub");
    expect(phaseFor(scenario, 1).id).toBe("recover");
    expect(phaseFor(scenario, 5).id).toBe("recover");
  });
});

describe("formatting", () => {
  it("compacts large numbers and clamps percentages", () => {
    expect(compact(950)).toBe("950");
    expect(compact(12_500)).toBe("12.5K");
    expect(compact(2_400_000)).toBe("2.4M");
    expect(compact(Number.NaN)).toBe("--");
    expect(percent(42.4, 1)).toBe("42.4%");
    expect(percent(-10)).toBe("0%");
    expect(percent(180)).toBe("100%");
  });
});
