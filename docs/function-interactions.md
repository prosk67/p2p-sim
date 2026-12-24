# p2p-sim: how the functions interact

As of 2026-11-26, commit `d5b9b59` (main). The GUI section was updated on 2026-11-29 for the redesign in `e38b166`; the backend sections are unchanged. Paths are relative to the repo root.

## Overview

p2p-sim has four layers, and each one talks only to the layer below it. The browser GUI calls the gateway. The gateway calls any node. A node calls its peers and runs Python simulators as subprocesses. There is no permanent coordinator: whichever node receives a run request coordinates that run, and it sends work to every node in the static peer list, itself included.

| Layer | Language | Lives in | Talks to | Over |
| --- | --- | --- | --- | --- |
| GUI | React + TypeScript | `web/` | Gateway | HTTP JSON + SSE, same origin |
| Gateway | Go | `gateway/` | Any node; SQLite | HTTP; `modernc.org/sqlite` |
| Node pool | Go | `node/` | Peer nodes; simulators | HTTP (`/task`, `/pdes/*`, `/attack/*`); subprocess |
| Simulators | Python + SimPy | `sim/` | Nothing (leaf) | JSON on stdin/stdout |

Four rules hold the design together:

- **Seeds fix every result.** Replication *i* uses `seed = base_seed + i`, and netsim gives each router and flow its own RNG stream (`_entity_rng`). Resubmitting the same seed reproduces a run bit for bit, which is the whole failover story.
- **Run state lives only on the coordinator.** The gateway polls it and keeps snapshots. If the coordinator dies, the gateway marks the run `coordinator_lost`.
- **503 means busy, not failed.** A node that is out of slots refuses at once. The dispatcher requeues that task without charging a retry attempt.
- **Go orchestrates, Python simulates.** The two share only a JSON-on-stdio contract: stdout carries only JSON, and exit 1 means bad input or failure.

## Architecture at a glance

```
┌─ Browser GUI (web/, React + Vite) ───────────────────────────────────────────┐
│  Pages                     ApiClient                  Streams and polling    │
│  Launch, Network, Live,    HttpApiClient or mock      readEventStream,       │
│  Report                                               startPolling           │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ HTTP JSON + SSE, same origin
┌─ Gateway (gateway/, Go): validates, submits, polls, stores ──────────────────┐
│  server               runs                nodeclient           store         │
│  routes, middleware   Create, trackLoop   typed node calls     SQLite history│
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ HTTP to the chosen coordinator
┌─ Node pool (node/, Go): the receiving node coordinates ──────────────────────┐
│                                         to peers: POST /task and /pdes/*/step│
│  batch / netbatch   ◀──  HTTP handler chain  ──▶  pdes.Manager               │
│  M/M/1 + network         guard, pdes,             lock-step window loop      │
│  batches                 network, api                                        │
│        │                                               │                     │
│        ▼                                               ▼                     │
│  dispatch           ──▶  worker.Executor      ◀──  pdes.Host                 │
│  queue, retry,           slots; 503 when full      partition sessions        │
│  peer routing            (shared by all work)                                │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ subprocess, JSON on stdin and stdout
┌─ Simulators (sim/, Python + SimPy): one process per task or partition ───────┐
│  simulate.py               netsim.py                  attacksim.py           │
│  M/M/1 replica, stream     network, plan, partition   threat campaigns       │
└──────────────────────────────────────────────────────────────────────────────┘
```

Each layer calls only the one below. Inside a node, both batch managers and the PDES host draw on the same `worker.Executor` slots, which is why a busy node can refuse any kind of work with one 503.

## Component map

The node is built from 13 small Go packages that `node/cmd/node/main.go` (`run`) wires together at startup. The gateway is six packages wired the same way in `gateway/cmd/gateway/main.go`. Nothing is discovered at runtime: every dependency is passed in as a constructor argument, which is why the Go tests can swap in fakes without Docker or Python.

### Node packages (`node/internal/`)

| Package | What it owns | Key entry points | Used by |
| --- | --- | --- | --- |
| `config` | `node.yaml` plus upper-case env overrides | `Load`, `applyEnv`, `Validate` | `main.run` |
| `peers` | Static peer list `[{id,url}]` | `Load`, `Parse` | `main.run`; node refuses to start if `NODE_ID` is missing |
| `guard` | Host allow-list, cross-site check, pool token | `Handler`, `Transport.RoundTrip`, `HostAllowed`, `CrossSite` | Wraps every inbound request; signs every outbound peer call |
| `task` | `Task`, `Result`, `ErrBusy` | types only | `dispatch`, `worker`, `sim`, `api` |
| `sim` | Python subprocess wrappers | `SimRunner.Run`, `Streamer.Stream`, `Network.Validate/Plan/Merge/Stream` | `worker`, `api`, `netbatch`, `pdes` |
| `worker` | Slot semaphore (`max_concurrent_tasks`) | `Executor.Execute`, `Acquire`, `Streams().Acquire` | `api` (`/task`), `dispatch.LocalClient`, `pdes.Host`, `resources` |
| `dispatch` | Coordinator-side task queue, retries, peer routing | `Dispatcher.Run`, `RoutingClient`, `Tracker`, `CoordinatorSlot`, `GenerateTasks` | `batch`, `netbatch`, `pdes` (health checks) |
| `batch` | M/M/1 batch lifecycle and report | `Manager.Start`, `execute`, `runSerialBaseline`, `Batch.Report` | `api.NewHandler` |
| `netbatch` | Network replication batches | `Manager.Start`, `execute`, `Batch.Report` | `api.NetworkHandler` |
| `stats` | Mean, stddev, 95% CI, M/M/1 theory | `Summarize`, `MM1`, `Compare` | `batch` |
| `pdes` | Partitioned (lock-step) runs: coordinator, host, worker | `Manager.Start/execute`, `Host.Open/Step/Finish`, `ProcessWorker.exchange` | `main.run` (twice: network and attack) |
| `api` | HTTP handlers for M/M/1, network and live streams | `NewHandler`, `NetworkHandler`, `StreamHandler` | `main.run` handler chain |
| `resources` | cgroup CPU, memory, network and PID sampler | `Sampler.Run`, `Snapshot` | `GET /resources` |

