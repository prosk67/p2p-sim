import copy
import json
import subprocess
import sys
import time
from pathlib import Path

import pytest

from attacksim import (
    MAX_REPORT_BYTES,
    ROW,
    Campaign,
    Model,
    PartitionWorker,
    ScenarioError,
    grid_times,
    merge_partition_states,
    partition_plan,
    report_bytes,
    run_replication,
    stream_campaign,
    summarize,
    validate,
)

SCRIPT = Path(__file__).with_name("attacksim.py")

SCENARIO = {
    "kind": "ddos",
    "duration": 60,
    "step": 0.5,
    "seed": 2026,
    "scale": 48_000,
    "intensity": 5,
    "capacity": 40,
    "defense": 60,
    "phases": [
        {"id": "recon", "at": 0},
        {"id": "arming", "at": 0.1},
        {"id": "flood", "at": 0.2},
        {"id": "detect", "at": 0.58},
        {"id": "scrub", "at": 0.7},
        {"id": "recover", "at": 0.86},
    ],
    "nodes": [
        {"id": "dc", "index": 0, "role": "target", "units": 1},
        {"id": "api", "index": 1, "role": "service", "units": 1},
        {"id": "edge-na", "index": 2, "role": "edge", "units": 1},
        {"id": "ws-na", "index": 3, "role": "endpoint", "units": 8000},
        {"id": "bot-na", "index": 4, "role": "bot", "units": 2286},
    ],
}


# Every kind of asset, several of each, so partitions have something to exchange.
ESTATE = [
    *({"id": nid, "role": role, "units": units} for nid, role, units in [
        ("dc", "target", 1), ("api", "service", 1), ("files", "service", 1),
        ("edge-na", "edge", 1), ("edge-eu", "edge", 1),
        ("ws1", "endpoint", 4000), ("ws2", "endpoint", 4000), ("ws3", "endpoint", 4001),
        ("bot-na-1", "bot", 12_000), ("bot-na-2", "bot", 12_000),
        ("bot-eu-1", "bot", 12_000), ("bot-eu-2", "bot", 12_000),
    ]),
]
KIND_INPUTS = {
    "ddos": {"scale": 48_000, "capacity": 40},
    "synflood": {"scale": 32_000, "capacity": 7},
    "worm": {"scale": 1_500, "capacity": 30},
    "exfil": {"scale": 1_500, "capacity": 0.4},
}


def _campaign(kind, **changes):
    return {**copy.deepcopy(SCENARIO), "kind": kind, **KIND_INPUTS[kind],
            "nodes": [{**node, "index": index} for index, node in enumerate(ESTATE)], **changes}


def _partitioned_metrics(scenario, parts, seed):
    """Runs a split the way the Go coordinator does, every message as JSON."""
    sc = validate(scenario)
    plan = partition_plan(sc, parts)
    workers = [PartitionWorker(scenario, plan, part, seed) for part in range(parts)]
    inbound, crossed = [[] for _ in workers], 0
    for window in range(1, plan["windows"] + 1):
        until = sc["duration"] if window == plan["windows"] else plan["lookahead"] * window
        following = [[] for _ in workers]
        for part, worker in enumerate(workers):
            for record in json.loads(json.dumps(worker.step(until, inbound[part])["outbound"])):
                assert record["link"] in plan["cut_links"]
                assert record["arrive"] > until
                following[plan["assignment"][record["to"]]].append(record)
                crossed += 1
        # The coordinator promises no particular order.
        inbound = [list(reversed(records)) for records in following]
    states = json.loads(json.dumps([worker.finish()["state"] for worker in workers]))
    return merge_partition_states(scenario, states), crossed


def _cli(args, scenario):
    return subprocess.run([sys.executable, str(SCRIPT), *args], input=json.dumps(scenario),
                          capture_output=True, text=True, timeout=120)


def test_validate_normalizes_defaults_and_sorts_nodes():
    scenario = copy.deepcopy(SCENARIO)
    scenario.pop("step")
    scenario["nodes"] = list(reversed(scenario["nodes"]))
    sc = validate(scenario)
    assert sc["step"] == 0.5
    assert [node["id"] for node in sc["nodes"]] == ["dc", "api", "edge-na", "ws-na", "bot-na"]
    assert sc["kind"] == "ddos"


