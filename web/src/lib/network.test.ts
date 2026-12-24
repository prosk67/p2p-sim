import type { PDESMetrics } from "../api/types";
import { describe, expect, it } from "vitest";
import { labelMode, estimateOneNodeSeconds, generateRegionsScenario, ONE_NODE_PACKETS_PER_SECOND, type RegionOptions, tooBigToWatch, SPLIT_LIMITS, type Scenario, eventsByTime, flowSummary, applyNetEvents, playbackSpeeds, playbackBlocker, checkScenario, cloneScenario, generateGridScenario, HOP_MS, initialLive, nextId, offeredPackets, parseRateSchedule, parseScenario, SAMPLES, toWire, type GridOptions, type NetStreamEvent } from "./network";

describe("samples", () => {
  it("are all valid", () => {
    for (const sample of SAMPLES) expect(checkScenario(sample.scenario, tooBigToWatch(sample.scenario) ? "split" : "single"), sample.id).toEqual([]);
  });

  it("include a backbone that only a split run can take, at 1.5 to 3.5 minutes on one node", () => {
    const backbone = SAMPLES.find((s) => s.id === "backbone");
    expect(backbone?.label).toBe("Large multi-region backbone (split runs)");
    expect(tooBigToWatch(backbone!.scenario)).toBe(true);
    expect(checkScenario(backbone!.scenario, "split")).toEqual([]);
    const seconds = estimateOneNodeSeconds(backbone!.scenario);
    expect(seconds).toBeGreaterThanOrEqual(90);
    expect(seconds).toBeLessThanOrEqual(200);
  });
});

describe("checkScenario", () => {
  it("reports broken references and limits", () => {
    const sc = cloneScenario(SAMPLES[0].scenario);
    sc.flows.push({ id: "bad", src: "h1", dst: "r1", rate: 1, pattern: { type: "constant" } });
    sc.events.push({ t: 10, target: "h1", action: "down" });
    sc.flows[0].rate = 1000;
    const errors = checkScenario(sc).join(" ");
    expect(errors).toContain("must be hosts");
    expect(errors).toContain("pick a link or router");
    expect(errors).toContain("Too much traffic");
    expect(checkScenario({ ...sc, flows: [] }).join(" ")).toContain("at least one flow");
  });

  it("measures offered traffic at the schedule's peak", () => {
    const sc = cloneScenario(SAMPLES[0].scenario);
    expect(offeredPackets(sc)).toBe((20 + 40 + 15) * 300);
  });
});

function bigScenario(routers: number, rate = 1): Scenario {
  const sc: Scenario = { duration: 100, nodes: [], links: [], flows: [], events: [] };
  for (let i = 0; i < routers; i += 1) {
    sc.nodes.push({ id: `r${i}`, kind: "router", x: i, y: 0, service_rate: 100, buffer: 10 }, { id: `h${i}`, kind: "host", x: i, y: 10 });
    sc.links.push({ id: `h${i}-l`, a: `h${i}`, b: `r${i}`, bandwidth: 100, delay: 0.001, buffer: 10 });
    if (i > 0) sc.links.push({ id: `r${i}-l`, a: `r${i - 1}`, b: `r${i}`, bandwidth: 100, delay: 0.001, buffer: 10 });
  }
  sc.flows.push({ id: "f", src: "h0", dst: `h${routers - 1}`, rate, pattern: { type: "constant" } });
  return sc;
}

describe("split-run limits", () => {
  it("allow a 240-node network only when split", () => {
    const sc = bigScenario(120);
    expect(checkScenario(sc)).toContain("At most 60 hosts and routers.");
    expect(checkScenario(sc, "split")).toEqual([]);
    expect(tooBigToWatch(sc)).toBe(true);
  });

  it("still stop at the engine's partitioned limits", () => {
    const sc = bigScenario(1001);
    expect(sc.nodes.length).toBe(2002);
    expect(checkScenario(sc, "split")).toContain(`At most ${SPLIT_LIMITS.nodes.toLocaleString()} hosts and routers.`);
    expect(tooBigToWatch(sc)).toBe(false);
  });

  it("leave small samples runnable everywhere", () => {
    const wan = SAMPLES.find((s) => s.id === "wan")!.scenario;
    expect(tooBigToWatch(wan)).toBe(false);
  });

  it("raise the traffic limit to 2,000,000 packets when split", () => {
    const ok = bigScenario(10, 19_000);
    expect(checkScenario(ok).join(" ")).toContain("limit 150,000");
    expect(checkScenario(ok, "split")).toEqual([]);
    const over = bigScenario(10, 21_000);
    expect(checkScenario(over, "split").join(" ")).toContain("limit 2,000,000");
  });
});

