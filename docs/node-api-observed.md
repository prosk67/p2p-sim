# Observed Node API

Observed from `node/internal/api`, `node/internal/batch`, `node/internal/dispatch`, `node/internal/stats`, `node/internal/task`, `node/internal/config`, and the checked-in config files. This records the implementation's JSON tags and behavior, not an independently versioned API guarantee.

## Common Behavior

- Node routes include `/health`, `/peers`, `/run`, `/status`, `/report`, `/task`, and the network/PDES endpoints documented below.
- JSON responses use `Content-Type: application/json`. Error responses are JSON.
- `/run` rejects unknown JSON fields and caps request bodies at 1 MiB. `/task` also has a 1 MiB cap.
- The node has no authentication or TLS. Its security model assumes trusted peers and limits exposure at the network/deployment layer.
- A node's peer membership is loaded at process startup. Nodes coordinate only batches they started themselves; batch state is in memory and at most 10 recent batches are retained.

## `GET /health`

Returns `200`:

```json
{"status":"ok","node_id":"node-1","peers":3}
```

`peers` is the configured peer count, not a live healthy-peer count.

## `GET /peers`

Returns `200` with an observer ID and one entry per configured peer:

```json
{
  "node_id": "node-1",
  "peers": [
    {"id":"node-1","url":"http://node-1:8000","self":true,"healthy":true},
    {"id":"node-2","url":"http://node-2:8000","self":false,"healthy":false,"error":"connection refused"}
  ]
}
```

Each peer entry includes `id`, `url`, `self`, and `healthy`; `error` is omitted on success and present on probe failure. The endpoint reports health as seen by the responding node. Its checks run concurrently and the endpoint itself returns `200` even when peers are unhealthy.

## `POST /run`

Request fields are optional; omitted fields use the coordinating node's configured defaults (or built-in defaults if no config file is loaded):

```json
{
  "replications": 100,
  "lambda": 0.8,
  "mu": 1.0,
  "sim_time": 10000,
  "warmup_time": 1000,
  "tolerance_pct": 10,
  "base_seed": 42,
  "serial_baseline": true
}
```

`202` response:

```json
{"batch_id":"batch-node-1-20261002T120000-abcdef","status":"started","coordinator":"node-1","replications":100,"base_seed":42,"peers":3}
```

The node resolves and returns the effective replication count and seed. Default seed is current Unix milliseconds. Seeds are generated as `base_seed + task_index`.

Errors:

- `400`: malformed JSON, unknown field, or validation failure; body is `{"error":"message"}`.
- `409`: this node is already coordinating an unfinished batch; body includes `error` and the existing `batch_id`.

Observed validation: replications 2..100,000; lambda and mu positive and finite; lambda must be less than mu; `sim_time` positive and greater than `warmup_time`; warmup time may be zero; tolerance positive and finite; base seed nonnegative and must leave room for every task seed in signed 64-bit range. Unstable queues are rejected, not merely warned about.

## `GET /status[?batch_id=...]`

Without `batch_id`, returns the most recently started batch on this coordinator. Unknown or missing batch returns `404` with `{"error":"message"}`.

The response contains:

- `batch_id`, `coordinator`
- `state`: `running` or `complete`
- `phase`: `distributed`, `serial_baseline`, or `complete`
- `replications`
- embedded task counts: `pending`, `assigned`, `complete`, `failed`, `failed_attempts`
- `elapsed_seconds`
- optional `serial_baseline` counts with the same count fields

`complete` means orchestration has ended; it does not mean every task succeeded or the statistical verdict passed.

## `GET /report[?batch_id=...]`

Without `batch_id`, returns the most recent batch report on this coordinator. Unknown or missing batch returns `404` with `{"error":"message"}`. Reports can be requested while a batch is running; values are provisional and verdict is `PENDING` until the distributed phase ends.

Top-level fields are `batch_id`, `coordinator`, `state`, `phase`, `verdict`, `verdict_detail`, `params`, `replications_requested`, `base_seed`, `seed_scheme`, `tolerance_pct`, `ci_method`, `tasks`, `tasks_per_peer`, `failed_tasks`, `theoretical`, `mean_wait_time`, `mean_queue_length`, `utilization`, and `timing`.

- `params` has `lambda`, `mu`, `sim_time`, and `warmup_time`.
- `tasks` has `pending`, `assigned`, `complete`, `failed`, and `failed_attempts`.
- `tasks_per_peer` maps peer ID to count of completed results attributed to that peer; it is not an attempt/retry history.
- `failed_tasks` entries have `task_id`, `seed`, `attempts`, and `error`.
- `theoretical` has `rho`, `L`, and `W`.
- Each metric comparison is null until at least two results exist; otherwise it includes `n`, `mean`, `stddev`, `ci95_low`, `ci95_high`, `ci95_half_width`, `theoretical`, `rel_error_pct`, `tolerance_pct`, `within_tolerance`, and `theoretical_in_ci`.
- `verdict` is `PENDING`, `PASS`, or `FAIL`. `FAIL` can mean the mean missed tolerance or too few completed results; it is not a distinct node execution state.
- `timing` includes `distributed_wall_clock_seconds`, `distributed_peers`, `sum_replication_runtime_seconds`, `serial_wall_clock_seconds`, and `speedup`. The serial fields can be null. `serial_results_match_distributed` is an optional field nested under `timing`; `serial_peer` and `serial_note` are optional.

The report's sample statistics use the normal-approximation 95% interval `mean +/- 1.96 * sample_stddev / sqrt(n)`. The report identifies it as valid for `n >= 30`; it does not suppress the interval for smaller samples.

## `GET /stream` (added 2026-10-04 for the live traffic view)

