import type { RunRecord, RunReport } from "../api/types";

export type RunKind = "queue" | "network" | "pdes" | "attack";

export const KIND_LABEL: Record<RunKind, string> = {
  queue: "Queue batch",
  network: "Network batch",
  pdes: "Split network run",
  attack: "Attack campaign",
};

export function runKind(record: Pick<RunRecord, "params">): RunKind {
  const kind = record.params?.kind;
  return kind === "network" || kind === "pdes" || kind === "attack" ? kind : "queue";
}

/** What to call one run. A network or campaign in one part was not split. */
export function runLabel(record: Pick<RunRecord, "params">): string {
  const kind = runKind(record);
  return kind === "pdes" && record.params.parts === 1 ? "Network run" : KIND_LABEL[kind];
}

const timeFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** A human name for a run: its kind and when it started. The batch id stays secondary. */
export function runTitle(record: Pick<RunRecord, "params" | "created_at">): string {
  const started = new Date(record.created_at);
  return `${runLabel(record)} · ${Number.isNaN(started.getTime()) ? record.created_at : timeFormat.format(started)}`;
}

/** What the run was, in a few words: size and shape. */
export function runSummary(record: Pick<RunRecord, "params">): string {
  const p = record.params;
  switch (runKind(record)) {
    case "queue":
      return `${p.replications} replications, λ ${p.lambda}, μ ${p.mu}`;
    case "network":
      return `${p.replications} copies of one network`;
    case "pdes":
      return p.parts === 1 ? "One copy on one node" : `One network split ${p.parts ?? "?"} ways`;
    case "attack":
      return `Campaign on ${p.parts ?? 1} node${(p.parts ?? 1) === 1 ? "" : "s"}`;
  }
}

/** The headline result of a finished run, or null when there is none yet. */
export function runHeadline(report: RunReport | null | undefined): string | null {
  if (!report) return null;
  if ("verdict" in report && (report.verdict === "PASS" || report.verdict === "FAIL")) {
    return report.verdict === "PASS" ? "Matches theory" : "Does not match theory";
  }
  if ("kind" in report && (report.kind === "pdes" || report.kind === "attack")) {
    if (report.state === "failed") return "Failed";
    if (report.results_identical === true) {
      return report.speedup ? `Identical to one node, ${report.speedup.toFixed(2)}× as fast` : "Identical to one node";
    }
    if (report.results_identical === false) return "Differs from one node";
    return report.state === "complete" ? "Finished" : null;
  }
  if ("verdict" in report && report.verdict === "COMPLETE") return "Results ready";
  return null;
}
