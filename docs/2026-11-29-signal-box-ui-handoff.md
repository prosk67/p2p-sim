# Web UI "signal box" redesign: handoff

Written 2026-11-29; last updated 2026-11-29 (after the merge, see "Change log").

Read this before changing the GUI (`web/`). It records the state of the
redesign done on 2026-11-29, the design system it uses, how to run and check
it, and what is still open.

**It supersedes** [`ui-redesign-handoff.md`](ui-redesign-handoff.md) and
[`2026-11-28-web-ui-redesign-report.md`](2026-11-28-web-ui-redesign-report.md)
for anything visual. The user asked for the whole UI to be redesigned from
scratch with those files ignored; the logic they describe (`web/src/lib/`,
`web/src/api/`) was kept and is still accurate.

## State

- **Committed and on `main`** (2026-11-29): the redesign is commit `e38b166`
  ("UI Reworked"), merged as PR #6 in `27a7dce`. It sits on `590ab59`. The
  `node/internal/sim/*` merge-line fix (B15) and the edits to
  `docs/ui-redesign-handoff.md` went in with the same commit.
- **Checks:** `cd web && npm run typecheck && npm test` passes (131 tests).
  `VITE_USE_MOCK=false npx vite build` passes.
- **Running stack:** `docker compose -f docker-compose.yml -f docker-compose.web.yml up --build -d`
  serves the current UI at http://localhost:8090 (3 nodes + gateway). The
  gateway image runs the web typecheck and tests during its build.
- **Verified against real nodes:** a queue batch (seed 2026, `PASS`, 2.95×,
  serial results identical) and a 3-way split run of the Three-site WAN sample
  (seed 2026, results identical to one node, 1.57×). Both are in the gateway's
  run history (`gateway-data` volume).
- **Verified against real nodes on 2026-11-29, after the merge:** a network
  batch of the Three-site WAN sample (12 replications, seed 2026, `complete`,
  2.96× "work done in parallel" on 3 nodes); its Live and Results tabs render
  at 1440 px; pressing Play in "Watch the traffic" streams `/api/netstream`
  (packets move, flow counts rise, no console errors). Raw `/api/netstream`
  also checked with curl (meta, send, hop, deliver and stats events).
- **Attack runs** (one node live, and split 3 ways) were driven from the form
  against real nodes on 2026-12-23, after they became event simulations.

## The design in one paragraph

The interface is the control desk of a pool of equal machines, drawn in the
language of railway signalling and control-room mimic diagrams. Words sit on
paper (`#EEF0F2`) in ink (`#16202A`). Every diagram is a dark **board**
(`#17212C`) where brightness is load and hue belongs to traffic flows. State is
shown only by round **lamps**: clear green, active blue (work in progress),
caution amber, danger red, off grey, always with a word beside them. Type is
Overpass (highway-signage lettering); Overpass Mono only for seeds and IDs.
Conservative PDES is literally block signalling, which is why the split-run
live view shows nodes as tracks advancing block by block behind a barrier.

Three surfaces, each with one job: **paper** for reading (reports, ledes),
white **panels** for operating (forms, the run, example and node lists; a
1px `--rule-strong` edge, the board radius and `--plate-edge`, a hard 2px
edge with no blur), and **boards** for diagrams. The top bar is the desk's
fascia: a dark strip where each section has a lamp and the current page's
lamp is lit amber with an amber underline. The run page's Live and Results
views use the same underline. Keep the rest quiet; the user asked for a look
that is "grounded and not overdone".

## Components: shadcn/ui on Tailwind v4 (since 2026-12-04)

Controls come from shadcn/ui (Radix base, `web/components.json`), copied into
`web/src/components/ui/` and restyled there as signal-box hardware. Add more
with `npx shadcn@latest add <name>` from `web/`, then restyle its `cva`
variants the same way.

- **CSS layers.** `web/src/style.css` is the Tailwind entry. It imports the
  hand-written stylesheet, now `web/src/styles/signal-box.css`, as
  `layer(legacy)`, ordered `theme, base, legacy, components, utilities`.
  Preflight never beats the signal box; shadcn utilities always do.
- **Tokens.** shadcn's semantic variables (`--background`, `--primary`,
  `--ring`, ...) point at signal-box tokens; `.board`, `.signal-banner` and
  `.hero-panel` switch them to the board steps, and the `dark:` variant
  matches inside those. Extra colours: `clear/active/caution/danger` (and
  `-wash`), `lamp`, `board`, `board-ink`.