@pytest.mark.parametrize("mutation, message", [
    (lambda s: s.update(kind="ransom"), "kind must be"),
    (lambda s: s.update(duration=0), "duration must be"),
    (lambda s: s.update(step=0), "step must be"),
    (lambda s: s.update(scale=0), "scale must be"),
    (lambda s: s.update(capacity=0), "capacity must be"),
    (lambda s: s.update(defense=101), "defense must be"),
    (lambda s: s.update(seed=-1), "seed must be"),
    (lambda s: s.update(nodes=[]), "nodes must be"),
    (lambda s: s["nodes"].append({"id": "dc", "index": 9, "role": "target", "units": 1}), "duplicate id"),
    (lambda s: s["nodes"].append({"id": "x", "index": 0, "role": "target", "units": 1}), "duplicate index"),
    (lambda s: s["nodes"][0].update(role="router"), "role must be"),
    (lambda s: s["phases"].append({"id": "back", "at": 0.05}), "sorted"),
    (lambda s: s["nodes"].pop(0), "at least one target"),
])
def test_validate_rejects_invalid_scenarios(mutation, message):
    scenario = copy.deepcopy(SCENARIO)
    mutation(scenario)
    with pytest.raises(ScenarioError, match=message):
        validate(scenario)


def _with(old, new):
    text = json.dumps(SCENARIO)
    assert old in text
    return text.replace(old, new, 1)


UNREADABLE = {
    "a 5,000-digit seed": _with('"seed": 2026', '"seed": ' + "9" * 5_000),
    "100,000 nested arrays": "[" * 100_000,
    "no JSON": "{",
}
EXTREME = {
    "capacity 1e-320": _with('"capacity": 40', '"capacity": 1e-320'),
    "duration 1e-310": _with('"duration": 60', '"duration": 1e-310'),
    "step 1e-310": _with('"step": 0.5', '"step": 1e-310'),
    "a 401-digit scale": _with('"scale": 48000', '"scale": 1' + "0" * 400),
    "a 400-digit seed": _with('"seed": 2026', '"seed": ' + "9" * 400),
    "a 4,000-digit seed": _with('"seed": 2026', '"seed": ' + "9" * 4_000),
    "seed 2^63": _with('"seed": 2026', f'"seed": {2**63}'),
    "index 2^63": _with('"index": 0', f'"index": {2**63}'),
    "half a surrogate pair as a node id": _with('"dc"', r'"\ud800"'),
    "half a surrogate pair as a phase id": _with('"recon"', r'"\ud800"'),
}


def _cli_text(args, text):
    return subprocess.run([sys.executable, str(SCRIPT), *args], input=text, capture_output=True, text=True, timeout=10)


@pytest.mark.parametrize("args", [["--validate"], ["--seed", "1"]], ids=["validate", "run"])
@pytest.mark.parametrize("name", [*EXTREME, *UNREADABLE])
def test_cli_refuses_extreme_and_unreadable_scenarios(name, args):
    result = _cli_text(args, {**EXTREME, **UNREADABLE}[name])
    assert (result.returncode, result.stdout) == (1, "")
    assert result.stderr.startswith("invalid scenario: ")


@pytest.mark.parametrize("name", UNREADABLE)
def test_merge_and_partition_refuse_unreadable_requests(name):
    merged = _cli_text(["--merge"], UNREADABLE[name])
    assert (merged.returncode, merged.stdout) == (1, "")
    assert merged.stderr.startswith("invalid scenario: ")
    # A worker answers every request, so that its coordinator learns what was wrong.
    worker = _cli_text(["--partition"], UNREADABLE[name] + "\n")
    assert worker.returncode == 0, worker.stderr
    assert "not JSON" in json.loads(worker.stdout)["error"]


@pytest.mark.parametrize("kind", KIND_INPUTS)
@pytest.mark.parametrize("change", [
    {"duration": 0.5}, {"duration": 0.001, "step": 0.001}, {"capacity": 1e-6}, {"seed": 2**63 - 1},
], ids=str)
def test_the_smallest_and_largest_accepted_inputs_run(kind, change):
    result = _cli_text(["--seed", "1"], json.dumps(_campaign(kind, **change)))
    assert result.returncode == 0, result.stderr
    metrics = json.loads(result.stdout, parse_constant=pytest.fail)["metrics"]
    assert metrics["samples"][-1]["t"] == change.get("duration", 60)


def test_a_campaign_whose_report_would_be_too_large_is_refused():
    with pytest.raises(ScenarioError, match="report would take"):
        validate(_campaign("ddos", duration=3600, step=0.03))


