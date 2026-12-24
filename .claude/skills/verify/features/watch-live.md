# Watch a network live

One node simulates one copy in real time and streams every packet to the GUI through `POST /api/netstream`.

## Sub-features

- **Watch it live** on the Network page. It also stores the same copy as a one-node run (**Open the results**), once per network and seed, and shows the copy's totals when it finishes.
- **Watch the traffic** on a network run's **Live** tab, with **Play**, **Pause**, **Replay**, a speed picker and a copy picker.

## How to get to it (user POV)

On a finished network batch, open the run's **Live** tab and click **Play** under **Watch the traffic**.

## Driving it with drive.mjs and the API

- GUI: `drive.mjs "http://127.0.0.1:8090/#/runs/<run_id>?tab=live" "$E/play.png" --click "Play" --wait 8000`. Proof: packets on the map and non-zero counts in the **Flows** table, with no console errors.
- API: `curl -sN -X POST http://127.0.0.1:8090/api/netstream -H 'Content-Type: application/json' -d '{"node":"node-2","scenario":<scenario>,"speed":0.3,"seed":2026}'` under `timeout 20`. Proof: `data:` lines with `"type":"meta"`, then `send`, `hop`, `deliver` and `stats` events.

## Gotchas

- Busy networks reject fast playback with "N packets per second at this speed exceeds 150; lower the speed". The WAN sample needs a speed of 0.3 or less.
- The **Flows** table clips its last column at 1440 px (known, cosmetic).
