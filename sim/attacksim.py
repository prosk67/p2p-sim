#!/usr/bin/env python3
"""Discrete-event cyber-attack campaign simulation with partitioned execution.

The scenario describes a campaign and the assets ("tokens") it affects:

  * ``kind`` is one of ``ddos``, ``synflood``, ``worm`` or ``exfil``;
  * ``duration`` and ``step`` define the campaign timeline and sample grid;
  * ``scale``, ``intensity``, ``capacity`` and ``defense`` are the inputs the
    GUI exposes;
  * ``detect`` is when the defenders react, as a fraction of the campaign
    (optional; every kind has its own default);
  * ``phases`` are the named campaign phases (ids and start fractions);
  * ``nodes`` are the visible assets with their role, represented host count
    and stable index.

Every number comes from seeded random events on a SimPy clock. The attacker's
and defenders' schedule (when a flood starts, when scrubbing may engage) is
scripted; what follows from it is not:

  * ``ddos``: cohorts of bots join, send traffic bursts through the edges and
    stand down. The data core serves bursts from a finite FIFO queue, so loss
    and delay come from the queue.
  * ``synflood``: half-open handshakes hold slots of a finite connection table
    until they time out. Refused clients retry after 1 s and 2 s.
  * ``worm``: every infected host scans for others, in its own subnet and
    across subnets. Isolation removes hosts at a limited rate; an isolated
    host serves nobody until it comes back rebuilt and immune.
  * ``exfil``: hosts are taken over one by one, stage data chunks on the file
    server, and a rate-limited upload leaves through an inspected egress.

One event stands for a burst of traffic or one simulated host, not one packet:
a real flood has billions of packets. The scale factors are in ``Model``.

Modes (the scenario JSON is read from stdin in every mode):

    attacksim.py --validate               -> {"ok": true, ...} or exit 1
    attacksim.py --plan --parts K         -> deterministic asset partition plan
    attacksim.py --partition              -> JSON-lines open/step/finish worker
    attacksim.py --merge                  -> merge partition counters from stdin
    attacksim.py --seed N                 -> one JSON line: seed, runtime, metrics
    attacksim.py --stream --seed N --speed S [--start T]
                                          -> paced events: meta, sample, done

Partitioning: every asset belongs to one worker, which alone runs its events
and draws from its random stream. Anything one asset sends another takes at
least one ``step`` to arrive, so ``step`` is the lookahead: workers exchange
the traffic that crosses partitions after every window. Workers count integer
events per asset and the merge derives the samples from those counts, so a
split run equals a one-worker run exactly.

Same contract as netsim.py: stdout carries only JSON, diagnostics go to stderr,
exit 0 on success and 1 on invalid input or failure.
"""

from __future__ import annotations

import argparse
import bisect
import heapq
import json
import math
import random
import sys
import time
from collections import deque
from typing import Any, Callable

import simpy

MIN_DURATION, MAX_DURATION = 0.001, 3600.0
MIN_STEP, MAX_STEP = 0.001, 60.0
MIN_CAPACITY = 1e-6
MAX_INT = 2**63 - 1  # what the Go nodes can hold
MAX_NODES = 500
MAX_PHASES = 40
# The largest report: the nodes and the gateway read at most 64 MiB, and a split
# checked against one node carries the samples twice.
MAX_REPORT_BYTES = 60 << 20
MAX_PLAN_BYTES = 4 << 20  # part of that report, and the most the gateway reads as a preview
MAX_STREAM_SPEED = 60.0

# What the figures mean. Metrics without a revision left the uploads that a full
# egress dropped out of an exfiltration's load; the GUI warns about those.
REVISION = 2

KINDS = ("ddos", "synflood", "worm", "exfil")
# When the defenders react unless the scenario says otherwise, as a fraction of the campaign.
DETECT = {"ddos": 0.58, "synflood": 0.55, "worm": 0.64, "exfil": 0.70}
ROLES = ("target", "service", "endpoint", "edge", "bot")


class ScenarioError(ValueError):
    pass