def _renamed(kind, char, **changes):
    scenario = _campaign(kind, **changes)
    for index, node in enumerate(scenario["nodes"]):
        node["id"] = f"{index:02}".ljust(64, char)
    return scenario


@pytest.mark.parametrize("scenario", [
    _campaign("ddos", duration=3600, step=0.13),  # close to the limit
    _renamed("exfil", "<"), _renamed("worm", "&"), _renamed("ddos", ">"), _renamed("synflood", "\U0001f600"),
    _campaign("ddos", phases=[{"id": "\U0001f600" * 64, "at": 0}]),
    _campaign("worm", phases=[{"id": "<" * 64, "at": 0}]),
], ids=["close to the limit", "<", "&", ">", "emoji", "emoji phase", "< phase"])
def test_a_report_stays_below_its_estimate(scenario):
    def encoded(value):  # as Go writes it
        text = json.dumps(value, separators=(",", ":"))
        return len(text) + 5 * sum(text.count(char) for char in "<>&")
    sc = validate(scenario)
    campaign = Campaign(sc, 1)
    campaign.advance(sc["duration"])
    metrics, state = encoded(campaign.metrics()), encoded(campaign.state())
    estimate = report_bytes(len(campaign.times), sc["nodes"], sc["phases"])
    # A split checked against one node reports the metrics twice.
    assert max(2 * metrics, metrics + state) < estimate <= MAX_REPORT_BYTES


def test_replication_is_deterministic_and_covers_the_grid():
    first = run_replication(SCENARIO, 7)["metrics"]
    second = run_replication(SCENARIO, 7)["metrics"]
    assert first == second
    assert first["samples"][0]["t"] == 0
    assert first["samples"][-1]["t"] == SCENARIO["duration"]
    assert len(first["samples"]) == SCENARIO["duration"] / SCENARIO["step"] + 1
    assert first["summary"]["peakThreat"] > 50
    # Every sample describes every topology token.
    assert all(set(sample["nodes"]) == {node["id"] for node in SCENARIO["nodes"]}
               for sample in first["samples"])


def test_the_seed_drives_the_campaign():
    for kind in KIND_INPUTS:
        first, second = (run_replication(_campaign(kind), seed)["metrics"] for seed in (1, 2))
        assert first["samples"] != second["samples"], kind
        assert first["totals"]["events"] > 1000, kind


def test_a_flood_overflows_the_queue_and_customers_pay():
    flood = run_replication(_campaign("ddos", defense=0), 1)["metrics"]
    assert flood["summary"]["peakLoadRatio"] > 1.3
    assert min(sample["availability"] for sample in flood["samples"]) < 75
    # The queue holds one second of work, so waiting is bounded by it.
    worst = max(sample["latencyMs"] for sample in flood["samples"])
    assert 900 < worst < 1100
    totals = flood["totals"]
    assert totals["legit_failed"] > 0
    # What is missing is still on its way when the campaign ends.
    assert 0 <= totals["legit_sent"] - totals["legit_served"] - totals["legit_failed"] < 100
    roomy = run_replication(_campaign("ddos", defense=0, capacity=400), 1)["metrics"]
    assert roomy["totals"]["legit_failed"] == 0
    assert roomy["summary"]["peakImpact"] == 0


def test_a_full_connection_table_makes_clients_retry():
    metrics = run_replication(_campaign("synflood", defense=0), 1)["metrics"]
    assert metrics["summary"]["peakImpact"] > 10
    # A client that got in on its second or third try waited 1 s or 3 s.
    waits = {round(sample["latencyMs"]) for sample in metrics["samples"]}
    assert waits <= {12, 1012, 3012} and len(waits) > 1


def test_customers_who_retry_are_counted_once_without_edges():
    scenario = _campaign("synflood", defense=0, capacity=2)
    scenario["nodes"] = [node for node in scenario["nodes"] if node["role"] != "edge"]
    totals = run_replication(scenario, 1)["metrics"]["totals"]
    assert totals["legit_failed"] > 1000
    # What is missing is still waiting to retry when the campaign ends.
    assert 0 <= totals["legit_sent"] - totals["legit_served"] - totals["legit_failed"] < 400