describe("simulator value limits", () => {
  it("flag rates, capacities, delays and buffers the simulator rejects", () => {
    const sc = bigScenario(3);
    sc.nodes[0].service_rate = 2e6;
    sc.nodes[0].buffer = 20_000;
    sc.links[0].bandwidth = 2e6;
    sc.links[0].delay = 61;
    sc.links[0].buffer = 20_000;
    sc.flows[0].rate = 2e5;
    sc.flows.push({ id: "s", src: "h0", dst: "h2", rate: 1, pattern: { type: "schedule", interpolate: "step", points: [{ t: 0, rate: 2e5 }] } });
    const errors = checkScenario(sc, "split").join(" ");
    expect(errors).toContain("Router r0: service rate must be at most 1,000,000.");
    expect(errors).toContain("Router r0: buffer must be at most 10,000.");
    expect(errors).toContain("Link h0-l: bandwidth must be at most 1,000,000.");
    expect(errors).toContain("Link h0-l: delay must be at most 60 s.");
    expect(errors).toContain("Link h0-l: buffer must be at most 10,000.");
    expect(errors).toContain("Flow f: rate must be at most 100,000 packets/s.");
    expect(errors).toContain("Flow s: rate must be at most 100,000 packets/s.");
  });
});

describe("multi-region generation", () => {
  const base: RegionOptions = {
    regions: 6, accessPerRegion: 4, hostsPerAccess: 6, flowsPerRegion: 40, flowRate: 25,
    crossShare: 0.1, wanDelay: 0.1, duration: 300, seed: 2026,
  };
  const region = (id: string) => id.split("-")[0];

  it("is deterministic for the same options and varies with the seed", () => {
    expect(JSON.stringify(generateRegionsScenario(base))).toBe(JSON.stringify(generateRegionsScenario(base)));
    const a = generateRegionsScenario(base).flows.map((f) => `${f.src}>${f.dst}`);
    const b = generateRegionsScenario({ ...base, seed: 7 }).flows.map((f) => `${f.src}>${f.dst}`);
    expect(a).not.toEqual(b);
  });

  it("builds regions of a core pair, access routers and hosts that fit a split run", () => {
    const sc = generateRegionsScenario(base);
    expect(sc.nodes.length).toBe(6 * (2 + 4 + 24));
    for (let i = 1; i <= 6; i += 1) {
      expect(sc.nodes.some((n) => n.id === `r${i}-c1` && n.kind === "router")).toBe(true);
      expect(sc.nodes.some((n) => n.id === `r${i}-c2` && n.kind === "router")).toBe(true);
    }
    expect(checkScenario(sc, "split")).toEqual([]);
    expect(tooBigToWatch(sc)).toBe(true);
  });

  it("uses slow links only between the core routers of different regions", () => {
    const sc = generateRegionsScenario(base);
    const slow = sc.links.filter((l) => l.delay >= base.wanDelay);
    expect(slow.length).toBeGreaterThanOrEqual(base.regions);
    for (const l of slow) {
      expect(l.delay).toBe(base.wanDelay);
      expect(l.a).toMatch(/-c[12]$/);
      expect(l.b).toMatch(/-c[12]$/);
      expect(region(l.a)).not.toBe(region(l.b));
    }
    for (const l of sc.links.filter((x) => x.delay < base.wanDelay)) expect(region(l.a)).toBe(region(l.b));
  });

  it("sends the requested share of flows across regions", () => {
    const local = generateRegionsScenario({ ...base, crossShare: 0 });
    expect(local.flows.every((f) => region(f.src) === region(f.dst))).toBe(true);
    const mixed = generateRegionsScenario({ ...base, crossShare: 0.2 });
    const crossing = mixed.flows.filter((f) => region(f.src) !== region(f.dst)).length / mixed.flows.length;
    expect(crossing).toBeGreaterThan(0.1);
    expect(crossing).toBeLessThan(0.3);
  });

  it("rejects region counts and sizes outside the limits", () => {
    expect(() => generateRegionsScenario({ ...base, regions: 1 })).toThrow(RangeError);
    expect(() => generateRegionsScenario({ ...base, regions: 13 })).toThrow(RangeError);
    expect(() => generateRegionsScenario({ ...base, regions: 8, flowRate: 100 })).toThrow(/2,000,000/);
    expect(() => generateRegionsScenario({ ...base, regions: 12, flowsPerRegion: 40 })).toThrow(/400 flows/);
  });

  it("never builds a network the simulator would reject", () => {
    expect(() => generateRegionsScenario({ ...base, regions: 2, flowRate: 200_000, duration: 5 })).toThrow(/100,000/);
    expect(() => generateRegionsScenario({ ...base, regions: 2, accessPerRegion: 8, hostsPerAccess: 8, flowsPerRegion: 200, flowRate: 5000, duration: 1 }))
      .toThrow(/1,000,000/);
  });

  it("estimates one node's time from the measured packet rate", () => {
    expect(ONE_NODE_PACKETS_PER_SECOND).toBe(18_000);
    expect(estimateOneNodeSeconds(bigScenario(10, 18_000))).toBe(100);
  });
});