### Gateway packages (`gateway/internal/`)

| Package | What it owns | Key entry points | Used by |
| --- | --- | --- | --- |
| `config` | Env settings; hot-reloading peer file | `LoadSettings`, `NewPeerSource`, `PeerSource.Peers/Lookup`, `LoadDefaults` | `main.run`, `runs`, `server` |
| `nodeclient` | Typed HTTP client for every node endpoint | `Run`, `NetRun`, `PDESRun`, `AttackRun`, `Status`, `Report`, `Health`, `Peers`, `Resources`, `OpenStream` | `runs`, `aggregate`, `server` |
| `aggregate` | One cluster snapshot | `Cluster`, `probe` | `server.cluster` |
| `store` | SQLite run history | `Open`, `Insert`, `Update`, `Get`, `List`, `ListByState`, `Prune` | `runs` |
| `runs` | Validate, submit, track, cache runs | `Create`, `Resume`, `track`, `trackLoop`, `pollOnce`, `Status`, `Report` | `server` |
| `server` | Routes, middleware, static GUI, SSE relay | `Handler`, `createRun`, `relaySSE`, `guard`, `auth` | `main.run` |

The Python side is three scripts with no imports between them: `sim/simulate.py` (M/M/1), `sim/netsim.py` (packet network) and `sim/attacksim.py` (threat campaigns). The last two share one CLI and one partition protocol, so the same Go `pdes` package drives both.

## Key call flows

Every run kind follows the same outline: the gateway validates and submits, the chosen node coordinates, the gateway polls, and a terminal state fetches and stores the report.

### 1. M/M/1 replication batch (the base case)

1. **GUI** `LaunchPage` calls `ApiClient.createRun(coordinator, params)` → `POST /api/runs`.
2. **Gateway** `server.createRun` → `decodeJSONLimit` → `runs.Manager.Create`.
    1. `runs.Resolve` fills missing fields from `config.LoadDefaults` (read from `node.yaml`), then `runs.Validate` checks them.
    2. `PeerSource.Lookup(coordinator)` resolves the node URL; an unknown id is a `ValidationError` (400).
    3. `nodeclient.Client.Run` → `doTimeoutLimit` sends `POST {node}/run`, with the pool token added by `authorize`.
3. **Node** `guard.Handler` checks host, cross-site headers and token, then the handler chain falls through to `api.NewHandler`'s `POST /run`.
4. `batch.Manager.Start`:
    1. `batch.Resolve` merges the request with `config.RunDefaults`; `stats.MM1` computes theory (W = 1/(μ−λ), L = ρ/(1−ρ)) and rejects ρ ≥ 1.
    2. `newBatchID` → `CoordinatorSlot.TryAcquire`. If a batch already holds the slot, the handler answers **409**.
    3. `dispatch.GenerateTasks` makes N tasks with `seed = base_seed + i`, wrapped in a `dispatch.NewTracker`.
    4. `go m.execute(b)`, then the handler answers **202** `{batch_id, base_seed, …}`.
5. `batch.Manager.execute` → `dispatch.Dispatcher.Run(ctx, peers, tracker)` under `phase_timeout`.
6. `Dispatcher.Run` fills one buffered queue and starts one `worker` goroutine **per peer**. Each worker loops:
    1. `Tracker.assign` → `RoutingClient.RunTask`. `pick` sends tasks for self to `LocalClient` (calls `Executor.Execute` in-process). Tasks for others go to `HTTPClient.RunTask` (`POST {peer}/task`).
    2. On the peer, `POST /task` → `worker.Executor.Execute` → takes a slot or returns `ErrBusy` (**503**) → `sim.SimRunner.Run` → `ExecCommandRunner.Run` starts `python simulate.py --seed … --lam … --mu …` → `ParseOutput` checks the single JSON line and the echoed seed.
    3. Success → `Tracker.complete`. A 503 becomes `task.ErrBusy` through `PeerError.Unwrap` → `Tracker.release` and requeue, **no attempt charged**. Any other error → `Tracker.fail` requeues until `max_attempts` (3).
    4. After any failure the worker's `streak` rises; it waits `Backoff(streak, 500ms, 10s)` and must pass `HTTPClient.Health` before taking more work.
7. If `serial_baseline` is set, `runSerialBaseline` reruns the same seeds through `Dispatcher.Run` with a peer list of just self. `resultsMatch` later checks them.
8. `execute` sets `PhaseComplete` and releases the slot.
9. **Gateway tracking** (started by `Create` → `track`): `trackLoop` ticks every `PollInterval` → `pollOnce` → `liveStatus` → `nodeclient.Status`.
    - Running → `store.Update(state=running, status)`.
    - `complete` / `failed` → `finish` → `liveReport` (up to 3 tries) → `store.Update` with the report. Tracking stops.