def test_a_worm_spreads_host_by_host_until_isolated():
    exposed = run_replication(_campaign("worm", defense=0), 1)["metrics"]
    infected = [sample["compromised"] for sample in exposed["samples"]]
    assert infected == sorted(infected) and infected[0] == 0
    assert infected[-1] > 0.9 * 1_500
    assert exposed["totals"]["infections"] >= infected[-1]
    contained = run_replication(_campaign("worm", defense=100, capacity=500), 1)["metrics"]
    assert contained["samples"][-1]["compromised"] < infected[-1]
    assert contained["summary"]["blockedPct"] == 100
    # A slower SOC isolates fewer hosts before the campaign ends.
    slow = run_replication(_campaign("worm", defense=100, capacity=10), 1)["metrics"]
    assert slow["summary"]["blockedPct"] < 50


def test_exfiltration_leaves_through_the_inspected_egress():
    leaked = [run_replication(_campaign("exfil", defense=defense), 1)["metrics"] for defense in (0, 100)]
    for metrics in leaked:
        impact = [sample["impact"] for sample in metrics["samples"]]
        assert impact == sorted(impact)
        assert metrics["summary"]["exfiltratedGb"] == impact[-1]
        # Nothing leaves before the upload phase.
        assert max(sample["impact"] for sample in metrics["samples"] if sample["t"] < 0.42 * 60) == 0
    assert leaked[0]["summary"]["exfiltratedGb"] > leaked[1]["summary"]["exfiltratedGb"] > 0
    assert leaked[0]["totals"]["attack_blocked"] == 0 < leaked[1]["totals"]["attack_blocked"]
    # With room at the egress, every upload counted as sent is blocked or leaked, bar a few still on the way.
    roomy = _campaign("exfil", defense=100, capacity=10)
    metrics = run_replication(roomy, 1)["metrics"]
    chunk_gb = Model(validate(roomy)).attack_volume / 8
    arrived = metrics["totals"]["attack_blocked"] + metrics["summary"]["exfiltratedGb"] / chunk_gb
    assert arrived == pytest.approx(metrics["totals"]["attack_sent"], abs=20)


def test_a_full_egress_does_not_lower_the_offered_load():
    def loads(capacity):
        samples = run_replication(_campaign("exfil", defense=0, capacity=capacity), 1)["metrics"]["samples"]
        return [sample["attackLoad"] for sample in samples]
    # The same uploads ask for the link, whether it has room for them or not.
    assert loads(0.1) == loads(10)


def test_metrics_say_which_meaning_their_figures_have():
    assert run_replication(SCENARIO, 1)["metrics"]["revision"] == 2


def test_defence_cuts_the_damage_of_a_flood():
    def damage(kind, defense):
        samples = run_replication(_campaign(kind, defense=defense), 1)["metrics"]["samples"]
        return sum(sample["impact"] for sample in samples)
    for kind in ("ddos", "synflood"):
        assert damage(kind, 100) < damage(kind, 0), kind


def test_the_log_tells_what_happened_when_it_happened():
    metrics = run_replication(_campaign("ddos"), 1)["metrics"]
    entries = [(sample["t"], entry) for sample in metrics["samples"] for entry in sample["log"]]
    assert any("queue is full" in entry["text"] and entry["node"] == "dc" for _, entry in entries)
    for t, entry in entries:
        assert t - SCENARIO["step"] <= entry["t"] <= t
        assert entry["node"] in {node["id"] for node in ESTATE}


@pytest.mark.parametrize("name, parts, fits", [
    ("h{}", 8, True), ("<<<<<<<<<<<<{:03d}", 3, False), ("workstation-group-{:03d}", 8, False),
], ids=["short ids", "ids that Go escapes", "long ids"])
def test_a_plan_too_large_for_the_gateway_is_refused(name, parts, fits):
    nodes = [{"id": name.format(index) if index else "dc", "index": index, "units": 1,
              "role": "endpoint" if index else "target"} for index in range(496)]
    sc = validate({**SCENARIO, "kind": "worm", "duration": 10, "nodes": nodes})
    if fits:
        assert partition_plan(sc, parts)["cut_links"]
    else:
        with pytest.raises(ScenarioError, match="plan would take"):
            partition_plan(sc, parts)


def test_partition_plan_is_deterministic_balanced_and_complete():
    scenario = validate(SCENARIO)
    first = partition_plan(scenario, 2)
    assert first == partition_plan(scenario, 2)
    assert set(first["assignment"]) == {node["id"] for node in scenario["nodes"]}
    assert sum(first["load"]) == len(scenario["nodes"])
    assert first["lookahead"] == scenario["step"]
    assert first["windows"] == scenario["duration"] / scenario["step"]
    assert partition_plan(scenario, 1)["cut_links"] == []
    # Every part gets an asset, up to one asset per part.
    for kind in KIND_INPUTS:
        estate = validate(_campaign(kind))
        for parts in range(1, len(ESTATE) + 1):
            plan = partition_plan(estate, parts)
            assert min(plan["load"]) >= 1 and sum(plan["load"]) == len(ESTATE)
            assert plan["cut_links"] == sorted(
                f"{a}>{b}" for a, b in Model(estate).routes if plan["assignment"][a] != plan["assignment"][b])
    with pytest.raises(ScenarioError, match="exceeds"):
        partition_plan(scenario, 6)
    with pytest.raises(ScenarioError, match="positive"):
        partition_plan(scenario, 0)