def _finite(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:  # an integer too large for a float
        return False


def _num(obj: dict, key: str, where: str, *, default: float | None = None,
         minimum: float = 0.0, exclusive: bool = True, maximum: float = math.inf) -> float:
    value = obj.get(key, default)
    if not _finite(value):
        raise ScenarioError(f"{where}: {key} must be a finite number")
    if (exclusive and value <= minimum) or (not exclusive and value < minimum) or value > maximum:
        bound = f"> {minimum}" if exclusive else f">= {minimum}"
        raise ScenarioError(f"{where}: {key} must be {bound}" +
                            (f" and <= {maximum}" if maximum < math.inf else ""))
    return float(value)


def _ident(obj: dict, key: str, where: str) -> str:
    value = obj.get(key)
    if not isinstance(value, str) or not value or len(value) > 64:
        raise ScenarioError(f"{where}: {key} must be a non-empty string of at most 64 characters")
    if any("\ud800" <= char <= "\udfff" for char in value):
        raise ScenarioError(f"{where}: {key} must be valid Unicode text")
    return value


def _int(obj: dict, key: str, where: str, *, minimum: int = 0) -> int:
    value = obj.get(key)
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= MAX_INT:
        raise ScenarioError(f"{where}: {key} must be an integer >= {minimum} and <= {MAX_INT}")
    return value


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

def validate(raw: Any) -> dict:
    """Checks a scenario and returns a normalized copy."""
    if not isinstance(raw, dict):
        raise ScenarioError("scenario must be a JSON object")
    kind = raw.get("kind")
    if kind not in KINDS:
        raise ScenarioError("kind must be ddos, synflood, worm or exfil")
    duration = _num(raw, "duration", "scenario", minimum=MIN_DURATION, exclusive=False, maximum=MAX_DURATION)
    step = _num(raw, "step", "scenario", default=0.5, minimum=MIN_STEP, exclusive=False, maximum=MAX_STEP)
    seed = _int(raw, "seed", "scenario")
    scale = _num(raw, "scale", "scenario", minimum=1, exclusive=False, maximum=200_000)
    intensity = _num(raw, "intensity", "scenario", minimum=1, exclusive=False, maximum=10)
    capacity = _num(raw, "capacity", "scenario", minimum=MIN_CAPACITY, exclusive=False, maximum=1e6)
    defense = _num(raw, "defense", "scenario", minimum=0, exclusive=False, maximum=100)
    detect = _num(raw, "detect", "scenario", default=DETECT[kind], minimum=0, exclusive=False, maximum=1)

    nodes_raw, phases_raw = raw.get("nodes"), raw.get("phases")
    if not isinstance(nodes_raw, list) or not nodes_raw:
        raise ScenarioError("nodes must be a non-empty list")
    if len(nodes_raw) > MAX_NODES:
        raise ScenarioError(f"nodes must contain at most {MAX_NODES} items")
    if not isinstance(phases_raw, list) or not phases_raw:
        raise ScenarioError("phases must be a non-empty list")
    if len(phases_raw) > MAX_PHASES:
        raise ScenarioError(f"phases must contain at most {MAX_PHASES} items")

    nodes: list[dict] = []
    ids: set[str] = set()
    indices: set[int] = set()
    for i, node in enumerate(nodes_raw):
        where = f"nodes[{i}]"
        if not isinstance(node, dict):
            raise ScenarioError(f"{where} must be an object")
        nid = _ident(node, "id", where)
        if nid in ids:
            raise ScenarioError(f"{where}: duplicate id {nid!r}")
        index = _int(node, "index", where)
        if index in indices:
            raise ScenarioError(f"{where}: duplicate index {index}")
        role = node.get("role")
        if role not in ROLES:
            raise ScenarioError(f"{where} ({nid}): role must be one of {', '.join(ROLES)}")
        units = _num(node, "units", where, minimum=1, exclusive=False, maximum=1e9)
        ids.add(nid)
        indices.add(index)
        nodes.append({"id": nid, "index": index, "role": role, "units": units})
    if not any(node["role"] == "target" for node in nodes):
        raise ScenarioError("nodes must include at least one target")
    nodes.sort(key=lambda n: (n["index"], n["id"]))

    phases: list[dict] = []
    previous = -math.inf
    for i, phase in enumerate(phases_raw):
        where = f"phases[{i}]"
        if not isinstance(phase, dict):
            raise ScenarioError(f"{where} must be an object")
        pid = _ident(phase, "id", where)
        at = _num(phase, "at", where, minimum=0, exclusive=False, maximum=1)
        if at < previous:
            raise ScenarioError("phases must be sorted by start fraction")
        previous = at
        phases.append({"id": pid, "at": at})

    size = report_bytes(window_count(duration, step) + 1, nodes, phases)
    if size > MAX_REPORT_BYTES:
        raise ScenarioError(f"the campaign's report would take about {math.ceil(size / 2**20)} MiB, over the limit of "
                            f"{MAX_REPORT_BYTES >> 20}; increase step, shorten the run or use fewer nodes")

    return {
        "kind": kind, "duration": duration, "step": step, "seed": seed,
        "scale": scale, "intensity": intensity, "capacity": capacity, "defense": defense,
        "detect": detect,
        "nodes": nodes, "phases": phases,
    }


def window_count(duration: float, step: float) -> int:
    """Steps that cover the campaign. The division may land just above a whole
    number; the tolerance is wider than that error and far below any real step."""
    return max(1, math.ceil(duration / step - 1e-9))


def report_bytes(samples: int, nodes: list[dict], phases: list[dict]) -> int:
    """Upper estimate of a report with its one-node check: each sample holds
    some 500 bytes of figures, its phase id, and 40 bytes and the id per asset."""
    phase = max(_encoded_bytes(item["id"]) for item in phases)
    return 2 * samples * (500 + phase + sum(40 + _encoded_bytes(node["id"]) for node in nodes))


def _encoded_bytes(value: Any) -> int:
    text = json.dumps(value, separators=(",", ":"))
    return len(text) + 5 * sum(text.count(char) for char in "<>&")  # Go writes these as \u003c


# ---------------------------------------------------------------------------
# Model constants
# ---------------------------------------------------------------------------

BASE_LATENCY = 0.012   # s, a request that meets no queue
COHORTS = 40           # groups of bots per bot asset; each joins, sends and leaves on its own
SERVERS = 12           # servers behind every service and target asset
MAX_WORM_HOSTS = 12_000   # simulated hosts; each stands for scale / hosts real ones
MAX_EXFIL_HOSTS = 3_000
TRAILING_S = 2.0       # rates and percentages in a sample cover this many seconds
UPLOADS_SEEN = 40      # an exfiltration's blocked share covers the time this many uploads take
QUEUE_S = 1.0          # a queue this long (in seconds of work) drops what arrives
SYN_HOLD_S = 4.0       # a connection-table slot stays taken this long
SYN_RETRIES = (1.0, 2.0)  # a refused client tries again after these waits

# Attacker and defender schedule, as fractions of the campaign (they match the
# phases the GUI shows).
FLOODS = {
    "ddos": {"per_host": 0.0012, "legit": 6.0, "join": (0.10, 0.20), "surge": (0.58, 0.70, 1.35),
             "leave": (0.70, 0.86)},
    "synflood": {"per_host": 0.00022, "legit": 1.6, "join": (0.12, 0.22), "surge": (0.55, 0.66, 1.18),
                 "leave": (0.66, 0.84)},
}
FILTER_RAMP = 0.14     # the filters reach full strength over this fraction
SETTLE = 0.05          # service must stay up for this fraction to count as recovered
REBUILD = 0.22         # an isolated host is back in service after this fraction


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _smooth(value: float) -> float:
    t = _clamp(value, 0.0, 1.0)
    return t * t * (3 - 2 * t)


def _phase_at(sc: dict, u: float) -> str:
    current = sc["phases"][0]["id"]
    for phase in sc["phases"]:
        if u >= phase["at"]:
            current = phase["id"]
    return current


def _split_count(total: int, weights: list[float]) -> list[int]:
    """Shares total whole hosts in proportion to weights (largest remainder)."""
    whole = sum(weights)
    if not weights or whole <= 0:
        return [0] * len(weights)
    exact = [total * weight / whole for weight in weights]
    counts = [int(value) for value in exact]
    order = sorted(range(len(weights)), key=lambda i: (counts[i] - exact[i], i))
    for i in order[:total - sum(counts)]:
        counts[i] += 1
    return counts


def grid_times(sc: dict) -> list[float]:
    """Sample times: 0, every step, and the end of the campaign."""
    return [index * sc["step"] for index in range(window_count(sc["duration"], sc["step"]))] + [sc["duration"]]


class Model:
    """What every partition derives from the scenario alone: roles, routes, sizes and rates."""

    def __init__(self, sc: dict):
        self.sc = sc
        self.kind = sc["kind"]
        self.defense = sc["defense"] / 100
        self.capacity = sc["capacity"]
        duration, scale = sc["duration"], sc["scale"]
        by_role: dict[str, list[dict]] = {role: [] for role in ROLES}
        for node in sc["nodes"]:
            by_role[node["role"]].append(node)
        ids = {role: [node["id"] for node in nodes] for role, nodes in by_role.items()}
        self.bots, self.edges = ids["bot"], ids["edge"]
        self.endpoints, self.services, self.targets = ids["endpoint"], ids["service"], ids["target"]
        self.role = {node["id"]: node["role"] for node in sc["nodes"]}
        self.order = [node["id"] for node in sc["nodes"]]
        self.flood = FLOODS.get(self.kind)

        # Bots reach the estate through the edge of their region: consecutive
        # bots share an edge, as the GUI lays them out.
        self.edge_of = {bot: self.edges[i * len(self.edges) // len(self.bots)] if self.edges else None
                        for i, bot in enumerate(self.bots)}
        self.hosts: dict[str, int] = {}
        self.weight: dict[str, float] = {}  # real hosts per simulated host
        self.routes: list[tuple[str, str]] = []
        self.legit_per_s = min(60.0, 18_000 / duration)

        if self.flood:
            self.victim = self.targets[0]
            if self.kind == "synflood" and self.services:
                self.victim = "api" if "api" in self.services else self.services[0]
            self.backends = ([s for s in self.services if s != self.victim] if self.kind == "ddos"
                             else [t for t in self.targets if t != self.victim])
            units = sum(node["units"] for node in by_role["bot"])
            for node in by_role["bot"]:
                self.hosts[node["id"]] = COHORTS
                self.weight[node["id"]] = scale * node["units"] / units / COHORTS
            self.attack_per_s = min(300.0, 90_000 / duration)  # bursts, before the surge
            self.attack_volume = scale * self.flood["per_host"] * (sc["intensity"] / 5) / self.attack_per_s
            self.legit_volume = self.flood["legit"] / self.legit_per_s
            self.routes += [(bot, edge or self.victim) for bot, edge in self.edge_of.items()]
            self.routes += [(edge, self.victim) for edge in self.edges]
            self.routes += [(self.victim, backend) for backend in self.backends]
        else:
            worm = self.kind == "worm"
            total = min(MAX_WORM_HOSTS if worm else MAX_EXFIL_HOSTS, int(scale))
            for node, count in zip(by_role["endpoint"],
                                   _split_count(total, [node["units"] for node in by_role["endpoint"]])):
                self.hosts[node["id"]] = count
                self.weight[node["id"]] = scale / total
            self.total_hosts = total
            self.files = "files" if "files" in self.services else (self.services or self.targets)[0]
            self.servers = self.services + self.targets if worm else [self.files]
            for server in self.servers:
                self.hosts[server] = SERVERS
            # Successful scans per infected host and second in a clean estate.
            self.scan_rate = (18 if worm else 13) * (0.7 + 0.06 * sc["intensity"]) / duration
            self.routes += [(a, b) for a in self.endpoints for b in self.endpoints if a != b]
            self.routes += [(a, server) for a in self.endpoints for server in self.servers]
            self.request_per_s = self.legit_per_s / max(1, len(self.endpoints))
            if not worm:
                self.egress = self.edges[-1] if self.edges else None
                self.drops = [bot for bot in self.bots if self.edge_of[bot] == self.egress]
                self.data_rate = scale * 0.00006 * (sc["intensity"] / 5) * 1.6
                self.chunks_per_s = min(20.0, 6_000 / duration)
                self.attack_volume = self.data_rate / self.chunks_per_s
                self.legit_volume = 0.5 / self.legit_per_s
                if self.egress:
                    self.routes.append((self.files, self.egress))
                    self.routes += [(self.egress, drop) for drop in self.drops]
        self.neighbours = set(self.routes)

    def work(self, token: str) -> float:
        """Rough share of the campaign's events an asset handles, to balance partitions."""
        if self.flood:
            if self.role[token] == "bot":
                return self.attack_per_s / len(self.bots)
            if token == self.victim:
                return self.attack_per_s + self.legit_per_s
            if self.role[token] == "edge":
                return (self.attack_per_s + 2 * self.legit_per_s) / len(self.edges)
            return self.legit_per_s / len(self.backends) if token in self.backends else 0.0
        if self.role[token] == "endpoint":
            return self.hosts[token] * self.scan_rate + self.request_per_s
        return 1.0 if token in self.servers else 0.0

    def placement(self) -> list[str]:
        """Assets in an order that keeps those that talk to each other together."""
        if self.flood:
            grouped = [bot for bot in self.bots if self.edge_of[bot] is None]
            for edge in self.edges:
                grouped += [bot for bot in self.bots if self.edge_of[bot] == edge] + [edge]
            return grouped + [self.victim] + [n for n in self.order
                                              if self.role[n] not in ("bot", "edge") and n != self.victim]
        return self.endpoints + self.services + self.targets + self.edges + self.bots


# ---------------------------------------------------------------------------
# Events
# ---------------------------------------------------------------------------

# Per-asset counters of one sample interval. All are whole numbers, so the
# order in which partitions are merged cannot change a sum.
ROW = ("events", "attack", "legit", "served", "failed", "lost", "blocked", "sent", "infections",
       "active", "infected", "isolated", "restored")
GAUGES = ("active", "infected", "isolated", "restored")  # state at the sample time, not a count since the last one


class Asset:
    """One token of the estate: its random stream, inbox and counters."""

    def __init__(self, campaign: "Campaign", token: str):
        self.campaign, self.model, self.token = campaign, campaign.model, token
        self.rng = random.Random(f"{campaign.seed}/{token}")
        self.role = self.model.role[token]
        self.sequence = 0
        self.inbox: list[tuple[float, str, str, int, float]] = []
        self.count = dict.fromkeys(ROW, 0)
        self.delays: list[float] = []
        self.log: list[list] = []
        self.busy_until = 0.0

    # -- plumbing --

    def at(self, when: float, action: Callable[[float], None]) -> None:
        """Runs action(when) at that time. Handlers use the time they are given,
        never env.now: a window boundary may shift env.now by a rounding error."""
        if when < self.campaign.duration:
            env = self.campaign.env
            env.timeout(max(0.0, when - env.now)).callbacks.append(lambda _event: self._fire(when, action))

    def _fire(self, when: float, action: Callable[[float], None]) -> None:
        self.count["events"] += 1
        action(when)

    def send(self, now: float, to: str, what: str, born: float | None = None) -> None:
        """Sends one unit to another asset; it takes at least the lookahead to arrive."""
        if (self.token, to) not in self.model.neighbours:
            raise RuntimeError(f"no route from {self.token} to {to}")
        lookahead = self.campaign.lookahead
        arrive = now + lookahead * (1 + 0.1 * self.rng.random()) + 1e-6
        self.sequence += 1
        self.campaign.post({
            "flow": what, "seq": self.sequence, "born": now if born is None else born,
            "link": f"{self.token}>{to}", "from": self.token, "to": to, "start": now, "arrive": arrive, "hops": 0,
        })

    def expect(self, record: dict) -> None:
        # Simultaneous arrivals are taken in key order, whatever order they were announced in.
        heapq.heappush(self.inbox, (record["arrive"], record["link"], record["flow"], record["seq"], record["born"]))
        self.at(record["arrive"], self._arrival)

    def _arrival(self, _when: float) -> None:
        arrive, _link, what, _seq, born = heapq.heappop(self.inbox)
        self.receive(arrive, what, born)

    def note(self, now: float, level: str, text: str) -> None:
        """Adds a line to the campaign log; the GUI puts this asset's label in front."""
        self.log.append([round(now, 3), level, text])

    def poisson(self, now: float, rate: float, action: Callable[[float], None]) -> None:
        """Runs action at the events of a Poisson process from now on."""
        if rate <= 0:
            return

        def fire(when: float) -> None:
            self.at(when + self.rng.expovariate(rate), fire)
            action(when)

        self.at(now + self.rng.expovariate(rate), fire)

    def enqueue(self, now: float, service_time: float) -> float | None:
        """Joins this asset's FIFO queue; returns the time spent there, or None when it is full."""
        backlog = max(0.0, self.busy_until - now)
        if backlog >= QUEUE_S:
            return None  # full for everyone: a small unit must not slip past a large one
        self.busy_until = now + backlog + service_time
        return backlog + service_time

    def serve(self, delay: float) -> None:
        self.count["served"] += 1
        self.delays.append(round(BASE_LATENCY + delay, 6))

    def row(self) -> list:
        """Hands over the counters of the interval that just ended."""
        values = [self.count[name] for name in ROW]
        for name in ROW:
            if name not in GAUGES:
                self.count[name] = 0
        delays, self.delays = self.delays, []
        log, self.log = self.log, []
        return [*values, delays, log]

    # -- behaviour, by role --

    def begin(self) -> None:
        """Schedules what this asset does on its own."""

    def receive(self, now: float, what: str, born: float) -> None:
        """Handles one unit from another asset. By default a backend serves it."""
        if what == "request":
            self.count["legit"] += 1
            self.count["served"] += 1
        else:
            self.count["attack"] += 1


class BotCluster(Asset):
    """Bots that join in cohorts, send bursts until told to stop, and leave."""

    def begin(self) -> None:
        flood, duration = self.model.flood, self.campaign.duration
        if not flood:
            return
        join, leave = flood["join"], flood["leave"]
        for _ in range(COHORTS):
            joins = duration * self.rng.uniform(*join)
            leaves = duration * self.rng.uniform(*leave)
            self.at(joins, lambda now, leaves=leaves: self._join(now, leaves))

    def _join(self, now: float, leaves: float) -> None:
        edge = self.model.edge_of[self.token]
        first = next(bot for bot in self.model.bots if self.model.edge_of[bot] == edge)
        if self.token == first and not self.count["infected"]:
            self.note(now, "warn", "bots in this region start sending")
        self.count["infected"] += 1
        self.count["active"] += 1
        surge = self.model.flood["surge"]
        share = self.model.weight[self.token] / self.model.sc["scale"]
        peak = self.model.attack_per_s * share * surge[2]
        self.at(leaves, self._leave)
        if peak <= 0:
            return
        self.at(now + self.rng.expovariate(peak), lambda when: self._burst(when, peak, leaves))

    def _burst(self, now: float, peak: float, leaves: float) -> None:
        if now >= leaves:
            return
        self.at(now + self.rng.expovariate(peak), lambda when: self._burst(when, peak, leaves))
        start, end, factor = self.model.flood["surge"]
        surging = start <= now / self.campaign.duration < end
        # Outside the surge only 1 in `factor` of the peak-rate events is a burst.
        if surging or self.rng.random() < 1 / factor:
            self.count["sent"] += 1
            self.send(now, self.model.edge_of[self.token] or self.model.victim, "attack")

    def _leave(self, _now: float) -> None:
        self.count["active"] -= 1


class Edge(Asset):
    """Carries customers and, in a flood, filters attack bursts once the SOC reacts.
    In an exfiltration the last edge is the inspected egress."""

    def begin(self) -> None:
        model, duration = self.model, self.campaign.duration
        if model.flood:
            self.engages = duration * (self.campaign.sc["detect"] + 0.03 * self.rng.random())
            self.ramp, self.strength = duration * FILTER_RAMP, model.defense
            self.poisson(0.0, model.legit_per_s / len(model.edges), self._customer)
        elif model.kind == "exfil" and self.token == model.egress:
            self.engages = duration * (self.campaign.sc["detect"] + 0.02 * self.rng.random())
            self.ramp, self.strength = duration * 0.12, model.defense
            self.poisson(0.0, model.legit_per_s, self._customer)
        else:
            return
        if self.strength > 0:
            self.at(self.engages, lambda now: self.note(
                now, "success", "starts blocking uploads" if model.kind == "exfil" else "starts filtering the flood"))

    def _customer(self, now: float) -> None:
        self.count["legit"] += 1
        if self.model.flood:
            self.send(now, self.model.victim, "request")
        else:
            self._inspect(now, self.model.legit_volume, attack=False)

    def _inspect(self, now: float, volume: float, attack: bool) -> None:
        delay = self.enqueue(now, volume / self.model.capacity)
        if delay is None:
            self.count["lost"] += 1
            if not attack:
                self.count["failed"] += 1
        elif not attack:
            self.serve(delay)
        else:
            self.count["sent"] += 1
            if self.model.drops:
                self.send(now, self.rng.choice(self.model.drops), "attack")

    def receive(self, now: float, what: str, born: float) -> None:
        self.count["attack"] += 1
        if self.rng.random() < self.strength * _smooth((now - self.engages) / self.ramp):
            self.count["blocked"] += 1
        elif self.model.flood:
            self.send(now, self.model.victim, "attack")
        else:
            self._inspect(now, self.model.attack_volume, attack=True)


class FloodVictim(Asset):
    """The asset a flood is aimed at: a finite queue (ddos) or connection table (synflood)."""

    def begin(self) -> None:
        self.table = 0.0
        self.held = [0, 0]  # table slots taken by legitimate and attack units
        self.overwhelmed = False
        if not self.model.edges:
            self.poisson(0.0, self.model.legit_per_s, self._customer)

    def _customer(self, now: float) -> None:
        self.count["sent"] += 1
        self.receive(now, "request", now)

    def receive(self, now: float, what: str, born: float) -> None:
        attack = what == "attack"
        self.count["attack" if attack else "legit"] += 1
        if self.model.kind == "ddos":
            volume = self.model.attack_volume if attack else self.model.legit_volume
            delay = self.enqueue(now, volume / self.model.capacity)
            if delay is None:
                self._refuse(now, attack)
                if not attack:
                    self.count["failed"] += 1
            elif not attack:
                self._accept(now, delay)
        else:
            self._handshake(now, now, attack, 0)

    def _handshake(self, now: float, first: float, attack: bool, tries: int) -> None:
        volumes = (self.model.legit_volume, self.model.attack_volume)
        taken = self.held[0] * volumes[0] + self.held[1] * volumes[1]
        if taken < self.model.capacity * SYN_HOLD_S:
            self.held[attack] += 1
            self.at(now + SYN_HOLD_S, lambda _now: self._release(attack))
            if not attack:
                self._accept(now, now - first)
            return
        self._refuse(now, attack)
        if attack:
            return
        if tries < len(SYN_RETRIES):
            self.at(now + SYN_RETRIES[tries], lambda when: self._retry(when, first, tries + 1))
        else:
            self.count["failed"] += 1

    def _retry(self, now: float, first: float, tries: int) -> None:
        self.count["legit"] += 1
        self._handshake(now, first, False, tries)

    def _release(self, attack: bool) -> None:
        self.held[attack] -= 1

    def _accept(self, now: float, delay: float) -> None:
        self.serve(delay)
        if self.model.backends:
            self.send(now, self.rng.choice(self.model.backends), "request")

    def _refuse(self, now: float, attack: bool) -> None:
        self.count["lost"] += 1
        if not self.overwhelmed:
            self.overwhelmed = True
            self.note(now, "critical", "queue is full; traffic is being dropped" if self.model.kind == "ddos"
                      else "connection table is full; clients are being refused")


class Subnet(Asset):
    """Workstations. Infected ones scan for others; the subnet's uplink carries scans and work."""

    def begin(self) -> None:
        model, duration = self.model, self.campaign.duration
        if model.flood:
            return
        self.size = model.hosts[self.token]
        self.infected = bytearray(self.size)
        self.isolated = bytearray(self.size)
        self.restored = bytearray(self.size)
        self.fallen = 0  # hosts infected so far, rebuilt or not
        if not self.size:
            return
        # The uplink is 90% busy when every host is infected and scanning.
        self.unit = 0.9 / (self.size * model.scan_rate + model.request_per_s)
        staffed = [subnet for subnet in model.endpoints if model.hosts[subnet]]
        self.others = [other for other in staffed if other != self.token]
        # Three footholds, spread over the first subnets.
        worm = model.kind == "worm"
        place = staffed.index(self.token)
        for foothold in range(3):
            if foothold % len(staffed) == place:
                self.at(duration * self.rng.uniform(*((0.10, 0.12) if worm else (0.02, 0.05))), self._foothold)
        if worm:
            self.poisson(0.0, model.request_per_s, self._work)
            planned = round(model.defense * self.size)
            if planned:
                queue = list(range(self.size))
                self.rng.shuffle(queue)
                # The SOC isolates `capacity` real hosts per second over the whole estate.
                gap = model.weight[self.token] * model.total_hosts / (model.capacity * self.size)
                self.at(duration * self.campaign.sc["detect"], lambda now: self._isolate(now, queue[:planned], 0, gap))
        else:
            share = self.size / model.total_hosts
            self.at(duration * 0.28, lambda now: self.poisson(now, model.chunks_per_s * share * 1.28, self._collect))

    def _foothold(self, now: float) -> None:
        if not self.count["infected"]:
            self.note(now, "warn", "the intruder takes over a first host")
        self._infect(now, self.rng.randrange(self.size), foothold=True)

    def _infect(self, now: float, host: int, foothold: bool = False) -> None:
        if self.infected[host] or self.isolated[host] or self.restored[host]:
            return
        if not self.fallen and not foothold:
            self.note(now, "warn", "first host compromised from another subnet")
        self.infected[host] = 1
        self.fallen += 1
        self.count["infected"] += 1
        self.count["active"] += 1
        self.count["infections"] += 1
        if self.fallen * 2 >= self.size > (self.fallen - 1) * 2 and self.size > 1:
            self.note(now, "critical", "half of its hosts are compromised")
        self.at(now + self.rng.expovariate(self.model.scan_rate), lambda when: self._scan(when, host))

    def _scan(self, now: float, host: int) -> None:
        if self.isolated[host] or self.restored[host]:
            return
        self.at(now + self.rng.expovariate(self.model.scan_rate), lambda when: self._scan(when, host))
        self.count["sent"] += 1
        self.enqueue(now, self.unit)
        pick = self.rng.random()
        if pick < 0.80 or not self.others:
            self._infect(now, self.rng.randrange(self.size))
        elif pick < 0.97:
            self.send(now, self.rng.choice(self.others), "scan")
        else:
            self.send(now, self.rng.choice(self.model.servers), "scan")

    def _isolate(self, now: float, queue: list[int], index: int, gap: float) -> None:
        if index == 0:
            self.note(now, "success", "the SOC starts isolating hosts")
        host = queue[index]
        self.isolated[host] = 1
        self.count["isolated"] += 1
        if self.infected[host]:
            self.count["active"] -= 1
        self.at(now + self.campaign.duration * REBUILD, lambda when: self._restore(when, host))
        if index + 1 < len(queue):
            self.at(now + gap, lambda when: self._isolate(when, queue, index + 1, gap))

    def _restore(self, now: float, host: int) -> None:
        """A rebuilt host goes back into service, patched against the worm."""
        if not self.count["restored"]:
            self.note(now, "success", "rebuilt hosts return to service")
        self.isolated[host] = 0
        self.restored[host] = 1
        self.count["isolated"] -= 1
        self.count["restored"] += 1
        if self.infected[host]:
            self.infected[host] = 0
            self.count["infected"] -= 1

    def _work(self, now: float) -> None:
        """Someone needs a random workstation; an encrypted or isolated one cannot serve."""
        self.count["legit"] += 1
        delay = self.enqueue(now, self.unit)
        host = self.rng.randrange(self.size)
        if delay is None or self.infected[host] or self.isolated[host]:
            self.count["failed"] += 1
        else:
            self.serve(delay)

    def _collect(self, now: float) -> None:
        """A compromised host stages one data chunk; the more hosts, the more often."""
        u = now / self.campaign.duration
        pace = 0.82 if u < 0.70 else 1.28 if u < 0.80 else 1.28 * _clamp((0.92 - u) / 0.12, 0, 1)
        if self.rng.random() < pace / 1.28 * min(1.0, 4 * self.count["infected"] / self.size):
            self.count["sent"] += 1
            self.send(now, self.model.files, "chunk")

    def receive(self, now: float, what: str, born: float) -> None:
        self.count["attack"] += 1
        self._infect(now, self.rng.randrange(self.size))


class ServerGroup(Asset):
    """A service or the data core during a worm or an exfiltration: a dozen servers."""

    def begin(self) -> None:
        self.staged = 0
        self.uploading = False
        if self.model.kind == "exfil" and self.token == self.model.files:
            self.at(self.campaign.duration * 0.42, self._upload)
        if self.model.kind == "worm":
            self.at(self.campaign.duration * (self.campaign.sc["detect"] + REBUILD), self._restore)

    def _restore(self, now: float) -> None:
        """The defenders rebuild and patch their share of the infected servers."""
        rebuilt = round(self.model.defense * self.count["infected"])
        if rebuilt:
            self.note(now, "success", "servers restored from backup")
            self.count["infected"] -= rebuilt
            self.count["restored"] += rebuilt

    def receive(self, now: float, what: str, born: float) -> None:
        self.count["attack"] += 1
        if what == "chunk":
            if not self.staged and not self.uploading and now < self.campaign.duration * 0.42:
                self.note(now, "warn", "stolen data starts piling up")
            self.staged += 1
            if now >= self.campaign.duration * 0.42 and not self.uploading:
                self._upload(now)
            return
        model, u = self.model, now / self.campaign.duration
        odds = 0.5
        if self.role == "target":
            odds = 0.2 if u >= 0.5 else 0.0  # out of reach until credentials are stolen
        if model.kind == "worm":
            odds *= 1 - model.defense * _smooth((u - self.campaign.sc["detect"]) / 0.12)
        if self.rng.random() < odds and self.rng.random() * SERVERS >= self.count["infected"] + self.count["restored"]:
            if not self.count["infected"] and not self.count["restored"]:
                self.note(now, "critical", "first server compromised")
            self.count["infected"] += 1
            self.count["infections"] += 1

    def _upload(self, now: float) -> None:
        """Uploads staged chunks one after another, slowly enough to look normal."""
        if not self.staged:
            self.uploading = False
            return
        if not self.uploading and not self.count["active"]:
            self.note(now, "critical", "starts uploading stolen data")
            self.count["active"] = 1
        self.uploading = True
        self.staged -= 1
        self.at(now + self.model.attack_volume / (self.model.data_rate * 1.4), self._uploaded)

    def _uploaded(self, now: float) -> None:
        self.count["sent"] += 1
        if self.model.egress:
            self.send(now, self.model.egress, "attack")
        self._upload(now)


def _make_asset(campaign: "Campaign", token: str) -> Asset:
    model, role = campaign.model, campaign.model.role[token]
    if model.flood and token == model.victim:
        return FloodVictim(campaign, token)
    if role == "bot":
        return BotCluster(campaign, token)
    if role == "edge":
        return Edge(campaign, token)
    if not model.flood and role == "endpoint":
        return Subnet(campaign, token)
    if not model.flood and token in model.servers:
        return ServerGroup(campaign, token)
    return Asset(campaign, token)


class Campaign:
    """Runs the assets of one partition (all of them by default) on a SimPy clock."""

    def __init__(self, sc: dict, seed: int, env: simpy.Environment | None = None,
                 assignment: dict[str, int] | None = None, part: int = 0):
        self.sc, self.seed, self.env = sc, seed, env or simpy.Environment()
        self.model = Model(sc)
        self.duration, self.lookahead = sc["duration"], sc["step"]
        self.times = grid_times(sc)
        self.owned = [token for token in self.model.order if assignment is None or assignment[token] == part]
        self.assets = {token: _make_asset(self, token) for token in self.owned}
        self.rows: dict[str, list[list]] = {token: [] for token in self.owned}
        self.outbound: list[dict] = []
        for asset in self.assets.values():
            asset.begin()
        self._record()

    @property
    def complete(self) -> bool:
        return len(self.owned) == len(self.model.order)

    @property
    def recorded(self) -> int:
        """How many sample times have passed."""
        return len(self.rows[self.owned[0]]) if self.owned else 0

    def _record(self) -> None:
        for token, asset in self.assets.items():
            self.rows[token].append(asset.row())

    def post(self, record: dict) -> None:
        if record["arrive"] >= self.duration:
            return  # it would arrive after the campaign
        asset = self.assets.get(record["to"])
        if asset is None:
            self.outbound.append(record)
        else:
            asset.expect(record)

    def advance(self, until: float) -> None:
        """Runs every event before until and records the samples on the way."""
        while self.recorded < len(self.times) and self.times[self.recorded] <= until:
            self.env.run(until=self.times[self.recorded])
            self._record()
        if self.env.now < until:
            self.env.run(until=until)

    def state(self) -> dict:
        return {"rows": self.rows}

    def metrics(self) -> dict:
        if not self.complete:
            raise ScenarioError("one partition alone has no campaign metrics")
        return derive_metrics(self.sc, self.rows)


# ---------------------------------------------------------------------------
# Samples: derived from the per-asset counters, the same way for every split
# ---------------------------------------------------------------------------

def _target_state(load_ratio: float, availability: float, compromise: float) -> str:
    if availability < 40 or load_ratio > 1.6 or compromise > 0.85:
        return "offline"
    if availability < 82 or load_ratio > 1.1 or compromise > 0.55:
        return "critical"
    if availability < 98 or load_ratio > 0.8 or compromise > 0.2:
        return "degraded"
    return "secure"


class Sampler:
    """Turns each sample time's rows into the sample the GUI draws."""

    def __init__(self, sc: dict):
        self.sc, self.model = sc, Model(sc)
        self.times = grid_times(sc)
        # The rows of the last TRAILING_S, with their sums and sorted delays kept up to date.
        self.recent: deque[tuple[float, dict[str, list]]] = deque()
        self.sums = {token: [0] * len(ROW) for token in self.model.order}
        self.delays: list[float] = []
        self.uploads: deque[tuple[float, int, int]] = deque()  # arrived at the egress, and blocked there
        self.arrived = self.stopped = 0  # their sums
        self.index = 0
        self.availability, self.latency = 100.0, BASE_LATENCY
        self.leaked, self.blocked = 0, 0.0
        self.totals = {"events": 0, "attack_sent": 0, "attack_blocked": 0, "legit_sent": 0,
                       "legit_served": 0, "legit_failed": 0, "infections": 0, "workstations_infected": 0}
        self.fallen = 0

    def push(self, rows: dict[str, list]) -> dict:
        model, sc, kind = self.model, self.sc, self.model.kind
        now = self.times[self.index]
        previous = self.times[self.index - 1] if self.index else 0.0
        self.index += 1
        named = {token: dict(zip(ROW, row)) for token, row in rows.items()}
        # Who sees the customers, and whose load the campaign is judged by.
        if model.flood:
            front = [model.victim]
        elif kind == "worm":
            front = model.endpoints
        else:
            front = [model.egress] if model.egress else []
        self.recent.append((previous, rows))
        self._slide(rows, front, 1)
        while len(self.recent) > 1 and now - self.recent[1][0] >= TRAILING_S - 1e-9:
            self._slide(self.recent.popleft()[1], front, -1)
        span = max(1e-9, now - self.recent[0][0]) if now > 0 else sc["step"]

        column = {name: index for index, name in enumerate(ROW)}

        def total(tokens: list[str], *names: str) -> int:
            return sum(self.sums[token][column[name]] for token in tokens for name in names)

        def gauge(tokens: list[str], name: str) -> float:
            return sum(named[token][name] * model.weight[token] for token in tokens)

        served, failed = total(front, "served"), total(front, "failed")
        if served + failed:
            self.availability = 100 * served / (served + failed)
        if self.delays:
            self.latency = self.delays[math.ceil(0.95 * len(self.delays)) - 1]

        legit_load, bots_active, target_compromise = 0.0, 0.0, 0.0
        if model.flood:
            attack_load = total(front, "attack") * model.attack_volume / span
            legit_load = total(front, "legit") * model.legit_volume / span
            arrivals = total(front, "attack", "legit")
            impact = impact_pct = 100 * total(front, "lost") / arrivals if arrivals else 0.0
            compromised, bots_active = gauge(model.bots, "infected"), gauge(model.bots, "active")
            blocked = self._blocked(total(model.edges, "attack"), total(model.edges, "blocked"))
        else:
            compromised = gauge(model.endpoints, "infected")
            if kind == "worm":
                weight = sc["scale"] / model.total_hosts
                attack_load = total(model.endpoints, "infections") * weight / span
                impact = impact_pct = 100 * compromised / sc["scale"]
                contained = gauge(model.endpoints, "isolated") + gauge(model.endpoints, "restored")
                blocked = 100 * contained / sc["scale"]
                target_compromise = named[model.targets[0]]["infected"] / SERVERS
            else:
                exits = front or [model.files]
                # Every upload the inspection let through asks for the link, even one that a full queue drops.
                offered = total(front, "attack") - total(front, "blocked") if front else total(exits, "sent")
                attack_load = offered * model.attack_volume / span
                legit_load = total(front, "legit") * model.legit_volume / span
                self.leaked += sum(named[token]["sent"] for token in exits)
                impact = self.leaked * model.attack_volume / 8
                impact_pct = _clamp(impact / 75 * 100, 0, 100)
                blocked = self._blocked_uploads(previous, now, *(
                    sum(named[token][name] for token in front) for name in ("attack", "blocked")))

        availability = self.availability
        load_ratio = (attack_load + legit_load) / sc["capacity"]
        if kind == "worm":
            threat = impact * 0.75 + (100 - availability) * 0.22 + min(load_ratio, 4) * 4
        elif kind == "exfil":
            threat = impact_pct * 0.45 + compromised / sc["scale"] * 45 + load_ratio * 9
        else:
            threat = load_ratio * 36 + impact * 0.4 + (100 - availability) * 0.8

        totals = self.totals
        # What the defenders could block: a flood's bursts, or the stolen chunks
        # leaving the file server. A worm's scans are stopped by isolation.
        senders = model.bots if model.flood else model.endpoints if kind == "worm" else [model.files]
        customers = (model.edges or front) if model.flood else front
        asked = "sent" if model.flood and not model.edges else "legit"  # a victim's `legit` counts retries too
        for token, row in named.items():
            totals["events"] += row["events"]
            totals["infections"] += row["infections"]
            totals["attack_blocked"] += row["blocked"]
            if token in model.endpoints:
                self.fallen += row["infections"]
            if token in senders:
                totals["attack_sent"] += row["sent"]
            if token in customers:
                totals["legit_sent"] += row[asked]
            if token in front:
                totals["legit_served"] += row["served"]
                totals["legit_failed"] += row["failed"]

        if not model.flood:  # in real hosts; infections counts simulated ones, servers included
            totals["workstations_infected"] = round(self.fallen * sc["scale"] / model.total_hosts)

        blocked_total = blocked  # a worm: every host isolated so far, rebuilt or not
        if kind != "worm":
            sent = totals["attack_sent"]
            blocked_total = 100 * totals["attack_blocked"] / sent if sent else 0.0

        log = sorted(([t, model.order.index(token), level, text]
                      for token, row in rows.items() for t, level, text in row[len(ROW) + 1]))
        r = lambda value: round(value, 4)  # noqa: E731
        return {
            "t": now, "phase": _phase_at(sc, now / sc["duration"]), "threat": r(_clamp(threat, 0, 100)),
            "attackLoad": r(attack_load), "legitLoad": r(legit_load), "capacity": sc["capacity"],
            "loadRatio": r(load_ratio), "impact": r(impact), "impactPct": r(impact_pct),
            "latencyMs": r(self.latency * 1000), "availability": r(availability),
            "compromised": r(compromised), "botsActive": r(bots_active), "blocked": r(blocked),
            "blockedTotal": r(blocked_total),
            "targetState": _target_state(load_ratio, availability, target_compromise),
            "events": totals["events"],
            "log": [{"t": t, "level": level, "node": model.order[index], "text": text} for t, index, level, text in log],
            "nodes": {token: self._node(token, named[token], total, span, load_ratio) for token in model.order},
        }

    def _slide(self, rows: dict[str, list], front: list[str], sign: int) -> None:
        """Adds a sample's rows to the running sums, or takes them out again."""
        for token, row in rows.items():
            sums = self.sums[token]
            for index in range(len(ROW)):
                sums[index] += sign * row[index]
        for token in front:
            for delay in rows[token][len(ROW)]:
                if sign > 0:
                    bisect.insort(self.delays, delay)
                else:
                    del self.delays[bisect.bisect_left(self.delays, delay)]

    def _blocked_uploads(self, previous: float, now: float, arrived: int, stopped: int) -> float:
        """The blocked share of an exfiltration. A long campaign uploads slowly, so it looks back further."""
        look_back = max(TRAILING_S, UPLOADS_SEEN / self.model.chunks_per_s)
        self.uploads.append((previous, arrived, stopped))
        self.arrived += arrived
        self.stopped += stopped
        while len(self.uploads) > 1 and now - self.uploads[1][0] >= look_back - 1e-9:
            _t, arrived, stopped = self.uploads.popleft()
            self.arrived -= arrived
            self.stopped -= stopped
        return self._blocked(self.arrived, self.stopped)

    def _blocked(self, seen: int, stopped: int) -> float:
        """Share of the attack the filters stop, held while too little arrives to measure it."""
        if seen >= 10:
            self.blocked = 100 * stopped / seen
        return self.blocked

    def _node(self, token: str, row: dict, total: Callable[..., int], span: float, load_ratio: float) -> dict:
        """Load (1 is at capacity) and share of compromised hosts of one asset."""
        model, role = self.model, self.model.role[token]
        load, compromise = 0.0, 0.0
        hosts = model.hosts.get(token, 0)
        if hosts:
            compromise = row["infected"] / hosts
        if model.flood:
            if token == model.victim:
                load = load_ratio
            elif role == "bot":
                load = total([token], "sent") / span / (model.attack_per_s / len(model.bots))
                compromise = row["active"] / hosts
            elif role == "edge":
                volume = (total([token], "attack") * model.attack_volume
                          + total([token], "legit") * model.legit_volume)
                load = volume / span / (model.capacity * 1.25 / len(model.edges))
            elif token in model.backends:
                load = 0.4 * total([token], "legit") / span / (model.legit_per_s / len(model.backends))
        elif role == "endpoint" and hosts:
            carried = total([token], "sent", "legit") / span
            load = 0.9 * carried / (hosts * model.scan_rate + model.request_per_s)
        elif model.kind == "exfil" and token == model.files:
            load = total([token], "sent") * model.attack_volume / span / (model.data_rate * 1.4)
        elif model.kind == "exfil" and token == model.egress:
            load = load_ratio
        elif model.kind == "exfil" and token in model.drops:
            load = total([token], "attack") / span / (model.chunks_per_s / len(model.drops))
        elif role in ("service", "target"):
            load = compromise
        return {"load": round(_clamp(load, 0, 2.4), 4), "compromise": round(_clamp(compromise, 0, 1), 4)}


def worst_index(samples: list[dict]) -> int:
    """The worst moment: the highest threat. A heavy flood holds the threat
    index at its limit of 100 for a while; the heaviest load then decides."""
    return max(range(len(samples)), key=lambda i: (samples[i]["threat"], samples[i]["loadRatio"]))


def recovery_seconds(samples: list[dict], duration: float) -> float | None:
    """From the worst moment without service until service is back for good: up
    in every later sample, for at least SETTLE of the campaign. 0 when service
    never failed; None when it did not settle. Same rule as recovery in
    web/src/lib/attack.ts."""
    down = [index for index, sample in enumerate(samples)
            if sample["loadRatio"] >= 0.95 or sample["availability"] <= 99]
    if not down:
        return 0.0
    back = down[-1] + 1
    if back == len(samples) or samples[-1]["t"] - samples[back]["t"] < SETTLE * duration:
        return None
    worst = down[worst_index([samples[index] for index in down])]
    return samples[back]["t"] - samples[worst]["t"]


def summarize(sc: dict, samples: list[dict]) -> dict:
    peak_load_ratio = 0.0
    peak_impact = 0.0
    peak_compromised = 0.0
    time_above_capacity = 0.0
    previous = 0.0
    for sample in samples:
        peak_load_ratio = max(peak_load_ratio, sample["loadRatio"])
        peak_impact = max(peak_impact, sample["impact"])
        peak_compromised = max(peak_compromised, sample["compromised"])
        if sample["loadRatio"] > 1:
            time_above_capacity += sample["t"] - previous
        previous = sample["t"]
    return {
        "peakThreat": samples[worst_index(samples)]["threat"],
        "peakLoadRatio": peak_load_ratio,
        "peakImpact": peak_impact,
        "peakCompromised": peak_compromised,
        "timeAboveCapacity": time_above_capacity,
        "recoverySeconds": recovery_seconds(samples, sc["duration"]),
        "exfiltratedGb": samples[-1]["impact"] if sc["kind"] == "exfil" and samples else 0.0,
        "blockedPct": samples[-1]["blockedTotal"],
    }


def derive_metrics(sc: dict, rows: dict[str, list[list]]) -> dict:
    sampler = Sampler(sc)
    order = sampler.model.order
    samples = [sampler.push({token: rows[token][index] for token in order})
               for index in range(len(sampler.times))]
    return {
        "kind": sc["kind"], "duration": sc["duration"], "step": sc["step"], "revision": REVISION,
        "samples": samples, "summary": summarize(sc, samples), "totals": sampler.totals,
    }


# ---------------------------------------------------------------------------
# Partition planning and merge
# ---------------------------------------------------------------------------

def partition_plan(sc: dict, parts: int) -> dict:
    """Shares the assets out by expected events, keeping those that talk together."""
    if isinstance(parts, bool) or not isinstance(parts, int) or parts < 1:
        raise ScenarioError("parts must be a positive integer")
    model = Model(sc)
    tokens = model.placement()
    if parts > len(tokens):
        raise ScenarioError(f"parts ({parts}) exceeds the topology token count ({len(tokens)})")

    weights = [model.work(token) for token in tokens]
    whole = sum(weights) or 1.0
    assignment: dict[str, int] = {}
    before, current = 0.0, 0
    for index, (token, weight) in enumerate(zip(tokens, weights)):
        wanted = int((before + weight / 2) / whole * parts)
        if index:
            # Parts are filled in order, and every part gets at least one asset.
            current = min(max(wanted, current, parts - (len(tokens) - index)), current + 1, parts - 1)
        assignment[token] = current
        before += weight
    load = [0] * parts
    for owner in assignment.values():
        load[owner] += 1
    lookahead = sc["step"]
    plan = {
        "ok": True,
        "parts": parts,
        "assignment": {token: assignment[token] for token in sorted(assignment)},
        "cut_links": sorted(f"{a}>{b}" for a, b in model.routes if assignment[a] != assignment[b]),
        "lookahead": lookahead,
        "windows": window_count(sc["duration"], lookahead),
        "load": load,
    }
    size = _encoded_bytes(plan)
    if size > MAX_PLAN_BYTES:
        raise ScenarioError(f"the partition plan would take {size / 2**20:.1f} MiB, over the limit of "
                            f"{MAX_PLAN_BYTES >> 20}; use fewer parts, fewer nodes or shorter ids")
    return plan


def merge_partition_states(scenario: Any, states: Any) -> dict:
    """Combine per-asset counters into one campaign timeline."""
    sc = validate(scenario)
    if not isinstance(states, list) or not states:
        raise ScenarioError("merge requires at least one partition state")
    expected = {node["id"] for node in sc["nodes"]}
    count = len(grid_times(sc))
    merged: dict[str, list[list]] = {}
    for state in states:
        rows = state.get("rows") if isinstance(state, dict) else None
        if not isinstance(rows, dict):
            raise ScenarioError("partition state has no event counters; "
                                "every node must run the same version of attacksim.py")
        for token, values in rows.items():
            if token not in expected:
                raise ScenarioError(f"partition state has unknown node {token!r}")
            if token in merged:
                raise ScenarioError(f"partition state repeats node {token!r}")
            if not isinstance(values, list) or len(values) != count or \
                    any(not isinstance(row, list) or len(row) != len(ROW) + 2 for row in values):
                raise ScenarioError(f"partition state for {token!r} does not cover the campaign")
            merged[token] = values
    missing = expected - set(merged)
    if missing:
        raise ScenarioError(f"partition states are missing nodes: {', '.join(sorted(missing))}")
    return derive_metrics(sc, merged)


# ---------------------------------------------------------------------------
# Worker protocol, live stream and CLI
# ---------------------------------------------------------------------------

MESSAGES = ("attack", "request", "scan", "chunk")


class PartitionWorker:
    """Stateful one-partition worker used by the JSON-lines protocol."""

    def __init__(self, scenario: Any, plan: dict, part: int, seed: int, metrics_only: bool = False):
        self.sc = validate(scenario)
        self.metrics_only = metrics_only
        if not isinstance(plan, dict) or plan.get("ok") is not True:
            raise ScenarioError("plan must be a successful partition plan")
        parts, assignment = plan.get("parts"), plan.get("assignment")
        if isinstance(parts, bool) or not isinstance(parts, int) or not isinstance(assignment, dict):
            raise ScenarioError("plan has invalid parts or assignment")
        if isinstance(part, bool) or not isinstance(part, int):
            raise ScenarioError("part must be an integer")
        if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
            raise ScenarioError("seed must be a non-negative integer")
        if not 0 <= part < parts:
            raise ScenarioError(f"part must be in [0, {parts})")
        expected = {node["id"] for node in self.sc["nodes"]}
        if set(assignment) != expected:
            raise ScenarioError("plan assignment must contain every scenario node")
        if any(isinstance(owner, bool) or not isinstance(owner, int) or not 0 <= owner < parts
               for owner in assignment.values()):
            raise ScenarioError("plan assignment contains an invalid partition")
        if plan.get("lookahead") != self.sc["step"]:
            raise ScenarioError("plan lookahead must equal the scenario step")
        self.assignment, self.part = assignment, part
        self.env = simpy.Environment()
        self.campaign = Campaign(self.sc, seed, self.env, assignment=assignment, part=part)
        self.finished = False

    def _record(self, raw: Any) -> dict:
        if not isinstance(raw, dict):
            raise ScenarioError("inbound record must be an object")
        try:
            record = {key: raw[key] for key in ("flow", "seq", "born", "link", "from", "to", "start", "arrive")}
        except KeyError as exc:
            raise ScenarioError("inbound record is missing a required field") from exc
        if record["flow"] not in MESSAGES:
            raise ScenarioError("inbound record has an unknown kind")
        if isinstance(record["seq"], bool) or not isinstance(record["seq"], int) or record["seq"] < 1:
            raise ScenarioError("inbound sequence number must be a positive integer")
        times = (record["born"], record["start"], record["arrive"])
        if not all(_finite(t) for t in times):
            raise ScenarioError("inbound record times must be finite numbers")
        if (record["from"], record["to"]) not in self.campaign.model.neighbours:
            raise ScenarioError("inbound record follows no route of this campaign")
        if self.assignment[record["to"]] != self.part or self.assignment[record["from"]] == self.part:
            raise ScenarioError("inbound record is addressed to a different partition")
        if record["arrive"] < self.env.now:
            raise ScenarioError(f"inbound arrival at {record['arrive']} is in the worker's past ({self.env.now})")
        return record

    def step(self, until: Any, inbound: Any) -> dict:
        if self.finished:
            raise ScenarioError("worker is already finished")
        if not _finite(until):
            raise ScenarioError("step until must be a finite number")
        if until <= self.env.now or until > self.sc["duration"]:
            raise ScenarioError(
                f"step until must be greater than {self.env.now} and <= run duration")
        if not isinstance(inbound, list):
            raise ScenarioError("step inbound must be a list")
        records = [self._record(raw) for raw in inbound]
        campaign = self.campaign
        campaign.outbound = []
        for record in records:
            campaign.assets[record["to"]].expect(record)
        before = campaign.recorded
        started = time.perf_counter()
        campaign.advance(float(until))
        compute_s = time.perf_counter() - started
        events = ROW.index("events")
        return {
            "outbound": campaign.outbound,
            "compute_s": compute_s,
            "events": sum(row[events] for rows in campaign.rows.values() for row in rows[before:]),
        }

    def finish(self) -> dict:
        if self.finished:
            raise ScenarioError("worker is already finished")
        if self.env.now < self.sc["duration"]:
            raise ScenarioError("worker cannot finish before the run duration")
        self.finished = True
        # Only a worker that owns every asset can derive the samples itself.
        metrics = self.campaign.metrics() if self.campaign.complete else None
        if self.metrics_only:
            return {"metrics": metrics}
        return {"metrics": metrics, "state": self.campaign.state()}


def run_replication(scenario: Any, seed: int) -> dict:
    sc = validate(scenario)
    started = time.perf_counter()
    campaign = Campaign(sc, seed)
    campaign.advance(sc["duration"])
    return {"seed": seed, "runtime_seconds": time.perf_counter() - started,
            "metrics": campaign.metrics()}


def stream_campaign(scenario: Any, seed: int, speed: float, emit: Callable[[dict], None],
                    realtime: bool = True, start: float = 0.0) -> dict:
    """Simulates one campaign paced to `speed` simulated seconds per wall-clock
    second, and emits every sample as soon as its interval has been simulated.
    Up to `start` it runs, and emits, at full speed. The samples are those a
    stored run of the same seed has."""
    sc = validate(scenario)
    if not (math.isfinite(speed) and 0 < speed <= MAX_STREAM_SPEED):
        raise ScenarioError(f"speed must be above 0 and at most {MAX_STREAM_SPEED:.0f}")
    if not (math.isfinite(start) and 0 <= start < sc["duration"]):
        raise ScenarioError("start must be within the run")
    campaign, sampler = Campaign(sc, seed), Sampler(sc)
    emit({"type": "meta", "seed": seed, "speed": speed, "duration": sc["duration"], "step": sc["step"], "start": start})
    samples: list[dict] = []
    wall0: float | None = None
    for index, t in enumerate(sampler.times):
        if index:
            campaign.advance(t)
        samples.append(sampler.push({token: campaign.rows[token][index] for token in sampler.model.order}))
        if t > start and wall0 is None:
            wall0 = time.monotonic()
        if realtime and wall0 is not None:
            delay = wall0 + (t - start) / speed - time.monotonic()
            if delay > 0:
                time.sleep(delay)
        emit({"type": "sample", "sample": samples[-1]})
    done = {"summary": summarize(sc, samples), "totals": sampler.totals}
    emit({"type": "done", "t": sc["duration"], **done})
    return done


def _write(event: dict) -> None:
    sys.stdout.write(json.dumps(event, separators=(",", ":"), allow_nan=False) + "\n")
    sys.stdout.flush()


def _parse(text: str | bytes) -> Any:
    try:
        return json.loads(text)
    except (ValueError, RecursionError) as exc:  # not JSON, a number with too many digits, or nested too deeply
        raise ScenarioError(f"not JSON ({exc})") from exc


def _partition_protocol() -> int:
    worker: PartitionWorker | None = None
    max_request_bytes = 8 << 20
    while True:
        line = sys.stdin.buffer.readline(max_request_bytes + 1)
        if not line:
            return 0
        if len(line) > max_request_bytes:
            _write({"error": "partition request exceeds 8 MiB"})
            return 1
        try:
            request = _parse(line)
            if not isinstance(request, dict):
                raise ScenarioError("partition request must be a JSON object")
            op = request.get("op")
            if op == "open":
                if worker is not None:
                    raise ScenarioError("worker is already open")
                worker = PartitionWorker(
                    request.get("scenario"), request.get("plan"), request.get("part"),
                    request.get("seed"), request.get("metrics_only") is True)
                response = {"ok": True}
            elif op == "step":
                if worker is None:
                    raise ScenarioError("worker is not open")
                response = worker.step(request.get("until"), request.get("inbound", []))
            elif op == "finish":
                if worker is None:
                    raise ScenarioError("worker is not open")
                response = worker.finish()
                _write(response)
                return 0
            else:
                raise ScenarioError(f"unknown partition operation {op!r}")
            _write(response)
        except ScenarioError as exc:
            _write({"error": str(exc)})


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Seeded attack campaign simulation (scenario JSON on stdin).")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--validate", action="store_true")
    mode.add_argument("--plan", action="store_true")
    mode.add_argument("--partition", action="store_true")
    mode.add_argument("--merge", action="store_true")
    mode.add_argument("--stream", action="store_true")
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--parts", type=int, default=1, help="plan: number of entity partitions")
    parser.add_argument("--speed", type=float, default=4.0, help="stream: simulated seconds per second")
    parser.add_argument("--start", type=float, default=0.0, help="stream: simulated time to begin pacing at")
    # Accepted for the shared planner interface and checked, but unused: the
    # lookahead is the scenario's step, so every plan has the same windows.
    parser.add_argument("--window-cost", type=float, default=None,
                        help="plan: seconds each lock-step window costs between nodes (ignored)")
    args = parser.parse_args(argv)
    if args.partition:
        return _partition_protocol()
    if args.merge:
        try:
            request = _parse(sys.stdin.read(256 << 20) or "null")
            if not isinstance(request, dict):
                raise ScenarioError("merge request must be a JSON object")
            _write(merge_partition_states(request.get("scenario"), request.get("states")))
        except ScenarioError as exc:
            print(f"invalid scenario: {exc}", file=sys.stderr)
            return 1
        except Exception as exc:  # noqa: BLE001 - CLI errors must be explicit
            print(f"merge failed: {type(exc).__name__}: {exc}", file=sys.stderr)
            return 1
        return 0
    try:
        raw = _parse(sys.stdin.read(1 << 20) or "null")
        if args.validate:
            sc = validate(raw)
            windows = window_count(sc["duration"], sc["step"])
            _write({"ok": True, "kind": sc["kind"], "nodes": len(sc["nodes"]),
                    "samples": windows + 1, "windows": windows})
        elif args.plan:
            cost = args.window_cost
            if cost is not None and not (math.isfinite(cost) and 0 <= cost <= 10):
                raise ScenarioError("window cost must be between 0 and 10 seconds")
            _write(partition_plan(validate(raw), args.parts))
        elif args.seed < 0:
            raise ScenarioError("seed must be a non-negative integer")
        elif args.stream:
            stream_campaign(raw, args.seed, args.speed, _write, start=args.start)
        else:
            _write(run_replication(raw, args.seed))
    except ScenarioError as exc:
        print(f"invalid scenario: {exc}", file=sys.stderr)
        return 1
    except BrokenPipeError:
        try:
            sys.stdout = open("/dev/null", "w")
        except OSError:
            pass
        return 0
    except Exception as exc:  # noqa: BLE001 - any failure must map to exit 1
        print(f"simulation failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
