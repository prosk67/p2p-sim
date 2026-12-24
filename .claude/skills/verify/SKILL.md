---
name: verify
description: Drive the real p2p-sim app (3 Docker nodes, the gateway and its web GUI at http://127.0.0.1:8090) the way a user does, and capture proof. Use to verify any change to web/, gateway/, node/ or sim/ end to end, such as a GUI page, a split (PDES) run, a network batch, a queue batch or live streaming.
---

# Verify p2p-sim

The app is a pool of 3 equal Go nodes (`node-1`, `node-2`, `node-3`) that run Python simulators, plus a Go gateway that serves the React GUI and stores run history. A user touches the GUI. Scripts and the GUI both use the gateway's HTTP API (`docs/gateway-api.md`).

All paths below are relative to the repository root. Use `/usr/bin/node` for Node.js, because a native build's `bin/node` can shadow it on `PATH`.

## Launch

```bash
.claude/skills/verify/scripts/up.sh
```

- It installs `puppeteer-core` into `.claude/skills/verify/.deps/` on first use.
- It runs `docker compose -f docker-compose.yml -f docker-compose.web.yml up --build -d`, so the stack runs the current working tree.
- Ready means it prints `ready: http://127.0.0.1:8090 (3 healthy nodes)`. It fails after 300 s otherwise.
- A first build takes several minutes. The gateway image also runs the web typecheck and tests, so a broken web build fails the launch.

Only one stack can run: container names and port 8090 are fixed. Never start a second copy. If the stack is already up, `up.sh` rebuilds changed images in place.

## Doctor

```bash
.claude/skills/verify/scripts/doctor.sh
```

It is read-only. It checks that the four containers run, that the gateway sees 3 healthy nodes, and that the gateway container is newer than the last commit to `web/`, `gateway/`, `node/` and `sim/`. Exit 0 means the instance is worth driving. `STALE` means to run `up.sh` again. Run the doctor first whenever a result looks wrong.

## Drive

Make an evidence folder for the run:

```bash
E=tmp/verify/$(date +%Y%m%d-%H%M%S); mkdir -p "$E"
```

**The GUI.** Use `scripts/drive.mjs`. It opens a URL, clicks buttons by their exact visible text, waits, screenshots the page, and prints console errors plus an optional `--eval` value as JSON. It exits 1 when the page logged console errors and 2 when a click target is missing.

```bash
/usr/bin/node .claude/skills/verify/scripts/drive.mjs \
	"http://127.0.0.1:8090/#/new/network?sample=backbone" "$E/network-1440.png" \
	--click "Replace it" --full \
	--eval '[...document.querySelectorAll("[role=tab]")].map(t => t.textContent + (t.disabled ? " (off)" : ""))'
```

- Routes are in `web/src/lib/routes.ts`: `#/`, `#/new/queue`, `#/new/network`, `#/sandbox/queue`, `#/runs`, `#/runs/<run_id>?tab=live|results`, `#/compare?ids=a,b`, `#/cluster` and `#/help`.
- Check every GUI change at `--width 1440` and `--width 390`.
- **Look at each screenshot.** Most layout bugs in this project were visible only there.

**Runs through the API.** `scripts/run-request.mjs` builds a run body from a GUI sample with the GUI's own code:

```bash
/usr/bin/node .claude/skills/verify/scripts/run-request.mjs backbone pdes node-1 3 2026 > "$E/request.json"
R=$(curl -s -X POST http://127.0.0.1:8090/api/runs -H 'Content-Type: application/json' -d @"$E/request.json" \
	| python3 -c 'import json,sys; print(json.load(sys.stdin)["run_id"])')
until curl -s "http://127.0.0.1:8090/api/runs/$R/status" | grep -q '"state":"\(complete\|failed\)"'; do sleep 3; done
curl -s "http://127.0.0.1:8090/api/runs/$R/report" > "$E/report.json"
```

The features and their journeys are in `features/README.md`.

## Evidence

Each proof keeps, in `$E`:

- The action. Keep the request body, the clicks given to `drive.mjs`, or the command you ran.
- The resulting state. Keep the screenshots, the `drive.mjs` JSON output, and the run's `status` and `report` JSON.
- The side effects. A run must appear in `GET /api/runs`, and a split run must report `"results_identical": true`.

Drive the real user path: the GUI, or the same gateway API the GUI calls. Never use a test-only endpoint or set state inside the page. The mock API (`npm run dev` without a gateway) proves nothing about nodes.

## Cleanup

```bash
.claude/skills/verify/scripts/down.sh
```

It stops the stack only if `up.sh` started it, and it never removes the `gateway-data` volume (the run history). Evidence stays in `tmp/verify/`, which git ignores. Never kill processes by name.

## Scope notes

- Attack campaigns (`#/new/attack`) are described in `features/attack-campaign.md`. Earlier work driving attack simulation was stopped by a safety classifier. Ask the user before driving it.
- Verification runs add rows to the shared run history in the `gateway-data` volume.