@pytest.mark.parametrize("kind", KIND_INPUTS)
def test_a_split_equals_one_worker_exactly(kind):
    scenario = _campaign(kind)
    single = json.loads(json.dumps(run_replication(scenario, 3)["metrics"]))
    for parts in (1, 2, 3, 5, len(ESTATE)):
        metrics, crossed = _partitioned_metrics(scenario, parts, 3)
        assert metrics == single, f"{parts} parts"
        assert (crossed > 0) == (parts > 1)


def test_a_split_equals_one_worker_when_the_egress_drops_uploads():
    scenario = _campaign("exfil", scale=9_000, capacity=0.5)
    single = json.loads(json.dumps(run_replication(scenario, 3)["metrics"]))
    assert min(sample["availability"] for sample in single["samples"]) < 100
    for parts in (2, 5, len(ESTATE)):
        assert _partitioned_metrics(scenario, parts, 3)[0] == single, f"{parts} parts"


def test_a_split_equals_one_worker_without_edges():
    scenario = _campaign("synflood", defense=0, capacity=2)
    scenario["nodes"] = [node for node in scenario["nodes"] if node["role"] != "edge"]
    single = json.loads(json.dumps(run_replication(scenario, 3)["metrics"]))
    for parts in (2, 5, len(scenario["nodes"])):
        assert _partitioned_metrics(scenario, parts, 3)[0] == single, f"{parts} parts"


def test_a_split_equals_one_worker_on_an_uneven_grid():
    scenario = _campaign("ddos", duration=20.3, step=0.7)
    assert _partitioned_metrics(scenario, 3, 5)[0] == json.loads(json.dumps(run_replication(scenario, 5)["metrics"]))


@pytest.mark.parametrize("duration, step", [(261, 0.009), (1080, 0.036), (2061.8, 0.122)])
def test_the_sample_grid_never_repeats_a_time(duration, step):
    # These divide to just above a whole number of steps.
    times = grid_times({"duration": duration, "step": step})
    assert all(before < after for before, after in zip(times, times[1:]))
    assert times[-1] == duration


def test_a_campaign_on_a_rounded_grid_runs_to_its_end():
    metrics = run_replication(_campaign("worm", duration=2061.8, step=0.122, scale=50), 1)["metrics"]
    assert metrics["samples"][-1]["t"] == 2061.8


@pytest.mark.parametrize("kind", ["worm", "exfil"])
@pytest.mark.parametrize("scale", [1, 2])
def test_empty_subnets_are_left_alone(kind, scale):
    # Fewer hosts than subnets: the intruder starts, and spreads, where there are hosts.
    scenario = _campaign(kind, scale=scale, intensity=10)
    for seed in range(8):
        metrics = run_replication(scenario, seed)["metrics"]
        assert 1 <= metrics["totals"]["infections"]
        assert metrics["samples"][-1]["compromised"] <= scale + 1e-6
    assert _partitioned_metrics(scenario, 3, 7)[0] == json.loads(json.dumps(metrics))


def test_a_worker_runs_only_its_own_assets():
    scenario = _campaign("ddos")
    plan = partition_plan(validate(scenario), 2)
    events = ROW.index("events")
    done = []
    for part in range(2):
        worker = PartitionWorker(scenario, plan, part, 3)
        reply = worker.step(scenario["duration"], [])
        rows = worker.finish()["state"]["rows"]
        assert set(rows) == {nid for nid, owner in plan["assignment"].items() if owner == part}
        assert reply["events"] == sum(row[events] for asset in rows.values() for row in asset)
        done.append(reply["events"])
    whole = run_replication(scenario, 3)["metrics"]["totals"]["events"]
    assert all(0 < events < whole for events in done)