10. **Report**: the node builds it in `batch.Batch.Report` (`stats.Summarize` per metric, `stats.Compare` against theory, `verdict`, tasks per node, speedup). The GUI's `ReportPage` reads it through `GET /api/runs/{id}/report` → `runs.Manager.Report`, which serves the stored copy once the run is terminal.

### 2. Network replication batch

Same skeleton, different manager: `runs.resolveNetwork` → `nodeclient.NetRun` → node `POST /netrun` (`api.NetworkHandler`) → `netbatch.Manager.Start`.

- `Start` first calls `sim.Network.Validate` (`netsim.py --validate`) so a bad scenario fails with 400 before any slot is taken.
- It shares the **same** `CoordinatorSlot` as M/M/1, so a node coordinates one of either at a time.
- Each task carries the scenario in `Task.Network`. `SimRunner.Run` sees that and branches to `runNetwork` → `netsim.py --seed N` with the scenario on stdin.
- `netbatch.Batch.Report` aggregates per-flow, per-link and per-router metrics with `estimate` (mean ± 95% CI) and `band` (series bands).

### 3. Coordinator failure and resubmit

1. The coordinator dies mid-run. `pollOnce` errors on each tick and `failures` climbs.
2. After `LostAfter` failures (about 5 s), or at once on a **404**, `markLost` stores `coordinator_lost`.
3. `runs.Manager.Status` now returns the last stored snapshot with `"stale": true` (`withStale`).
4. `LivePage` sees the state and offers a resubmit. `lib/resubmit.ts` builds the same params and the same `base_seed`, aimed at another node. The new run reproduces the lost one bit for bit.
5. If the old coordinator comes back and still knows the batch, `Status` flips it back to `running` and calls `track` again.

A dying **worker** is handled inside the node instead: its in-flight task fails, `Tracker.fail` requeues it, and another peer's worker goroutine picks it up.

## Gateway and node interaction

The gateway never simulates. It is a typed client (`nodeclient`) in front of one node at a time, plus a poller and a cache. Each gateway route maps to one `nodeclient` method and one node endpoint.

| Gateway route | Gateway function | `nodeclient` call | Node endpoint | Node handler → manager |
| --- | --- | --- | --- | --- |
| `GET /api/cluster` | `server.cluster` (cached) → `aggregate.Cluster` → `probe` | `Health`, `Peers`, `Resources` | `/health`, `/peers`, `/resources` | `api.NewHandler`; `resources.Sampler.Snapshot` |
| `POST /api/runs` (mm1) | `createRun` → `runs.Create` | `Run` | `POST /run` | `api.NewHandler` → `batch.Manager.Start` |
| `POST /api/runs` (network) | same | `NetRun` | `POST /netrun` | `api.NetworkHandler` → `netbatch.Manager.Start` |
| `POST /api/runs` (pdes) | same | `PDESRun` | `POST /pdesrun` | `pdes.Handler.start` → `pdes.Manager.Start` |
| `POST /api/runs` (attack) | same | `AttackRun` | `POST /attackrun` | attack `pdes.Handler.start` → attack `pdes.Manager.Start` |
| `POST /api/pdes/plan` | `planPartitioned(attack=false)` | `PDESPlan` | `POST /pdes/plan` | `pdes.Handler.plan` → `Manager.Plan` → `sim.Network.Plan` |
| `POST /api/attack/plan` | `planPartitioned(attack=true)` | `AttackPlan` | `POST /attack/plan` | same, attack instance |
| `GET /api/runs/{id}/status` | `runStatus` → `runs.Manager.Status` | `Status` | `GET /status?batch_id=` | handler chain (below) |
| `GET /api/runs/{id}/report` | `runReport` → `runs.Manager.Report` | `Report` | `GET /report?batch_id=` | handler chain (below) |
| `GET /api/stream` | `stream` → `relaySSE` | `OpenStream` | `GET /stream` | `api.StreamHandler` → `sim.Streamer.Stream` |
| `POST /api/netstream` | `scenarioStream` → `relaySSE` | `OpenNetStream` | `POST /netstream` | `api.NetworkHandler` → `sim.Network.Stream` |
| `POST /api/attackstream` | same | `OpenAttackStream` | `POST /attackstream` | `api.AttackStreamHandler` → `sim.Network.Stream` |

### The node's handler chain

`main.run` nests four handlers, each serving its own paths and passing the rest on:

```
guard.Handler                      host / cross-site / token checks
 └ ServeMux
    ├ GET /resources              resources.Sampler.Snapshot
    ├ GET /stream                 api.StreamHandler
    ├ POST /attackstream          api.AttackStreamHandler
    └ /  attack pdes.Handler      /attack/*, /attackrun
         └ pdes.Handler            /pdes/*, /pdesrun
            └ api.NetworkHandler   /netrun, /netstream
               └ api.NewHandler    /run, /task, /status, /report, /health, /peers
```

`GET /status` and `GET /report` take a `batch_id`. Each `pdes.Handler` answers through `statusOrNext` / `reportOrNext` only if its own `Manager.Get` knows that id, and otherwise calls `next.ServeHTTP`. The network handler does the same before M/M/1. A new run kind must join this chain and set a `kind` field the GUI branches on.

### Run ids and the poller

