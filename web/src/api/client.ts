import type {
  ClusterSnapshot,
  GatewayConfig,
  HealthResponse,
  MockScenario,
  PartitionPlan,
  RunReport,
  RunStatus,
  RunCreated,
  RunList,
  RunParameters,
  RunRecord,
} from "./types";
import type { NetStreamEvent, Scenario } from "../lib/network";
import type { AttackScenarioWire, AttackStreamEvent } from "../lib/attack";
import { createSseParser, type TrafficEvent, type TrafficParams } from "../lib/traffic";
import { normalizeRecord, normalizeReport, normalizeRunList } from "../lib/records";
import { MockApiClient } from "./mock/MockApiClient";

/** Receives live traffic events; returns nothing. Closing is via the returned function. */
export type TrafficHandler = (event: TrafficEvent) => void;

export interface ApiClient {
  getConfig(): Promise<GatewayConfig>;
  getCluster(): Promise<ClusterSnapshot>;
  /** Switches whether one of this machine's nodes shares its compute with the pool. */
  setSharing(nodeId: string, sharing: boolean): Promise<{ id: string; sharing: boolean }>;
  createRun(coordinator: string, params: RunParameters): Promise<RunCreated>;
  listRuns(limit: number, offset: number): Promise<RunList>;
  getRun(runId: string): Promise<RunRecord>;
  getStatus(runId: string): Promise<RunStatus>;
  getReport(runId: string): Promise<RunReport>;
  getHealth(): Promise<HealthResponse>;
  /** Streams one live replication run on params.node. Returns a function that stops it. */
  openTraffic(params: TrafficParams, onEvent: TrafficHandler): () => void;
  /** Starts a network-scenario batch distributed over the pool. */
  createNetworkRun(coordinator: string, scenario: Scenario, replications: number, baseSeed: number): Promise<RunCreated>;
  planPDES(coordinator: string, scenario: Scenario, parts: number): Promise<PartitionPlan>;
  createPDESRun(coordinator: string, scenario: Scenario, parts: number, baseSeed: number, baseline: boolean): Promise<RunCreated>;
  /** Plans the topology-token placement for a partitioned attack campaign. */
  planAttack(coordinator: string, scenario: AttackScenarioWire, parts: number): Promise<PartitionPlan>;
  /** Starts a partitioned attack campaign (use parts=1 for one worker). */
  createAttackRun(coordinator: string, scenario: AttackScenarioWire, parts: number, baseSeed: number, baseline: boolean): Promise<RunCreated>;
  /** Streams one live run of a network scenario on node. Returns a function that stops it. */
  openNetworkTraffic(node: string, scenario: Scenario, speed: number, seed: number, start: number, onEvent: (event: NetStreamEvent) => void): () => void;
  /** Streams one attack campaign as node simulates it. Returns a function that stops the simulation. */
  openAttackStream(node: string, scenario: AttackScenarioWire, speed: number, seed: number, start: number, onEvent: (event: AttackStreamEvent) => void): () => void;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class HttpApiClient implements ApiClient {
  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(path, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    });
    const text = await response.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      throw new ApiError("The server returned invalid JSON.", response.status);
    }
    if (!response.ok) {
      const message =
        typeof body === "object" && body !== null && "error" in body
          ? String(body.error)
          : `Request failed (${response.status}).`;
      throw new ApiError(message, response.status);
    }
    return body as T;
  }

  getConfig() {
    return this.request<GatewayConfig>("/api/config");
  }

  getCluster() {
    return this.request<ClusterSnapshot>("/api/cluster");
  }

  setSharing(nodeId: string, sharing: boolean) {
    return this.request<{ id: string; sharing: boolean }>(`/api/nodes/${encodeURIComponent(nodeId)}/sharing`, {
      method: "POST",
      body: JSON.stringify({ sharing }),
    });
  }

  createRun(coordinator: string, params: RunParameters) {
    return this.request<RunCreated>("/api/runs", {
      method: "POST",
      body: JSON.stringify({ coordinator, ...params }),
    });
  }

  listRuns(limit: number, offset: number) {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    return this.request<RunList>(`/api/runs?${query}`).then(normalizeRunList);
  }

  getRun(runId: string) {
    return this.request<RunRecord>(`/api/runs/${encodeURIComponent(runId)}`).then(normalizeRecord);
  }

  getStatus(runId: string) {
    return this.request<RunStatus>(`/api/runs/${encodeURIComponent(runId)}/status`);
  }

  getReport(runId: string) {
    return this.request<RunReport>(`/api/runs/${encodeURIComponent(runId)}/report`).then(normalizeReport);
  }

  getHealth() {
    return this.request<HealthResponse>("/healthz");
  }

  openTraffic(params: TrafficParams, onEvent: TrafficHandler) {
    const query = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
    return readEventStream<TrafficEvent>(`/api/stream?${query}`, undefined, onEvent);
  }

  createNetworkRun(coordinator: string, scenario: Scenario, replications: number, baseSeed: number) {
    return this.request<RunCreated>("/api/runs", {
      method: "POST",
      body: JSON.stringify({ coordinator, kind: "network", scenario, replications, base_seed: baseSeed }),
    });
  }

  planPDES(coordinator: string, scenario: Scenario, parts: number) {
    return this.request<PartitionPlan>("/api/pdes/plan", {
      method: "POST",
      body: JSON.stringify({ coordinator, scenario, parts }),
    });
  }

  createPDESRun(coordinator: string, scenario: Scenario, parts: number, baseSeed: number, baseline: boolean) {
    return this.request<RunCreated>("/api/runs", {
      method: "POST",
      body: JSON.stringify({ coordinator, kind: "pdes", scenario, parts, base_seed: baseSeed, baseline }),
    });
  }

  planAttack(coordinator: string, scenario: AttackScenarioWire, parts: number) {
    return this.request<PartitionPlan>("/api/attack/plan", {
      method: "POST",
      body: JSON.stringify({ coordinator, scenario, parts }),
    });
  }

  createAttackRun(coordinator: string, scenario: AttackScenarioWire, parts: number, baseSeed: number, baseline: boolean) {
    return this.request<RunCreated>("/api/runs", {
      method: "POST",
      body: JSON.stringify({ coordinator, kind: "attack", scenario, parts, base_seed: baseSeed, baseline }),
    });
  }

  openNetworkTraffic(node: string, scenario: Scenario, speed: number, seed: number, start: number, onEvent: (event: NetStreamEvent) => void) {
    return readEventStream<NetStreamEvent>("/api/netstream", JSON.stringify({ node, scenario, speed, seed, start }), onEvent);
  }

  openAttackStream(node: string, scenario: AttackScenarioWire, speed: number, seed: number, start: number, onEvent: (event: AttackStreamEvent) => void) {
    return readEventStream<AttackStreamEvent>("/api/attackstream", JSON.stringify({ node, scenario, speed, seed, start }), onEvent);
  }
}