def test_worker_rejects_bad_records_and_bad_steps():
    scenario = _campaign("ddos")
    plan = partition_plan(validate(scenario), 2)
    owner = plan["assignment"]
    link = plan["cut_links"][0]
    source, target = link.split(">")
    record = {"flow": "attack", "seq": 1, "born": 0.1, "link": link, "from": source, "to": target,
              "start": 0.1, "arrive": 0.7, "hops": 0}
    worker = PartitionWorker(scenario, plan, owner[target], 3)
    for change, message in [
        ({"flow": "gossip"}, "unknown kind"), ({"seq": 0}, "sequence number"),
        ({"arrive": "soon"}, "finite numbers"), ({"arrive": float("nan")}, "finite numbers"),
        ({"arrive": 10**400}, "finite numbers"),
        ({"to": "ws1"}, "no route"), ({"from": target, "to": source}, "no route|different partition"),
    ]:
        with pytest.raises(ScenarioError, match=message):
            worker.step(0.5, [{**record, **change}])
    with pytest.raises(ScenarioError, match="missing a required field"):
        worker.step(0.5, [{"to": target}])
    with pytest.raises(ScenarioError, match="different partition"):
        PartitionWorker(scenario, plan, owner[source], 3).step(0.5, [record])
    worker.step(1.0, [record])
    with pytest.raises(ScenarioError, match="in the worker's past"):
        worker.step(1.5, [record])
    with pytest.raises(ScenarioError, match="greater than"):
        worker.step(1.0, [])
    with pytest.raises(ScenarioError, match="cannot finish"):
        worker.finish()
    worker.step(SCENARIO["duration"], [])
    worker.finish()
    with pytest.raises(ScenarioError, match="already finished"):
        worker.step(SCENARIO["duration"], [])


def test_merge_rejects_missing_or_repeated_tokens():
    plan = partition_plan(validate(SCENARIO), 2)
    workers = [PartitionWorker(SCENARIO, plan, part, 3) for part in range(2)]
    for worker in workers:
        worker.step(SCENARIO["duration"], [])
    states = [worker.finish()["state"] for worker in workers]
    with pytest.raises(ScenarioError, match="missing nodes"):
        merge_partition_states(SCENARIO, states[:1])
    with pytest.raises(ScenarioError, match="repeats node"):
        merge_partition_states(SCENARIO, [states[0], states[0]])
    # A node that still runs the older formula model answers with samples.
    with pytest.raises(ScenarioError, match="same version"):
        merge_partition_states(SCENARIO, [states[0], {"samples": []}])


def test_the_live_stream_emits_the_samples_of_a_stored_run():
    scenario = _campaign("worm", duration=20)
    stored = run_replication(scenario, 9)["metrics"]
    for start in (0.0, 12.0):
        events = []
        stream_campaign(scenario, 9, 4, events.append, realtime=False, start=start)
        assert events[0]["type"] == "meta" and events[0]["start"] == start
        assert [event["sample"] for event in events[1:-1]] == stored["samples"]
        assert events[-1] == {"type": "done", "t": 20, "summary": stored["summary"], "totals": stored["totals"]}
    for speed, start in ((0, 0), (float("inf"), 0), (61, 0), (4, 20), (4, -1)):
        with pytest.raises(ScenarioError):
            stream_campaign(scenario, 9, speed, lambda _event: None, realtime=False, start=start)


def test_the_live_stream_is_paced_and_fast_forwards_to_start():
    scenario = _campaign("ddos", duration=10)
    arrived = []
    began = time.monotonic()
    stream_campaign(scenario, 9, 10, lambda event: arrived.append((time.monotonic() - began, event)), start=5)
    before = [at for at, event in arrived if event["type"] == "sample" and event["sample"]["t"] <= 5]
    assert arrived[-1][0] - before[-1] == pytest.approx(0.5, abs=0.2)