describe("labelMode", () => {
  it("drops host labels, then all labels, as networks grow", () => {
    expect(labelMode(60)).toBe("all");
    expect(labelMode(61)).toBe("routers");
    expect(labelMode(300)).toBe("routers");
    expect(labelMode(301)).toBe("none");
  });
});

describe("ids and wire format", () => {
  it("picks the first free id", () => {
    expect(nextId("r", ["r1", "r2", "r4"])).toBe("r3");
  });

  it("round-trips through JSON and fills in missing positions", () => {
    const wire = toWire(SAMPLES[1].scenario);
    expect(parseScenario(JSON.parse(JSON.stringify(wire)))).toEqual(wire);
    const parsed = parseScenario({ duration: 10, nodes: [{ id: "a", kind: "host" }], links: [] });
    expect(parsed?.nodes[0].x).toBeTypeOf("number");
    expect(parseScenario({ nodes: "x" })).toBeNull();
  });
});

describe("parseRateSchedule", () => {
  it("parses comma- and line-separated time/rate points", () => {
    expect(parseRateSchedule("0:10, 60:40\n120:10")).toEqual([
      { t: 0, rate: 10 },
      { t: 60, rate: 40 },
      { t: 120, rate: 10 },
    ]);
  });

  it("rejects empty, malformed and negative points", () => {
    expect(parseRateSchedule("")).toBeNull();
    expect(parseRateSchedule("a:1")).toBeNull();
    expect(parseRateSchedule("1:2:3")).toBeNull();
    expect(parseRateSchedule("-1:2")).toBeNull();
    expect(parseRateSchedule("1:-2")).toBeNull();
  });
});