- `runs.EncodeRunID` makes `run_id = base64url(["coordinator","batch_id"])`, so a run id alone tells the gateway which node to ask.
- `runs.Manager.Resume` (called from gateway `main.run` at boot) reloads every `running` row with `store.ListByState` and restarts its tracker. A gateway restart loses no runs.
- `trackLoop` waits for a tracker slot (`MaxTrackers`) before polling, which caps the gateway's load on the nodes.
- `PeerSource.Peers` re-reads the peer file when its mtime changes, so the gateway follows a new `peers.yaml` without a restart.

### Streams

Live streams skip the store. `nodeclient.openSSE` opens the node's event stream, and `server.relaySSE` clears the write deadline and copies 32 KiB chunks to the browser, flushing after each. On the node, `StreamHandler` takes a slot from `Executor.Streams()` (at most `max_concurrent_tasks − 1`, so batch work always has a slot) and `sim.pipeLines` forwards each stdout line of `simulate.py --stream` as one SSE `data:` event.

### Error mapping

`server.writeErr` turns errors into responses: validation → 400, unknown run → 404, node 400 / 409 / 503 passed through unchanged, node timeout → 504, other node failure → 502. `nodeclient.classify` decides which bucket an error falls into.

## Simulation engine (PDES) and network lab

A PDES run splits **one** simulation into k partitions on k nodes and advances them in lock-step windows of `lookahead` simulated seconds. The `pdes` package has three roles, and every node holds all three: a `Manager` (coordinator), a `Host` (partition sessions) and `ProcessWorker`s (one Python subprocess per partition). `main.run` builds this stack twice, once over `netsim.py` and once over `attacksim.py`, using `pdes.Options` to change only the kind, run-id prefix and URL prefix (`/pdes` or `/attack`).

### Start: plan and pick participants

1. `pdes.Handler.start` → `Manager.Start`.
2. `healthyPeers` calls `Health` on every peer through the shared `RoutingClient`. `parts` defaults to the number of healthy nodes.
3. `planner.Plan` = `sim.Network.Plan` → `python netsim.py --plan --parts k`. The planner (`partition_plan` in Python) returns `assignment`, `cut_links`, `lookahead` and `windows`.
4. `selectParticipants` puts **self first** as partition 0, then healthy peers in peer-list order.
5. If the latest run is still `running`, `Start` returns `ErrCoordinatorBusy`. Otherwise it stores the run, starts `go m.execute(run, participants)` and answers 202.

### Execute: the window loop

`Manager.open`, `step`, `finish` and `delete` each check `peer.ID == m.selfID`. Self goes straight to `m.host` in-process; others go through `PeerClient` over HTTP (`POST /pdes/{run}/open|step|finish`, `DELETE /pdes/{run}`).

```
 Start ──▶ openWorkers ──▶ stepWorkers ──▶ Route records
 plan,     one subprocess   run all to      by owner,
 pick k    each             `until`         then sort
              ┊                 ▲                │
              ┊ any open, step  │ yes, next      ▼
              ┊ or finish error │ window    Windows left?
              ▼                 └────────────────┤
          fail(): DELETE opened                  │ no
          partitions; state failed               ▼
 Complete ◀── runBaseline ◀── Planner.Merge ◀── finishWorkers
 status +     if on: k = 1,   python --merge    collect raw
 report       compare                           states
```

Every window costs a round trip to every partition, so few packets per window means a slowdown.

1. `openWorkers` opens all partitions in parallel. On each node, `Host.Open` takes an `Executor` slot (so a full node answers 503), calls the `WorkerFactory`, and `ProcessWorker.Open` starts `python netsim.py --partition` and sends `{"op":"open",scenario,plan,part,seed}`.
2. For each window, `until = min(lookahead · (w+1), duration)`. `stepWorkers` sends every partition its sorted `inbound` records, each under its own `pdes_step_timeout`. `Host.Step` → `ProcessWorker.Step` → `exchange` writes one JSON line and reads one reply.
3. `execute` routes each reply's `outbound` records by `plan.assignment[record.To]`. A record for its own partition or an unknown owner fails the run. It counts messages and bytes at both ends and bumps `cutTraffic[link]`.
4. Each partition's inbound list is sorted by `(arrive, link, flow, seq)`. This canonical order is what makes k = 1 and k > 1 give identical results.
5. Timing per partition: `compute_s` comes from the worker, and `WaitS` += slowest reply − this reply. For network runs, at most every 500 ms the step asks for `stats`, and `Run.updateLive` turns cumulative busy time into live link and router load.
6. `finishWorkers` collects each partition's raw `state`. `planner.Merge` (`netsim.py --merge` → `merge_partition_states`) produces the canonical metrics.
7. If `baseline` is on, `runBaseline` plans k = 1, runs it locally through the same host and worker, and `compareJSON` / `firstDifference` set `results_identical` and the first differing JSON path. The run stays `running` (phase `baseline`) until then.

**Failure:** any open, step or finish error calls `fail`, which sends `delete` to every partition that opened and then `setFailed`. There is no checkpoint or restart. `Host.reap` kills sessions idle for 60 s, in case a coordinator vanished without deleting.

### Inside the Python worker

`netsim.py --partition` runs `_partition_protocol`, which drives a `PartitionWorker` over a SimPy `Network`:

- `open` builds the full scenario but owns only its routers, outgoing link directions and attached hosts.
- `step` validates each inbound `ArrivalRecord`, calls `inject_arrival`, then `env.run(until=T)`. A packet that starts crossing a cut link becomes an `ArrivalRecord` in `self.outbound`.
- Packets move through `packet` → `_route_packet` → (`_traverse_link` → `_receive_arrival`)*. `compute_routes` reruns on every failure and recovery, and every partition applies every failure event, so routing tables match without any messages.
- `finish` returns `metrics()` and `partition_state()` (raw unrounded counters for the merge).

The safety rule: a record made in window `[T0, T0+L)` arrives at or after `T0+L`, so it is never in the receiver's past. `attacksim.py` uses the same protocol: its assets take at least one `step` to reach each other, so `step` is `L`, and its records are traffic bursts, scans and data chunks.

### Network lab outside PDES

- **Validate:** `sim.Network.Validate` → `netsim.py --validate`, called by `netbatch.Manager.Start` and `/netstream`.
- **Live view:** `/netstream` → `CheckStreamLength`, `CheckStreamRate` (≤ 150 packets/s), a stream slot, then `sim.Network.Stream` → `netsim.py --stream --seed --speed --start`. Each line (`hop`, `send`, `deliver`, `drop`, `failure`, `stats`, `seek`) is relayed as one SSE event to `NetworkPlayer`.

## GUI and how it talks to the backend

Every page reaches the backend through one interface, `ApiClient` in `web/src/api/client.ts`. `createApiClient` returns either `HttpApiClient` (real gateway) or `MockApiClient` (scripted scenarios), chosen by `VITE_USE_MOCK`. Pages never call `fetch` themselves, which is why the whole GUI runs against the mock with no nodes.

### Plumbing

- `HttpApiClient.request` is the single JSON path: `fetch` → parse → throw `ApiError(message, status)` on any non-2xx, taking `error` from the gateway's body.
- `readEventStream` handles both live streams. It uses `fetch` (not `EventSource`) so a refused stream keeps its error message, pipes the body through `createSseParser`, and returns an abort function.
- `lib/poll.ts` `startPolling` schedules the next tick only after the previous one settles, so slow responses never overlap.
- Routing is a hash router in `App.tsx` (`parseHash`) with the route rules in `lib/routes.ts`: `#/`, `#/new`, `#/new/queue`, `#/new/network`, `#/new/attack`, `#/sandbox/queue`, `#/runs`, `#/runs/<run_id>?tab=live|results`, `#/compare?ids=…`, `#/cluster`, `#/help`. Old addresses (`#/launch`, `#/network`, `#/attack`, `#/traffic`, `#/live/<id>`, `#/report/<id>`) redirect to these.

### Which page calls what

| Page or component | `ApiClient` calls | Gateway route | Helpers it leans on |
| --- | --- | --- | --- |
| `HomePage` | `getCluster`, `listRuns` | `GET /api/cluster`, `GET /api/runs` | `PoolBoard`, `RunLedger`, `Signals` readouts |
| `RunsPage` | `listRuns` | `GET /api/runs` | `RunLedger`, `lib/baseline.ts` |
| `ComparePage` | `getRun` (per selected run) | `GET /api/runs/{id}` | — |
| `RunDetailPage` | `getRun` | `GET /api/runs/{id}` | hosts `LivePage` / `ReportPage` as tabs |
| `NodesPage` (`#/cluster`) | `getCluster`, `getConfig` | `GET /api/cluster`, `/api/config` | `PoolBoard`, `NodeResources`, `lib/resources.ts` |
| `usePool` (run pages) | `getCluster` | `GET /api/cluster` | polled for the pool board |
| `LaunchPage` | `getConfig`, `getCluster`, `getRun` (resubmit), `createRun` via `lib/resubmit.ts` `startRun` | `/api/config`, `/api/cluster`, `POST /api/runs` | `lib/validation.ts`; retries another node on 409 |
| `NetworkPage` + `NetworkRunPanel` | `getConfig`, `getCluster`, `createNetworkRun`, `planPDES`, `createPDESRun` | `POST /api/runs`, `POST /api/pdes/plan` | `TopologyCanvas`, `lib/network.ts`, `lib/pdes.ts` `splitOutlook` |
| `NetworkPlayer` | `openNetworkTraffic` | `POST /api/netstream` | packet animation on the topology, then the finished copy's totals |
| `TrafficPage` | `openTraffic` | `GET /api/stream` | `lib/traffic.ts`, `LineChart` |
| `AttackPage` + `useCampaign` | `openAttackStream`, `planAttack`, `createAttackRun`, `getStatus`, `getReport` (polled every 1.2 s) | `POST /api/attackstream`, `/api/attack/plan`, `POST /api/runs`, status / report | `lib/attack.ts` `applyAttackEvents`, `AttackMap` |
| `LivePage` | `getRun`, `getStatus`, `getReport`, `getCluster`, `createPDESRun` / `createAttackRun` | `/api/runs/{id}*` | `lib/resubmit.ts`, `lib/pdes.ts` `partitionBreakdown`, `PartitionMap` |
| `ReportPage` | `getRun`, `getReport` | `/api/runs/{id}`, `/report` | branches to `NetworkReport`, `PDESReport`, `AttackReport` |

### How `LivePage` decides a run is over