/**
 * Reads a Server-Sent Events response with fetch, so error bodies keep their
 * message. A stream that ends without a "done" or "error" event is an error.
 */
function readEventStream<E extends { type: string }>(url: string, body: string | undefined, onEvent: (event: E | { type: "error"; message: string }) => void): () => void {
  const controller = new AbortController();
  const fail = (message: string) => onEvent({ type: "error", message });
  void (async () => {
    try {
      const response = await fetch(url, {
        method: body ? "POST" : "GET",
        body,
        signal: controller.signal,
        headers: { Accept: "text/event-stream", ...(body ? { "Content-Type": "application/json" } : {}) },
      });
      if (!response.ok || !response.body) {
        let message = `Stream request failed (${response.status}).`;
        try {
          const err = await response.json() as { error?: string };
          if (err.error) message = err.error;
        } catch { /* keep the generic message */ }
        fail(message);
        return;
      }
      let ended = false;
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      const push = createSseParser((data) => {
        let event: E;
        try {
          event = JSON.parse(data) as E;
        } catch {
          fail("The node sent an unreadable event.");
          return;
        }
        ended ||= event.type === "done" || event.type === "error";
        onEvent(event);
      });
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        push(value);
      }
      if (!ended && !controller.signal.aborted) fail("The node stopped before the simulation finished.");
    } catch (cause) {
      if (!controller.signal.aborted) fail(cause instanceof Error ? cause.message : "The stream was interrupted.");
    }
  })();
  return () => controller.abort();
}

export function createApiClient(scenario: MockScenario): ApiClient {
  return import.meta.env.VITE_USE_MOCK === "false"
    ? new HttpApiClient()
    : new MockApiClient(scenario);
}