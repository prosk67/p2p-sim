import type { ReactNode } from "react";
import type { RunRecord } from "../api/types";
import { runHref } from "../lib/routes";
import { runHeadline, runKind, runLabel, runSummary, type RunKind } from "../lib/runs";
import { StateBadge } from "./RunBits";
import { LineBullet, SeedPlate } from "./Signals";

const when = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function startedAt(record: Pick<RunRecord, "created_at">): string {
  const date = new Date(record.created_at);
  return Number.isNaN(date.getTime()) ? record.created_at : when.format(date);
}

/** Small line drawings, one per kind of run, in the same language as the boards. */
export function KindGlyph({ kind }: { kind: RunKind | "live" }) {
  return (
    <svg className="kind-glyph" viewBox="0 0 64 40" aria-hidden="true">
      {kind === "queue" && <>
        <line x1="4" y1="20" x2="44" y2="20" />
        <rect x="16" y="13" width="6" height="14" rx="1.5" className="fill" />
        <rect x="24" y="13" width="6" height="14" rx="1.5" className="fill" />
        <rect x="32" y="13" width="6" height="14" rx="1.5" />
        <circle cx="52" cy="20" r="8" />
        <circle cx="52" cy="20" r="3" className="fill" />
      </>}
      {kind === "live" && <>
        <line x1="4" y1="20" x2="44" y2="20" />
        <circle cx="10" cy="20" r="3" className="fill accent" />
        <rect x="24" y="13" width="6" height="14" rx="1.5" className="fill" />
        <rect x="32" y="13" width="6" height="14" rx="1.5" className="fill" />
        <circle cx="52" cy="20" r="8" />
        <circle cx="52" cy="20" r="3" className="fill accent" />
      </>}
      {kind === "network" && <>
        <path d="M8 30 L22 10 L42 14 L56 30 L30 32 Z M22 10 L30 32" />
        <circle cx="8" cy="30" r="3.5" className="fill" /><circle cx="22" cy="10" r="3.5" className="fill" />
        <circle cx="42" cy="14" r="3.5" className="fill" /><circle cx="56" cy="30" r="3.5" className="fill" />
        <circle cx="30" cy="32" r="3.5" className="fill" />
      </>}
      {kind === "pdes" && <>
        <path d="M8 30 L20 10 L8 10 Z M44 10 L56 30 L56 10 Z" />
        <line x1="20" y1="10" x2="44" y2="10" className="cut" />
        <line x1="8" y1="30" x2="56" y2="30" className="cut" />
        <line x1="32" y1="2" x2="32" y2="38" className="divide" />
        <circle cx="8" cy="30" r="3.5" className="fill" /><circle cx="20" cy="10" r="3.5" className="fill" />
        <circle cx="8" cy="10" r="3.5" className="fill" /><circle cx="44" cy="10" r="3.5" className="fill" />
        <circle cx="56" cy="30" r="3.5" className="fill" /><circle cx="56" cy="10" r="3.5" className="fill" />
      </>}
      {kind === "attack" && <>
        <circle cx="32" cy="20" r="7" />
        <circle cx="32" cy="20" r="15" className="ring" />
        <path d="M4 6 L25 16 M4 34 L25 24 M60 6 L39 16" className="vector" />
        <circle cx="32" cy="20" r="2.5" className="fill" />
      </>}
    </svg>
  );
}

/**
 * One line per run: what it was, how it ended, and the seed that reproduces it.
 * `lead` and `trail` add the Runs page's compare checkbox and baseline star.
 */
export function RunLedger({ runs, lead, trail, rowClass, empty }: {
  runs: RunRecord[];
  lead?: (run: RunRecord) => ReactNode;
  trail?: (run: RunRecord) => ReactNode;
  rowClass?: (run: RunRecord) => string;
  empty?: ReactNode;
}) {
  return (
    <ul className="run-ledger">
      {runs.map((run) => {
        const headline = runHeadline(run.report);
        const kind = runKind(run);
        return (
          <li key={run.run_id} className={`run-line${rowClass ? ` ${rowClass(run)}` : ""}`}>
            {lead?.(run)}
            <a className="run-line-link" href={runHref(run.run_id)}>
              <LineBullet kind={kind} />
              <span className="run-line-what">
                <strong>{runLabel(run)}</strong>
                <span>{runSummary(run)}</span>
              </span>
              <span className="run-line-result">{headline ?? (run.state === "running" ? "In progress" : "No result")}</span>
              <span className="run-line-seed"><SeedPlate seed={run.params.base_seed} /></span>
              <span className="run-line-when">
                <time dateTime={run.created_at}>{startedAt(run)}</time>
                <span>on {run.coordinator}</span>
              </span>
              <StateBadge state={run.state} />
            </a>
            {trail?.(run)}
          </li>
        );
      })}
      {runs.length === 0 && empty && <li className="run-ledger-empty">{empty}</li>}
    </ul>
  );
}