1. `tick` calls `getStatus`. `complete` or `failed` ends polling.
2. If the status carries `stale: true`, the coordinator did not answer, so `refreshRecord` calls `getRun` for the gateway's authoritative state (for example `coordinator_lost`). Polling stops once that state leaves `running`.
3. On a request error, the page backs off `POLL_MS · 2^failures` up to a cap, and also checks the record.
4. A lost or failed run shows a resubmit button. `lib/resubmit.ts` `startRun` picks the right `create*` call by `params.kind`, passing the same `base_seed`.

### The attack page's two paths

The browser has no campaign model; `lib/attack.ts` only lays out the map and holds samples a node simulated.

- **One node, live:** `useCampaign` opens `/api/attackstream` and appends each `sample`. Pause closes the stream, which stops the node's simulator. Resume, a speed change or a seek past the last sample opens it again with the same seed and a `start`; samples already held are skipped. The page also stores the seed with `createAttackRun(…, parts 1)`, whose samples are the same.
- **Split across nodes:** `createAttackRun` with several parts, polled, then `attackRunFromMetrics` plays the merged samples.

A failure is shown as an error; nothing stands in for the missing samples.

## Security and resource-usage touchpoints

Security is applied as middleware at the two network edges, and as limits at the subprocess edge. Nothing in the managers or simulators checks callers. Commit `d5b9b59` added most of this; `docs/security-audit.md` has the findings behind it.

### Gateway middleware order

`server.Handler` wraps the mux as `recover(logRequests(securityHeaders(guard(auth(mux)))))`, so a request meets them outside-in:

| Layer | Function | Refuses with | What it stops |
| --- | --- | --- | --- |
| 1 | `recover` | 500 | A handler panic taking down the process |
| 2 | `logRequests` | — | Logs method, path, status via `statusRecorder` |
| 3 | `securityHeaders` | — | Sets CSP, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`; `no-store` on `/api/*` |
| 4 | `guard` → `hostAllowed` | 421 | DNS rebinding: only IPs, `localhost`, `*.ts.net` and `GATEWAY_ALLOWED_HOSTS` |
| 4 | `guard` → `crossSite` | 403 | Cross-site browser calls on `/api/*`, by `Sec-Fetch-Site` or a foreign `Origin` |
| 4 | `guard` (POST) | 415 | Non-JSON bodies, which a plain cross-site form would send |
| 5 | `auth` | 401 | Missing `GATEWAY_TOKEN` bearer on `/api/*` (only when the token is set) |

Bodies are capped in `decodeJSONLimit` (4 MiB plus metadata for runs and plans). `nodeclient.doTimeoutLimit` caps what the gateway reads back from a node.

### Node edge

`guard.Handler` wraps the whole node mux with the same host and cross-site checks (`HostAllowed`, `CrossSite`), plus an optional `POOL_TOKEN` required on every request except `GET /health`. The other half is `guard.Transport.RoundTrip`, which `main.run` installs on all three outbound clients (`dispatch.HTTPClient`, the PDES `PeerClient` and the attack `PeerClient`). Every peer call therefore carries the token without any manager knowing about it. The gateway does the same through `nodeclient.WithPoolToken` → `authorize`.

### Subprocess edge

- `sim.subprocessEnv` passes Python only `PATH`, `LANG`, `SIM_LOG_LEVEL` and `PYTHONDONTWRITEBYTECODE`; `pdes.safePythonEnv` passes `PATH`, `LANG` and `PYTHONDONTWRITEBYTECODE`. No secrets such as `POOL_TOKEN` reach the simulators.
- `cappedBuffer` and `limitedBuffer` cap captured stdout and stderr. `ProcessWorker` caps a message at 8 MiB and a reply at 64 MiB.
- `SimRunner.Run` enforces `sim_timeout` (25 s) under `request_timeout` (30 s), so the executing node gives up before the coordinator does.
- Python's `validate` functions enforce scenario limits (60 nodes, 120 links, 40 flows; 2,000 nodes when partitioned).

### Slots: one budget for all work

`worker.Executor` is the node's only concurrency budget (`max_concurrent_tasks`, default one per CPU). Four callers draw from it:

- `Executor.Execute` for batch tasks (`POST /task` and `LocalClient`)
- `StreamSlots.Acquire` for live streams, capped at total − 1
- `pdes.Host.Open` for each partition session, network and attack alike
- `resources.Sampler` reads `SlotsInUse` / `SlotsTotal` for the GUI

None of them queue. A full node says 503 at once, and the caller places the work elsewhere.

### Resource sampler

`main.run` starts `resources.NewSampler(nodeID, executor)` and `go usage.Run(ctx, 2s)`. Each tick, `sample` → `read` pulls CPU from the cgroup (`cgroup`, v1 or v2) or `procStat`, memory from the cgroup or `meminfo`, and network from `netDev`, skipping virtual interfaces on bare hosts (`isVirtual`). `coresUsed` turns two readings into cores busy. `GET /resources` returns `Snapshot`, which the gateway fetches in `aggregate.probe` alongside `/peers` and the GUI draws in `NodeResources`.

## Function reference

The functions that carry the interactions above, with who calls each one and what it calls next. Getters, JSON helpers and test doubles are left out; `gateway/internal/testnode` is a fake node used only by gateway tests.

### Node: request entry and coordination

| Function | File | Called by | Calls |
| --- | --- | --- | --- |
| `main.run` | `node/cmd/node/main.go` | `main` | `config.Load`, `peers.Load`, every constructor below, `guard.Handler`, `http.Server.ListenAndServe` |
| `guard.Handler` | `node/internal/guard/guard.go` | `main.run` | `HostAllowed`, `CrossSite`, `deny`, then the route mux |
| `guard.Transport.RoundTrip` | `node/internal/guard/guard.go` | every outbound peer request | adds the bearer token, then `http.DefaultTransport` |
| `api.NewHandler` | `node/internal/api/api.go` | `main.run` | `batch.Manager.Start/Get`, `Executor.Execute`, `PeerClient.Health` |
| `api.NetworkHandler` | `node/internal/api/network.go` | `main.run` | `netbatch.Manager.Start/Get`, `sim.Network.Validate/Stream`, `StreamSlots.Acquire` |
| `api.StreamHandler` | `node/internal/api/stream.go` | `main.run` | `parseStreamParams`, `StreamSlots.Acquire`, `sim.Streamer.Stream` |
| `batch.Manager.Start` | `node/internal/batch/batch.go` | `POST /run` | `batch.Resolve`, `stats.MM1`, `CoordinatorSlot.TryAcquire`, `GenerateTasks`, `NewTracker`, `go execute` |
| `batch.Manager.execute` | `node/internal/batch/batch.go` | `Start` (goroutine) | `Dispatcher.Run`, `runSerialBaseline`, `Batch.Report`, `CoordinatorSlot.Release` |
| `batch.Batch.Report` | `node/internal/batch/report.go` | `GET /report`, `execute` | `stats.Summarize`, `stats.Compare`, `verdict`, `resultsMatch` |
| `netbatch.Manager.Start` | `node/internal/netbatch/netbatch.go` | `POST /netrun` | `sim.Network.Validate`, `CoordinatorSlot.TryAcquire`, `GenerateTasks`, `go execute` |
| `netbatch.Batch.Report` | `node/internal/netbatch/report.go` | `GET /report` | `estimate`, `band`, `table`, `values` |
| `dispatch.GenerateTasks` | `node/internal/dispatch/types.go` | both batch managers | — (seed = base + i) |
| `dispatch.Dispatcher.Run` | `node/internal/dispatch/dispatcher.go` | both `execute`s | `worker` goroutines per peer, grown on success and shed on 503 up to the peer's slots; `Tracker.failUnfinished` on timeout |
| `dispatch.Dispatcher.RunSerial` | `node/internal/dispatch/dispatcher.go` | `runSerialBaseline` | one `worker` on the coordinating node |
| `dispatch.Dispatcher.worker` | `node/internal/dispatch/dispatcher.go` | `Run` | `Tracker.assign/complete/fail/release`, `RoutingClient.RunTask`, `Backoff`, `sleep`, `Health` |
| `dispatch.RoutingClient.RunTask` | `node/internal/dispatch/local.go` | `worker` | `pick` → `LocalClient.RunTask` or `HTTPClient.RunTask` |
| `dispatch.HTTPClient.RunTask` | `node/internal/dispatch/client.go` | `RoutingClient` | `POST {peer}/task`; wraps non-2xx in `PeerError` (503 unwraps to `ErrBusy`) |

### Node: execution and simulators

| Function | File | Called by | Calls |
| --- | --- | --- | --- |
| `worker.Executor.Execute` | `node/internal/worker/executor.go` | `POST /task`, `LocalClient.RunTask` | slot take or `ErrBusy`; `SimRunner.Run` |
| `worker.Executor.Acquire` | `node/internal/worker/executor.go` | `StreamSlots.Acquire`, `pdes.Host.Open` | — (slot semaphore) |
| `sim.SimRunner.Run` | `node/internal/sim/runner.go` | `Executor.Execute` | `ExecCommandRunner.Run` + `ParseOutput` (M/M/1) or `runNetwork` |
| `sim.SimRunner.runNetwork` | `node/internal/sim/runner.go` | `SimRunner.Run` | `ExecCommandRunner.RunInput` → `netsim.py --seed` |
| `sim.Network.Validate / Plan / Merge` | `node/internal/sim/network.go` | `netbatch.Start`, `pdes.Manager` (as `Planner`) | `netsim.py` or `attacksim.py` with `--validate`, `--plan`, `--merge` |
| `sim.Network.Stream` | `node/internal/sim/network.go` | `POST /netstream`, `/attackstream` | `netsim.py` or `attacksim.py` with `--stream`, `pipeLines` |
| `sim.Streamer.Stream` | `node/internal/sim/stream.go` | `api.StreamHandler` | `simulate.py --stream`, `pipeLines` |
| `resources.Sampler.Run` | `node/internal/resources/resources.go` | `main.run` (goroutine) | `sample` → `read` → `cgroup` / `procStat` / `meminfo` / `netDev`; `coresUsed` |

### Node: PDES

| Function | File | Called by | Calls |
| --- | --- | --- | --- |
| `pdes.Handler.start` | `node/internal/pdes/http.go` | `POST /pdesrun`, `/attackrun` | `Manager.Start` |
| `pdes.Handler.open / step / finish / delete` | `node/internal/pdes/http.go` | a remote coordinator's `PeerClient` | `Host.Open/Step/Finish/Delete` |
| `pdes.Manager.Start` | `node/internal/pdes/coordinator.go` | `Handler.start` | `healthyPeers`, `Planner.Plan`, `selectParticipants`, `makeRunID`, `go execute` |
| `pdes.Manager.execute` | `node/internal/pdes/coordinator.go` | `Start` (goroutine) | `openWorkers`, `stepWorkers` per window, `updateLive`, `finishWorkers`, `Planner.Merge`, `runBaseline`, `fail` |
| `pdes.Manager.open / step / finish / delete` | `node/internal/pdes/coordinator.go` | `openWorkers`, `stepWorkers`, `finishWorkers`, `fail` | `m.host.*` for self, `PeerClient.*` for others |
| `pdes.Manager.runBaseline` | `node/internal/pdes/coordinator.go` | `execute` | `Planner.Plan(k=1)`, `Host.Open/Step/Finish`, `compareJSON` → `firstDifference` |
| `pdes.Host.Open` | `node/internal/pdes/host.go` | `Manager.open`, `Handler.open` | `Executor.Acquire`, `WorkerFactory`, `ProcessWorker.Open` |
| `pdes.Host.reap` | `node/internal/pdes/host.go` | `NewHost` (goroutine) | `closeSession` for sessions idle > 60 s |
| `pdes.ProcessWorker.exchange` | `node/internal/pdes/worker.go` | `Open`, `Step`, `Finish` | writes one JSON line to the `--partition` subprocess, reads one reply |
| `pdes.PeerClient.call` | `node/internal/pdes/http.go` | `PeerClient.Open/Step/Finish/Delete` | HTTP to `{peer}{prefix}/{run}/…` |

### Gateway

| Function | File | Called by | Calls |
| --- | --- | --- | --- |
| `main.run` | `gateway/cmd/gateway/main.go` | `main` | `NewPeerSource`, `LoadDefaults`, `store.Open`, `nodeclient.New`, `runs.New`, `Manager.Resume`, `server.Handler` |
| `server.Handler` | `gateway/internal/server/server.go` | `main.run` | builds routes; `recover` → `logRequests` → `securityHeaders` → `guard` → `auth` |
| `server.cluster` | `gateway/internal/server/server.go` | `GET /api/cluster` | `aggregate.Cluster` (cached 1 s) |
| `aggregate.probe` | `gateway/internal/aggregate/aggregate.go` | `aggregate.Cluster` | `nodeclient.Health`, `Resources`, `Peers` |
| `server.createRun` | `gateway/internal/server/server.go` | `POST /api/runs` | `decodeJSONLimit`, `runs.Manager.Create`, `writeErr` |
| `runs.Manager.Create` | `gateway/internal/runs/runs.go` | `createRun` | `Resolve` / `Validate` / `resolveNetwork` / `resolvePDES` / `resolveAttack`, `PeerSource.Lookup`, `nodeclient.Run/NetRun/PDESRun/AttackRun`, `EncodeRunID`, `store.Insert`, `store.Prune`, `track` |
| `runs.Manager.trackLoop` | `gateway/internal/runs/runs.go` | `track` (goroutine) | `pollOnce` every `PollInterval` |
| `runs.Manager.pollOnce` | `gateway/internal/runs/runs.go` | `trackLoop` | `liveStatus`, `markLost`, `finish`, `store.Update` |
| `runs.Manager.finish` | `gateway/internal/runs/runs.go` | `pollOnce` | `liveReport` (3 tries), `store.Update` |
| `runs.Manager.Status / Report` | `gateway/internal/runs/runs.go` | `runStatus`, `runReport` | `store.Get`, `liveStatus` / `liveReport`, `withStale`, `markLost`, `track` |
| `server.stream / scenarioStream` | `gateway/internal/server/server.go` | `GET /api/stream`, `POST /api/netstream`, `/api/attackstream` | `PeerSource.Lookup`, `nodeclient.OpenStream/OpenNetStream/OpenAttackStream`, `relaySSE` |
| `nodeclient.doTimeoutLimit` | `gateway/internal/nodeclient/nodeclient.go` | every typed method | `authorize`, `http.Client.Do`, `classify`, size cap |

### Python simulators

| Function | File | Called by | Calls |
| --- | --- | --- | --- |
| `main` | `sim/simulate.py` | `SimRunner.Run`, `Streamer.Stream` | `run_replication` or `_stream_main` → `stream_replication` |
| `run_replication` | `sim/simulate.py` | `main` | `_source`, `_customer`, `Monitor` |
| `main` | `sim/netsim.py` | every `sim.Network` method, `runNetwork`, `ProcessWorker` | `validate`, `run_replication`, `stream_replication`, `partition_plan`, `merge_partition_states`, `_partition_protocol` |
| `partition_plan` | `sim/netsim.py` | `main --plan` | `_cluster_owner`, `hop_distances`, `finish` |
| `_partition_protocol` | `sim/netsim.py` | `main --partition` | `PartitionWorker.__init__ / step / finish` |
| `PartitionWorker.step` | `sim/netsim.py` | `_partition_protocol` | `_record`, `Network.inject_arrival`, `env.run`, `_totals`, `_load` |
| `Network.packet` | `sim/netsim.py` | `Network.source` via `_launch` | `_route_packet` → `_traverse_link` → `_receive_arrival` |
| `compute_routes` | `sim/netsim.py` | `Network`, `Network.failures` | — (shortest path by `delay + 1/bandwidth`) |
| `merge_partition_states` | `sim/netsim.py` | `main --merge` | a fresh `Network` + `metrics` |
| `Campaign`, `PartitionWorker` | `sim/attacksim.py` | `_partition_protocol`, `run_replication`, `stream_campaign` | the assets (`BotCluster`, `Edge`, `FloodVictim`, `Subnet`, `ServerGroup`), `Sampler`, `summarize` |