def test_cli_modes():
    ok = _cli(["--validate"], SCENARIO)
    assert ok.returncode == 0, ok.stderr
    summary = json.loads(ok.stdout)
    assert summary["ok"] is True and summary["nodes"] == 5
    assert summary["samples"] == SCENARIO["duration"] / SCENARIO["step"] + 1

    run = _cli(["--seed", "7"], SCENARIO)
    assert run.returncode == 0, run.stderr
    lines = run.stdout.splitlines()
    assert len(lines) == 1 and json.loads(lines[0])["seed"] == 7

    plan = _cli(["--plan", "--parts", "2"], SCENARIO)
    assert plan.returncode == 0, plan.stderr
    assert sum(json.loads(plan.stdout)["load"]) == 5
    # The node passes --window-cost to every planner; attack plans ignore it.
    costed = _cli(["--plan", "--parts", "2", "--window-cost", "0.05"], SCENARIO)
    assert costed.returncode == 0, costed.stderr
    assert json.loads(costed.stdout) == json.loads(plan.stdout)
    assert _cli(["--plan", "--parts", "2", "--window-cost", "-1"], SCENARIO).returncode == 1

    live = _cli(["--stream", "--seed", "7", "--speed", "60", "--start", "55"], SCENARIO)
    assert live.returncode == 0, live.stderr
    events = [json.loads(line) for line in live.stdout.splitlines()]
    assert [event["type"] for event in events[:2]] == ["meta", "sample"] and events[-1]["type"] == "done"
    assert events[-1]["summary"] == json.loads(lines[0])["metrics"]["summary"]
    assert _cli(["--stream", "--seed", "7", "--speed", "0"], SCENARIO).returncode == 1

    bad = _cli(["--validate"], {"kind": "ddos"})
    assert bad.returncode == 1 and bad.stdout == "" and "invalid scenario" in bad.stderr


def test_partition_and_merge_cli_round_trip():
    # One part, so no records cross between the two processes.
    plan = partition_plan(validate(SCENARIO), 1)
    requests = [
        {"op": "open", "scenario": SCENARIO, "plan": plan, "part": 0, "seed": 4},
        {"op": "step", "until": SCENARIO["duration"], "inbound": []},
        {"op": "finish"},
    ]
    replies = []
    for metrics_only in (False, True):
        requests[0]["metrics_only"] = metrics_only
        result = subprocess.run([sys.executable, str(SCRIPT), "--partition"],
                                input="".join(json.dumps(request) + "\n" for request in requests),
                                capture_output=True, text=True, timeout=60)
        assert result.returncode == 0, result.stdout + result.stderr
        opened, stepped, finished = [json.loads(line) for line in result.stdout.splitlines()]
        assert opened == {"ok": True}
        assert stepped["outbound"] == [] and stepped["events"] > 1000
        replies.append(finished)
    assert "state" not in replies[1]
    merged = _cli(["--merge"], {"scenario": SCENARIO, "states": [replies[0]["state"]]})
    assert merged.returncode == 0, merged.stderr
    single = json.loads(json.dumps(run_replication(SCENARIO, 4)["metrics"]))
    assert json.loads(merged.stdout) == replies[0]["metrics"] == replies[1]["metrics"] == single


def test_summary_describes_the_samples():
    metrics = run_replication(SCENARIO, 3)["metrics"]
    summary, samples = metrics["summary"], metrics["samples"]
    assert summary["peakThreat"] == max(sample["threat"] for sample in samples)
    assert summary["peakLoadRatio"] == max(sample["loadRatio"] for sample in samples)
    assert summary["recoverySeconds"] is None or summary["recoverySeconds"] >= 0
    assert samples[-1]["events"] == metrics["totals"]["events"]


# u: service is up. d: it is down. D: down, at the worst moment. The same cases, with
# the same results, are in web/src/lib/attack.test.ts.
@pytest.mark.parametrize("shape, seconds", [
    ("uuuuuuuuuu", 0),  # never failed
    ("uuDduuuuuu", 1),  # back for good
    ("uuDduddddd", None),  # one good sample, then down to the end
    ("uuDuuduuuu", 2),  # a dip after the first return
    ("uuDdddduuu", None),  # back too late to call it settled
    ("uuDuuuuuud", None),  # down at the last sample
])
def test_recovery_means_that_service_stayed_up(shape, seconds):
    samples = [{"t": index / 2, "loadRatio": 0.2, "availability": 100 if mark == "u" else 50,
                "threat": {"u": 0, "d": 60, "D": 90}[mark], "impact": 0, "compromised": 0, "blockedTotal": 0}
               for index, mark in enumerate(shape)]
    assert summarize({"kind": "ddos", "duration": 30, "step": 0.5}, samples)["recoverySeconds"] == seconds


def test_recovery_counts_from_the_worst_moment_without_service():
    # A theft may be most threatening after its load has dropped.
    samples = [{"t": t, "loadRatio": load, "availability": 100, "threat": threat, "impact": 0, "compromised": 0, "blockedTotal": 0}
               for t, load, threat in [(0, 0.1, 0), (1, 1.5, 50), (2, 1.2, 40), (3, 0.5, 60), (4, 0.5, 60), (5, 0.5, 60)]]
    summary = summarize({"kind": "exfil", "duration": 30, "step": 1}, samples)
    assert (summary["peakThreat"], summary["recoverySeconds"]) == (60, 2)