- **Pieces.** `Button` (variants default, signal, outline, secondary, ghost,
  destructive, stop, link; sizes sm/lg/icon; `block`), `Badge` and `Alert`
  with state variants, `ToggleGroup spacing={0}` as the lever frame (each key
  carries a lamp, the chosen key is raised in ink with the lamp lit),
  `Tabs variant="line"` with an amber underline, recessed `Input` and
  `NativeSelect`, `Checkbox`, `Switch` (lit green when on), `Table`, and
  `Hint` (`components/Hint.tsx`, a board-plate tooltip with an optional key
  shortcut, in place of `title`). `PagePrimitives` adds `Disclosure` (on
  Collapsible); `Notice` renders an `Alert`.
- `color-scheme: only light` is set on purpose. A browser that force-darkens
  pages anyway (Chrome's "Auto Dark Mode for Web Contents" flag, dark-mode
  extensions) inverts the boards.

## Design tokens (top of `web/src/styles/signal-box.css`)

| Group | Tokens | Rule |
|---|---|---|
| Paper | `--paper --face --wash --rule --rule-strong --ink --ink-2 --ink-3` | Text contrast ≥ 5:1 on paper |
| Boards | `--board --board-2 --board-3 --board-rule --board-ink(-2,-3) --line` | Every diagram sits on a board |
| Lamps | `--lamp-clear/active/caution/danger/off`, text variants `--clear-ink` etc., washes `--*-wash` | Status only; never a series colour |
| Flows | `--flow-0..7`, `--flow-other` | Paper = dataviz reference light steps; `.board` overrides with the dark steps |
| Nodes | `--peer-0..5` | Never blue (blue is the in-progress lamp) |
| Run kinds | `--line-queue/network/pdes/attack/live` | White bullet letters ≥ 4.5:1 |
| Series | `--series-main/good/bad` | Chart lines on paper |
| Load | `--load-low --load-high` | `TopologyCanvas.loadColor` mixes these |
| Type | `--font --mono`, scale `--t-12 … --t-56` | Sentence case, no all-caps labels |
| Radius | `--r-board 10 / --r-control 6 / --r-plate 3` | Encodes hierarchy |

**Colour is validated, not eyeballed.** The flow, node and run-kind palettes
were checked with the dataviz skill's validator. Re-run it after any change:

```bash
V=<dataviz skill dir>/scripts/validate_palette.js
node $V "#257de0,#f47230,#00b894,#f2a600,#ee7fac,#008a17,#6a4ce2,#ec4647" --mode light --surface "#FFFFFF"
node $V "#338ced,#e76624,#00a888,#d28e05,#e24d8b,#0aac23,#9887ef,#eb6263" --mode dark  --surface "#17212C"
node $V "#e76624,#00a888,#9887ef,#d28e05,#e24d8b,#2b9fc7" --mode dark --surface "#17212C"   # nodes
```

## Signature components

| Component | File | What it shows |
|---|---|---|
| `Lamp`, `SeedPlate` (split-flap digits), `LineBullet` (Q/N/S/A/L), `SignalHead` (3-lens verdict), `Readout` (lit digits over ghost 8s), `Fact(s)`, `NodePicker` | `components/Signals.tsx` | The vocabulary; reuse these instead of new one-offs |
| `PoolBoard`, `PoolLegend` | `components/PoolBoard.tsx` | Live ring of equal nodes; edges from each pair's `peers_seen`; slot pips; coordinator ring |
| `LockstepTracks`, `ReplicationTrack`, `StateBadge`, `ProgressBar`, `TaskGrid` | `components/RunBits.tsx` | Split-run windows as block signalling; one cell per replication |
| `RunLedger`, `KindGlyph`, `startedAt` | `components/RunLedger.tsx` | The run list used on Overview and Runs |
| `usePool` | `components/usePool.ts` | Polls `/api/cluster` for run pages |
| `WorkPerNode` | `components/WorkPerNode.tsx` | Bars per node (shared by reports) |
| `ReportToolbar` | `components/ReportHeader.tsx` | Sentence + actions above every report |
| `PageHeading` (back link, title, lede, actions, meta) | `components/PagePrimitives.tsx` | No eyebrow labels any more |

Verdict mapping: `aspectFor(tone)` in `Signals.tsx`. Clear → green, danger →
red, anything else (running, not checked) → amber, flashing while pending.

## Pages and routes

