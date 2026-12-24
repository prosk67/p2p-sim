# Split runs across networks

Split (PDES) runs advance in lock-step windows, and the coordinator waits for
a round trip to every partition before each step. On one machine a round trip
costs well under a millisecond. Across Tailscale it costs 20–100 ms, so a run
with tens of thousands of windows spent nearly all its time waiting. A
measured 2-machine split took 55 s, against 2.5 s on one node.

This change cuts the number of round trips in two ways. Neither changes
results: every run below matched the one-node baseline (`results_identical`).

## What changed

**1. Rounds that cover many windows (exact).** Each partition worker now
reports `eot` (earliest output time) after every step. It is a lower bound
on when that partition can next start sending a packet across a cut link
(`Network.earliest_output` in `sim/netsim.py`). The coordinator takes `E`,
the least of all `eot`s and of the arrival times of records about to be
delivered. No record that is not yet sent can arrive before `E + lookahead`,
so every partition can safely run to the last window boundary at or before
that. The coordinator (`safeWindows` in `node/internal/pdes/coordinator.go`)
steps there in one round instead of one window per round.

- `earliest_output` uses `reach[n]`: the shortest `1/bandwidth + delay` path
  from node `n` to any cut link inside the partition. It takes the least of
  four things. For each source, its next wake-up time plus `reach[src]`. For
  each router or link queue holding a waiting packet, now plus `reach`. For
  each packet propagating on an owned link, its arrival time plus
  `reach[target]`. For each injected record that has not arrived yet, its
  arrival time plus `reach[target]`. It only reads state the simulation
  already keeps, plus wake-up times. The random streams and event order do
  not change.
- A plan with no cut links never sends records, so its whole run is safe from
  the start. Attack campaigns were such plans when this was written. Since
  2026-12-23 their assets exchange traffic, and `attacksim.py` reports no
  `eot`, so they run one window per round. The attack figures below describe
  the old model: a split campaign is now slower than one node.
- An adaptive span limits each round. It doubles while the slowest
  partition's compute stays under 0.25 s and halves above 1 s, which keeps
  live progress moving and steps well inside `pdes_step_timeout`.
- A worker that does not report `eot` (an older node) keeps the run at one
  window per round, as before.
- Status and report gain `rounds`, the number of step round trips.

**2. A planner that knows the round-trip cost.** For k > 1 the coordinator
now passes `--window-cost`, which is the slowest participant's health-check
time plus 0.5 ms, rounded up to a power of two milliseconds. With it,
`partition_plan` picks the plan with the least estimated wall time,
`busiest partition's packet hops × 12 µs + windows × window_cost`. It
weighs the balanced plan against every packing that cuts only slow links,
including unbalanced ones. The plan echoes `window_cost`. `attacksim.py`
accepts the flag and ignores it.

**Also fixed.** `windows = ceil(duration / lookahead)`, but
`lookahead × windows` can round to just under the duration (for example
0.026666666666666665 × 1125 = 29.999999999999996). The run then ended a few
nanoseconds early and failed with "worker cannot finish before the run
duration". The last window now always ends at the duration. The old loop had
the same latent bug.

## Measurement

**Setup.** One machine with three node containers on a private Docker network
(`bench-1..3`, coordinator `bench-1`). The containers are separate from the
usual stack. `tc qdisc add dev eth0 root netem delay 10ms` runs on every
node's interface, so each node-to-node round trip is 20 ms (ping: min 20.05
ms). "Before" is `b996a39` and "after" is this change, built from the same
Dockerfile. Each run is `POST /pdesrun` or `/attackrun` with seed 7 and the
one-node baseline on. Long samples were shortened to 30 s of simulated time,
with their schedules scaled to match.

