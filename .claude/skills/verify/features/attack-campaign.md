# Attack campaign

The nodes simulate a cyber-attack event by event (`sim/attacksim.py`). The browser computes nothing: with no node there is no campaign.

Ask the user before driving this one; see the scope notes in `../SKILL.md`.

## Sub-features

- **One node, live**: streams the campaign through `POST /api/attackstream` and stores the same seed as a one-part run.
- **Split across nodes**: a lock-step run, checked against one node, played once merged.
- Playback: pause, resume, speed, seeking by the slider, a phase, a log entry or a chart.

## How to get to it (user POV)

Open **New run**, then **Attack campaign**. Pick an attack, then **Run on node-N**, or **Split across nodes** and **Run split N ways**.

## Driving it with drive.mjs and the API

- GUI: `drive.mjs "http://127.0.0.1:8090/#/new/attack" "$E/attack.png" --click "Run on node-1" --wait 8000 --full`. The button is disabled until the node list loads; retry if nothing starts. Proof: the status line reads "Live" with a rising event count.
- It is really running when `docker top node-1 -eo pid,args` lists `attacksim.py --stream`. Pausing must end that process.
- API: `POST /api/attackstream` with `{"node","scenario","speed":60,"seed"}`. Proof: `meta`, one `sample` per step, then `done` with `totals`. The samples must equal `metrics.samples` of a stored run with the same scenario and seed.
- Split: the report has `"results_identical": true` and a non-zero `cut_traffic`.

## Gotchas

- `"results_identical": false` is a correctness bug, never a flaky test.
- A split campaign is usually slower than one node (0.5 to 0.8x on one machine on 2026-12-23): the work is small and there are 600 windows.
- All nodes of a split need the same `attacksim.py`; a merge refuses counters from an older one.