Routes are unchanged (`lib/routes.ts`, tested). `App.tsx` is the shell: top
bar (brand, nav, running count, connection lamp, Projector toggle) and the
route switch.

| Route | File | Notes |
|---|---|---|
| `#/` | `pages/HomePage.tsx` `HomePage` | Full-bleed control-panel hero (`.hero-panel`) with PoolBoard and four Readouts; examples; recent runs |
| `#/new` | `HomePage.tsx` `NewRunPage` | Kind chooser |
| `#/new/queue` | `pages/LaunchPage.tsx` | Form as numbered route stops (`.form-main.route`); ρ gauge board (`RhoGauge`) |
| `#/new/network` | `pages/NetworkPage.tsx` + `components/NetworkRunPanel.tsx` | Editor logic untouched; run panel is three tabs |
| `#/new/attack` | `pages/AttackPage.tsx` + `components/attack/*` | Console is a board; `AttackMap` retinted to board colours |
| `#/sandbox/queue` | `pages/TrafficPage.tsx` | Router stage on a board |
| `#/runs` | `pages/RunsPage.tsx` | Ledger + compare/baseline |
| `#/runs/<id>` | `pages/RunDetailPage.tsx` → `LivePage.tsx` / `ReportPage.tsx` | Run page owns identity (bullet, state, seed, coordinator); Live/Results are content only |
| reports | `ReportPage.tsx` (M/M/1), `NetworkReport.tsx` (also exports `BandChart`, `Figure`, `ChartLegend`, `FlowTable`), `PDESReport.tsx`, `AttackReport.tsx` | All open with a `SignalHead` verdict |
| `#/cluster` | `pages/NodesPage.tsx` | Nav label "Nodes"; PoolBoard + instrument panel of Readouts |
| `#/compare`, `#/help` | `ComparePage.tsx`, `HelpPage.tsx` | Help is labelled "Guide" |

## How to run and check your work

```bash
cd web && npm run typecheck && npm test
# Fast iteration with real data (gateway must be up on :8090):
GATEWAY_URL=http://127.0.0.1:8090 VITE_USE_MOCK=false npx vite --mode gateway --port 5199
# Mock-only (no nodes; only queue batches can run):
npx vite --port 5199
# Deploy to the running stack:
docker compose -f docker-compose.yml -f docker-compose.web.yml up --build -d gateway
```

Screenshots were taken with headless Chromium (Claude in Chrome was not
connected in that session):

```bash
chromium --headless=new --disable-gpu --hide-scrollbars --window-size=1440,1600 \
  --virtual-time-budget=5000 --screenshot=out.png "http://127.0.0.1:8090/#/"
```

Check 1440 px and 390 px widths. **Look at the screenshot**; most bugs found in
this work were visible only there.

Starting real runs from the shell (the gateway API, see `docs/gateway-api.md`):

```bash
curl -X POST http://127.0.0.1:8090/api/runs -H 'Content-Type: application/json' \
  -d '{"coordinator":"node-2","replications":100,"lambda":0.8,"mu":1,"sim_time":10000,"warmup_time":1000,"tolerance_pct":5,"base_seed":2026,"serial_baseline":true}'
```

Sample network scenarios can be exported from the TypeScript samples with
Node 26's type stripping:
`node -e "import('./src/lib/network.ts').then(m => console.log(JSON.stringify(m.toWire(m.SAMPLES.find(s => s.id==='wan').scenario))))"`,
then posted to `/api/pdes/plan` and `/api/runs` with `"kind":"pdes"`.

## Gotchas

- **CSP is `default-src 'self'`** (gateway `server.go`, `web/security-headers.conf`):
  fonts are self-hosted via `@fontsource-variable/overpass` and
  `@fontsource-variable/overpass-mono`, imported in `main.tsx`. No CDNs.
- **CSS specificity:** `.example-text span` and `.kind-option-text span`
  out-rank single-class rules, which is why bullets use `span.line-bullet` and
  `span.line-bullet--large`. Check new rules inside those containers.
- **The board re-declares `--flow-*`.** SVG inside any `.board` picks up the
  dark steps automatically; do not hard-code flow hex in components.
- **`PoolBoard` fits its viewBox to the nodes and labels** and adds 70 units of
  side room; clamping it to 0..400 clips labels on phones.
- **Ledger seed column** shows compact flaps without the "Seed" label so
  10-digit random seeds fit; the full value is in the `sr-only` text.