describe("grid and torus generation", () => {
  const options: GridOptions = {
    topology: "grid", rows: 4, columns: 4, hostsPerRouter: 1, flowCount: 16,
    flowRate: 8, bandwidth: 20, delay: 2, serviceRate: 100, buffer: 50,
    duration: 600, seed: 12345,
  };

  it("generates valid deterministic scenarios with generated layout coordinates", () => {
    const first = generateGridScenario(options);
    expect(generateGridScenario(options)).toEqual(first);
    expect(checkScenario(first)).toEqual([]);
    expect(first.nodes.filter((n) => n.kind === "router")).toHaveLength(16);
    expect(first.nodes.filter((n) => n.kind === "host")).toHaveLength(16);
    expect(first.flows).toHaveLength(16);
    expect(first.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
    expect(new Set(first.flows.map((f) => `${f.src}:${f.dst}`)).size).toBe(16);
  });

  it("adds wraparound links for a torus without duplicate physical links", () => {
    const grid = generateGridScenario(options);
    const torus = generateGridScenario({ ...options, topology: "torus" });
    expect(torus.links.length).toBeGreaterThan(grid.links.length);
    expect(new Set(torus.links.map((link) => [link.a, link.b].sort().join(":"))).size).toBe(torus.links.length);
    expect(checkScenario(torus)).toEqual([]);
  });

  it("rejects settings that exceed simulator limits", () => {
    expect(() => generateGridScenario({ ...options, rows: 8, columns: 8 })).toThrow("exceeds 60 nodes");
    expect(() => generateGridScenario({ ...options, flowRate: 100 })).toThrow("offered packets");
    expect(() => generateGridScenario({ ...options, delay: Number.POSITIVE_INFINITY })).toThrow("supported range");
  });
});

describe("applyNetEvents", () => {
  const meta: NetStreamEvent = { type: "meta", seed: 1, speed: 2, duration: 100, routes: { f1: ["h1", "r1", "h2"] } };

  it("animates hops, records failures and per-flow stats", () => {
    let s = applyNetEvents(initialLive, [
      meta,
      { type: "hop", t: 1, pkt: 1, flow: "f1", link: "l1", from: "h1", to: "r1" },
      { type: "drop", t: 1.2, pkt: 2, flow: "f1", at: "l2", reason: "link_buffer" },
      { type: "failure", t: 2, target: "l2", action: "down", routes: { f1: [] } },
      { type: "stats", t: 2.5, links: { l1: { util: 0.5, queue: 1 } }, routers: {}, flows: { f1: { sent: 3, delivered: 1, dropped: 1, mean_delay: 0.2 } } },
    ], 1000);
    expect(s.moving).toHaveLength(1);
    expect(s.drops).toHaveLength(1);
    expect(s.down).toEqual(["l2"]);
    expect(s.routes.f1).toEqual([]);
    expect(s.links.l1.util).toBe(0.5);
    expect(s.flows.f1.delivered).toBe(1);
    expect(s.feed.join("\n")).toContain("l2 FAILED");
    expect(s.feed.join("\n")).toContain("no route for f1");

    s = applyNetEvents(s, [{ type: "failure", t: 3, target: "l2", action: "up", routes: { f1: ["h1", "r1", "h2"] } }], 1000 + HOP_MS);
    expect(s.down).toEqual([]);
    expect(s.moving).toHaveLength(0);
  });

  it("finishes on done and on error", () => {
    const metrics = { totals: { sent: 12 } } as unknown as PDESMetrics;
    const ended = applyNetEvents(initialLive, [meta, { type: "done", t: 100, metrics }], 0);
    expect(ended.done).toBe(true);
    expect(ended.metrics).toBe(metrics);
    expect(applyNetEvents(ended, [meta], 0).metrics).toBeNull();
    const failed = applyNetEvents(initialLive, [{ type: "error", message: "boom" }], 0);
    expect(failed.error).toBe("boom");
  });
});

describe("seek and playback speeds", () => {
  it("restores the state at the seek point", () => {
    const s = applyNetEvents(initialLive, [
      { type: "meta", seed: 1, speed: 1, duration: 100, start: 50, routes: { f: ["a", "b"] } },
      { type: "seek", t: 50, down: ["l3"], routes: { f: ["a", "c", "b"] }, links: { l1: { util: 0, queue: 4 } }, routers: {}, flows: { f: { sent: 10, delivered: 9, dropped: 1, mean_delay: 0.2 } } },
    ], 0);
    expect(s.clock).toBe(50);
    expect(s.down).toEqual(["l3"]);
    expect(s.routes.f).toEqual(["a", "c", "b"]);
    expect(s.flows.f.delivered).toBe(9);
  });

  it("offers only speeds the live view can draw", () => {
    const sc = cloneScenario(SAMPLES[0].scenario); // peak 75 packets/s
    expect(playbackSpeeds(sc)).toEqual([0.25, 0.5, 1, 2]);
    // An hour-long scenario below 1x would hold a node slot for over an hour.
    expect(playbackSpeeds({ ...sc, duration: 3600 })).toEqual([1, 2]);
    sc.flows.forEach((f) => { f.rate = 1000; f.pattern = { type: "constant" }; });
    expect(playbackSpeeds(sc)).toEqual([0.05]);
  });

  it("refuses playback a node would reject", () => {
    for (const sample of SAMPLES) {
      expect(playbackBlocker(sample.scenario) === null, sample.id).toBe(!tooBigToWatch(sample.scenario));
    }
    const backbone = SAMPLES.find((s) => s.id === "backbone")!.scenario;
    expect(playbackBlocker(backbone)).toMatch(/larger than one node can play back/);
  });
});

describe("collapsed list summaries", () => {
  it("describes each traffic pattern in one line", () => {
    expect(flowSummary({ id: "a", src: "h1", dst: "h2", rate: 12, pattern: { type: "constant" } })).toBe("steady 12 pkt/s");
    expect(flowSummary({ id: "b", src: "h1", dst: "h2", rate: 30, pattern: { type: "schedule", interpolate: "linear", points: [{ t: 0, rate: 4 }, { t: 10, rate: 18 }] } })).toBe("ramps up to 18 pkt/s");
    expect(flowSummary({ id: "c", src: "h1", dst: "h2", rate: 20, pattern: { type: "onoff", on_mean: 6, off_mean: 4 } })).toBe("bursts of 20 pkt/s (~6 s on, 4 s off)");
  });

  it("orders failures by time and keeps their original indices", () => {
    const order = eventsByTime([{ t: 150, target: "c2", action: "down" }, { t: 70, target: "l1", action: "down" }, { t: 70, target: "l2", action: "up" }]);
    expect(order.map((o) => o.index)).toEqual([1, 2, 0]);
  });
});
