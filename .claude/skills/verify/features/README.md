# Feature map

One file per user-facing feature. Each file says how a user reaches the feature, how to drive it with `scripts/drive.mjs` or the gateway API, and which end state proves it works.

| Feature | File | Entry point |
|---|---|---|
| Split one network across the nodes (PDES) | [split-run.md](split-run.md) | `#/new/network`, **Split one copy** |
| Average many copies of a network | [network-batch.md](network-batch.md) | `#/new/network`, **Average many copies** |
| Watch a network live | [watch-live.md](watch-live.md) | `#/new/network`, **Watch live**, and a run's **Live** tab |
| Attack campaign, live or split | [attack-campaign.md](attack-campaign.md) | `#/new/attack` |
| Queue batch (M/M/1 replications) | [queue-batch.md](queue-batch.md) | `#/new/queue` |
| Runs, compare and nodes | [runs-and-nodes.md](runs-and-nodes.md) | `#/runs`, `#/compare`, `#/cluster` |