def test_time_over_capacity_counts_a_short_last_interval_at_its_length():
    # Samples at 0, 2.5, 5 and 7 s, all but the first over capacity.
    metrics = run_replication(_campaign("exfil", duration=7, step=2.5, capacity=0.05), 1)["metrics"]
    assert [sample["loadRatio"] > 1 for sample in metrics["samples"]] == [False, True, True, True]
    assert metrics["summary"]["timeAboveCapacity"] == 7


def test_the_worst_moment_of_a_saturated_flood_is_its_heaviest_load():
    # The threat index stops at 100, so a heavy flood holds it there for a while.
    metrics = run_replication(_campaign("ddos", capacity=20), 1)["metrics"]
    samples = metrics["samples"]
    top = [sample for sample in samples if sample["threat"] == 100]
    heaviest = max(top, key=lambda sample: sample["loadRatio"])
    assert len(top) > 10 and heaviest["t"] > top[0]["t"]
    recovered = next(sample for sample in samples
                     if sample["t"] >= heaviest["t"] and sample["loadRatio"] < 0.95 and sample["availability"] > 99)
    assert metrics["summary"]["recoverySeconds"] == recovered["t"] - heaviest["t"]


@pytest.mark.parametrize("kind", ["ddos", "synflood", "exfil"])
def test_the_blocked_share_covers_the_whole_attack(kind):
    metrics = run_replication(_campaign(kind, defense=100), 1)["metrics"]
    totals, summary = metrics["totals"], metrics["summary"]
    assert summary["blockedPct"] == pytest.approx(100 * totals["attack_blocked"] / totals["attack_sent"], abs=1e-3)
    # Filtering starts late, so far less is stopped than while it is at full strength.
    assert 0 < summary["blockedPct"] < max(sample["blocked"] for sample in metrics["samples"])


def test_the_blocked_share_is_measured_in_a_slow_exfiltration():
    # An hour-long upload sends fewer than two chunks per second.
    metrics = run_replication(_campaign("exfil", defense=100, capacity=10, duration=3600), 1)["metrics"]
    assert max(sample["blocked"] for sample in metrics["samples"]) == 100


def test_earlier_detection_limits_the_damage():
    def run(kind, detect):
        return run_replication(_campaign(kind, detect=detect), 1)["metrics"]
    for kind in ("ddos", "synflood"):
        early, late = (sum(s["impact"] for s in run(kind, detect)["samples"]) for detect in (0.3, 0.7))
        assert early < late, kind
    assert run("exfil", 0.3)["summary"]["exfiltratedGb"] < run("exfil", 0.7)["summary"]["exfiltratedGb"]
    worm = [run("worm", detect)["totals"]["workstations_infected"] for detect in (0.3, 0.7)]
    assert worm[0] < worm[1]


@pytest.mark.parametrize("kind", ["ddos", "synflood", "worm", "exfil"])
def test_a_scenario_without_a_detection_time_uses_the_default_of_its_kind(kind):
    default = {"ddos": 0.58, "synflood": 0.55, "worm": 0.64, "exfil": 0.70}[kind]
    assert run_replication(_campaign(kind), 1)["metrics"] == run_replication(_campaign(kind, detect=default), 1)["metrics"]


def test_isolated_workstations_serve_nobody_until_they_are_rebuilt():
    # Everything is isolated at once at 18 s, and is back 0.22 * 60 s later, clean and immune.
    metrics = run_replication(_campaign("worm", defense=100, detect=0.3, capacity=1e6), 1)["metrics"]
    at = {sample["t"]: sample for sample in metrics["samples"]}
    assert at[17.5]["availability"] > 50 and at[17.5]["compromised"] > 0
    assert at[25]["availability"] == 0 and at[25]["blocked"] == 100
    assert at[40]["availability"] == 100 and at[40]["compromised"] == 0
    assert at[60]["compromised"] == 0 and at[60]["blocked"] == 100
    assert metrics["summary"]["blockedPct"] == 100
    # The hosts that fell are still counted after they were rebuilt.
    assert metrics["totals"]["workstations_infected"] == max(s["compromised"] for s in metrics["samples"]) > 0


def test_workstations_are_counted_in_real_hosts():
    metrics = run_replication(_campaign("exfil", scale=9_000), 1)["metrics"]
    assert metrics["totals"]["workstations_infected"] == round(metrics["samples"][-1]["compromised"]) > 3_000