| Scenario | Parts | Before: windows / rounds | Before wall | After: windows / rounds | After wall | Speedup |
|---|---|---|---|---|---|---|
| Three-site WAN, 30 s | 2 | 20,000 / 20,000 | 409.3 s | 286 / 286 | 6.5 s | 63x |
| Three-site WAN, 30 s | 3 | 286 / 286 | 6.5 s | 286 / 286 | 6.5 s | 1.0x |
| Regional ISP, 30 s | 2 | 2,904 / 2,904 | 59.8 s | 1,125 / 1,123 | 23.1 s | 2.6x |
| Sparse three-site (on/off WAN bursts), 20 s | 3 | 488 / 488 | 10.1 s | 488 / 187 | 4.0 s | 2.5x |
| DDoS campaign, 600 s at step 0.1 | 3 | 6,000 / 6,000 | 122.7 s | 6,000 / 13 | 0.9 s | 132x |

With no added latency (0 ms), nothing got slower. The same five runs went
from 3.65 / 0.59 / 0.81 / 0.21 / 1.50 s to 0.79 / 0.61 / 0.55 / 0.16 / 0.48 s.
Every run, before and after, reported `results_identical: true`.

Where each gain comes from:
- **Three-site WAN, 2 parts:** planner. The balanced 2-way cut split a site
  over a 1.5 ms link. With the window cost, the planner cuts only WAN links
  and puts two sites on one node (load 10/5).
- **Regional ISP, 2 parts:** planner (lookahead 10.3 ms to 26.7 ms), plus a
  few skipped windows.
- **Sparse three-site:** round skipping. The WAN is quiet most of the time.
- **Attack:** round skipping. There are no cut links, so a round can cover
  the whole run, limited only by the adaptive span.
- **Three-site WAN, 3 parts:** no gain, and none was possible. The plan
  already cuts only the WAN links, and steady cross-site traffic means
  almost every window can carry a record.

## Limits

- **A busy cut still costs a round trip per window.** When records can
  cross in every window, each window depends on the one before it on
  another machine. No conservative scheme can skip those windows. The wall
  time is at least `windows × round trip`: 286 × 20 ms ≈ 6 s for the WAN
  sample, whose single-node run takes 0.8 s. Splitting a busy network
  across machines pays only when each window holds much more compute than
  one round trip, so use long WAN links (large lookahead) and heavy
  traffic. The GUI's "Preview split" hint (`splitOutlook`) still assumes
  LAN latency.
- **Use no more parts than the network has slow-link sites.** At 4 or 5 parts
  the three-site WAN must cut a fast in-site link (about 200,000 windows), and
  the planner cannot avoid it.
- **The window cost is an estimate.** It is one health check per peer, which
  is about one round trip, or two on a new connection, rounded up to a power
  of two. A preview and the run normally agree. A latency change between
  them can pick a different plan, which still gives the same results.

## Not done (possible next steps)

- **Worker-to-worker record exchange.** Partitions would send records
  directly and start the next window once all neighbours have reported. A
  window would then cost about half a round trip instead of a full one, so
  busy cuts would run about 2x faster. It needs peer URLs and auth in the
  partition protocol, and the Host lifecycle model would have to change.
- **A tighter `eot`.** Busy networks gained 1–5% fewer rounds in simulation,
  because some packet is almost always near a boundary router. A tighter
  bound would need per-flow route knowledge.
- **GUI.** Show `rounds` next to windows on the live and report pages, and
  give the split-outlook hint the measured window cost.

## Reproducing

```sh
# images: before = git archive of b996a39, after = this tree
docker build -f node/Dockerfile -t p2p-bench-node:after .
# 3 nodes on network p2pbench with NODE_ID=bench-N and a peers file listing
# http://bench-{1,2,3}:8000; publish bench-1 on 127.0.0.1:18081.
# Add 10 ms egress delay to each node (alpine + iproute2, sharing its netns):
docker run --rm --net container:bench-1 --cap-add NET_ADMIN <netem-image> \
  tc qdisc add dev eth0 root netem delay 10ms
# then POST /pdesrun {"scenario":…, "parts":2, "base_seed":7} and read
# /pdes/report: partitioned_wall_seconds, rounds, plan.windows, results_identical.
```

The partition Host (`host.go`) did not change. The coordinator still calls
Open, then Step, then Finish in the same order, so the `partition-host-lifecycle`
model still applies. A round can now take longer, but the model already lets
any Step span any amount of time, and the span limit keeps each round short.