- **Tests pin user-facing strings** in `lib/runs.test.ts` (`runSummary`,
  `runHeadline`). Change both together.
- **`pkill -f "<pattern>"` can match its own shell.** Use a bracket trick such
  as `pkill -f "port 519[9]"`.
- **Mock API** (`api/mock/MockApiClient.ts`) only simulates queue batches;
  network, split and attack runs return 501. Use the real stack or fixtures.
- Reduced motion: lamps, cells, blocks, attack vectors and the signal flash all
  stop under `prefers-reduced-motion`; `NetworkPlayer` waits for Play.

## Still open

Updated 2026-11-29.

1. Done 2026-12-23: attack runs, one node and split, driven on real nodes.
2. Report "key figures" (`.figures`) are still plain paper; a natural next step
   is the same Readout treatment used on Overview and Nodes, if wanted.
3. The guideline audit (Vercel web interface guidelines) kept sentence case on
   purpose instead of Title Case; that is a design choice, not an omission.

## Change log

- **2026-11-29:** redesign written and handed off (uncommitted at the time).
- **2026-11-29:** committed as `e38b166` and merged to `main` via PR #6
  (`27a7dce`).
- **2026-11-29 (follow-up):** deleted the unused `components/NetworkPdesPanel.tsx`;
  marked `ui-redesign-handoff.md` and `2026-11-28-web-ui-redesign-report.md`
  as superseded; updated the GUI sections of `architecture.md` and
  `function-interactions.md` to the new routes and pages; verified network
  batch and live network streaming on the real stack (above). Checks:
  `npm run typecheck` and `npm test` (131 tests) pass.
- **2026-11-29 (big networks, branch `feature/heavy-split-network`):** split
  runs can now take networks that are too big for one node. Design:
  `docs/superpowers/specs/2026-11-29-heavy-split-network-design.md`. Plan:
  `docs/superpowers/plans/2026-11-29-heavy-split-network.md`.
  - Node fixes. The worker reaper closed a partition worker whose step ran
    longer than 60 s. The baseline worker's finish reply was 122 MB for the
    new sample, over the 64 MiB limit. The reaper now skips a busy worker,
    and the baseline worker is opened `metrics_only`.
  - GUI. Split-run limits, a multi-region generator, the "Large multi-region
    backbone" sample, smaller drawing above 60 nodes, and baseline progress
    on the run's **Live** tab.
  - Measured on the 3-node Docker pool with the sample, seed 2026 and 3
    regions. Run 1: one node 97.5 s, split 48.4 s, 2.01x. Run 2: one node
    103.5 s, split 49.5 s, 2.09x. Both runs reported identical results. Each
    node computed for about 33 s and waited for 2 to 5 s. Worker start-up and
    the merge of results take most of the remaining split time.
- **2026-11-29 (open items):** fixed two items from "Still open".
  - The player's flows table no longer clips its last column. The rail is
    380 px wide instead of 320 px, its table has narrower cell padding, and a
    flow name longer than 14 characters ends in an ellipsis and shows in full
    on hover. Measured on the WAN sample: the table was 372 px wide in a
    320 px rail; it is now 380 px in a 380 px rail at both 1440 px and 1101 px.
  - Below 720 px the run panel's mode tabs share the width and wrap their
    labels, so **Split one copy** stays on screen at 390 px. It ended at
    x = 505 before the fix and ends at x = 373 now.
  - The live-stream speed cap needed no change. `playbackSpeeds` offers only
    speeds the node accepts (the WAN sample gets 0.25× only), and a refusal
    shows the node's own sentence, such as "21600 packets per second at this
    speed exceeds 150; lower the speed".
- **2026-12-04 (branch `feat/web-shadcn`):** moved the controls to shadcn/ui
  on Tailwind v4 and made them more stylized (see "Components" above).
  Buttons, selects, inputs, checkboxes, the sharing switch, segmented
  controls, tables, disclosures, notices, the network run-mode tabs and the
  network toolbar now use the components. Checks: `npm run typecheck`,
  `npm test` (150 tests) and `npm run build` pass; pages checked at 1440 px
  and 390 px against the real gateway through the Vite dev server.
- **2026-12-04, later (same branch):** less bland, still grounded. Dark top
  bar with section lamps; page titles 44 px at weight 850; section headings
  20 px; forms, the run list, the example list and the node list sit on
  panels; run views use the amber underline; collapsibles slide open in
  200 ms (off under reduced motion). Same checks pass; checked on :8090 at
  1440 px and 390 px.
