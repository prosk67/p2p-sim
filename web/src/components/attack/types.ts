import type { AttackReport, AttackStatus } from "../../api/types";
import type { AttackConfig } from "../../lib/attack";

/** "worker": one node, streamed live. "pdes": split across nodes, shown when merged. */
export type ExecutionMode = "worker" | "pdes";

export interface PoolNode {
  id: string;
  healthy: boolean;
  sharing?: boolean | null;
  local?: boolean;
}

export interface RemoteCampaign {
  runId: string;
  config: AttackConfig;
  status: AttackStatus | null;
  report: AttackReport | null;
}