Query: `lambda`, `mu` (required); `duration` (default 300), `speed` (simulated time units per wall-clock second, default 10), `seed` (default current Unix milliseconds). Bounds: ρ = λ/μ ≤ 1.5, 0 < duration ≤ 3600, λ × speed ≤ 200. Invalid parameters return `400` JSON; a node with no free simulation slot returns `503` JSON.

On success: `200 text/event-stream`. Each message is `data: <JSON>` with `type` one of `meta` (parameters and M/M/1 theory, or `null` theory when ρ ≥ 1), `arrival`, `start`, `depart`, `stats` (about four per second), `done`, or `error`. The node kills the simulation when the client disconnects.

## Network scenarios (added 2026-10-04)

- `POST /netrun` body `{scenario, replications?, base_seed?}` (replications default 30, 2..10,000). The coordinator validates the scenario with `netsim.py --validate` (`400` with the simulator's message if invalid), then dispatches tasks whose `network` field carries the scenario. `202` has the same shape as `/run`; `409` while another network batch runs on this node.
- `GET /status?batch_id=` and `GET /report?batch_id=` answer for network batches too. Status has the M/M/1 shape plus `"kind": "network"`. The report has `kind`, `verdict` (`PENDING` / `COMPLETE` / `FAIL`), `scenario`, `flows`, `links`, `routers` and `totals` as `id -> metric -> {n, mean, stddev, ci95_low, ci95_high, ci95_half_width}` (or `null`), `series` (per-bin mean and CI bands), `tasks_per_peer` and `timing.parallelism`.
- `POST /netstream` body `{scenario, speed, seed?, start?}`: one replication in real time as Server-Sent Events. With `start` > 0 the simulator fast-forwards silently to that time and sends a `seek` event (failed elements, routes, queues, per-flow counters); the packets are identical to a run from t = 0 with the same seed. Events: `meta` (with routes), `send`, `hop`, `deliver`, `drop` (with reason), `failure` (with recomputed routes), `stats` (per-link and per-router load and queue, per-flow counters), `done` (with metrics), or `error`.
- `POST /task` accepts an optional `network` field; the result then carries `network` metrics instead of the M/M/1 fields.

## Partitioned network simulation (PDES)

- `POST /pdes/plan` accepts `{scenario, parts}` and returns the deterministic router/host assignment, cut links, minimum lookahead, window count, and load. It validates the scenario and requested partition count through `netsim.py`.
- `POST /pdesrun` accepts `{scenario, parts?, base_seed?, baseline?}`. `parts` defaults to the number of healthy nodes available to the coordinator; `base_seed` defaults to current Unix milliseconds; `baseline` defaults to `true`. A successful `202` response includes `{batch_id, status:"started", coordinator, base_seed, parts}`. An active PDES coordinator returns `409` to another start request.
- `GET /status?batch_id=` and `GET /report?batch_id=` also serve PDES batches. Status reports `kind:"pdes"`, simulated time, windows, per-partition compute/wait/message/byte totals, and terminal state `complete` or `failed`. A failure report identifies `failed_node` and includes its error.
- The coordinator's `/pdes/{run}/open`, `/step`, `/finish`, and `DELETE /pdes/{run}` endpoints host worker partitions. The coordinator routes lock-step window messages to these routes on selected peers; they are internal peer APIs, not user-facing launch endpoints. Partition requests are capped at 8 MiB and worker responses at 64 MiB.
- PDES reports include the plan, partition timing, merged network metrics, and, when requested, serial-baseline metrics, equality result, and speedup.

## Partitioned threat campaigns

- `POST /attack/plan` accepts `{scenario, parts}` and returns the deterministic topology-token assignment, window count, lookahead and load through `attacksim.py --plan`. The scenario is `{kind, duration, step, seed, scale, intensity, capacity, defense, phases, nodes}`; each node is `{id, index, role, units}`.
- `POST /attackrun` accepts `{scenario, parts?, base_seed?, baseline?}` and starts a lock-step campaign. `parts: 1` runs one worker; larger values split the topology tokens across healthy nodes. A successful `202` includes `{batch_id, status:"started", coordinator, base_seed, parts}`; an active campaign coordinator returns `409`.
- `GET /attack/status` and `GET /attack/report` serve the campaign. Status reports `kind:"attack"`, simulated time, windows and per-partition timing; the report echoes the scenario and returns merged `metrics` with `samples`, `summary` and `totals`, plus the optional serial-baseline equality result and speedup.
- The coordinator's `/attack/{run}/open`, `/step`, `/finish`, and `DELETE /attack/{run}` endpoints host the worker partitions. Workers own disjoint topology tokens, send each other traffic as `outbound` records after every window, and return event counts per token; the coordinator merges the counts so the pooled result matches a single-worker run exactly.
- `POST /attackstream` body `{scenario, speed, seed?, start?}` (speed at most 60): one campaign in real time as Server-Sent Events. Events: `meta` (seed, speed, duration, step, start), one `sample` per step from t = 0 (those up to `start` arrive at once, later ones are paced), `done` (with `summary` and `totals`), or `error`. Each sample has the cumulative event count and a `log` of what the assets reported.

## `POST /task`

Node-to-node request:

```json
{"task_id":"batch-0001","seed":42,"params":{"lambda":0.8,"mu":1.0,"sim_time":10000,"warmup_time":1000}}
```

Successful `200` response fields: `task_id`, `peer_id`, `seed`, `mean_wait_time`, `mean_queue_length`, `utilization`, `packets_served`, and `runtime_seconds`.

Errors: `400` for malformed/missing task ID or simulation failure; `503` when the node is at its concurrent-task limit. Error JSON has `task_id` and `error` (the task ID may be empty for malformed input).
