import { useEffect, useMemo, useRef, useState } from "react";
import { createApiClient } from "../api/client";
import type { MockScenario, RunRecord } from "../api/types";
import { Notice, PageHeading } from "../components/PagePrimitives";
import { StateBadge } from "../components/RunBits";
import { startedAt } from "../components/RunLedger";
import { Fact, Facts, LineBullet, SeedPlate } from "../components/Signals";
import { startPolling } from "../lib/poll";
import { runHref, type RunTab } from "../lib/routes";
import { runKind, runLabel, runSummary } from "../lib/runs";
import { LivePage } from "./LivePage";
import { ReportPage } from "./ReportPage";

/**
 * One page per run, with a Live tab (progress while it runs) and a Results tab
 * (the report). Without a tab in the address it opens on Live for a running run
 * and on Results otherwise, and it moves to Results by itself when the run ends.
 */
export function RunDetailPage({ runId, tab, scenario, mockEnabled }: {
  runId: string;
  tab: RunTab | null;
  scenario: MockScenario;
  mockEnabled: boolean;
}) {
  const api = useMemo(() => createApiClient(scenario), [scenario]);
  const [record, setRecord] = useState<RunRecord | null>(null);
  const [justFinished, setJustFinished] = useState(false);
  const lastState = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    const stop = startPolling(async () => {
      const next = await api.getRun(runId);
      if (!active) return;
      setRecord(next);
      // Seen running, now done: show the results.
      if (lastState.current === "running" && next.state !== "running" && (tab ?? "live") === "live") {
        setJustFinished(true);
        window.location.replace(runHref(runId, "results"));
      }
      lastState.current = next.state;
    }, 2000);
    return () => { active = false; stop(); };
  }, [api, runId, tab]);

  const current: RunTab = tab ?? (record ? (record.state === "running" ? "live" : "results") : "live");

  return (
    <section className="page-content run-page" aria-labelledby="run-heading">
      <PageHeading
        id="run-heading"
        back={{ href: "#/runs", label: "All runs" }}
        title={record ? <span className="title-with-bullet"><LineBullet kind={runKind(record)} size="large" />{runLabel(record)}</span> : "Run"}
        lede={record ? runSummary(record) : undefined}
        actions={record ? <StateBadge state={record.state} className="state-badge--large" /> : undefined}
        actionsLive="polite"
        meta={record && (
          <Facts className="facts--inline">
            <Fact label="Started">{startedAt(record)}</Fact>
            <Fact label="Coordinated by">{record.coordinator}</Fact>
            <Fact label="Reproduce with"><SeedPlate seed={record.params.base_seed} /></Fact>
            <Fact label="Batch"><code className="code-id" translate="no">{record.batch_id}</code></Fact>
          </Facts>
        )}
      />
      <nav className="tabs" aria-label="Run views">
        <a aria-current={current === "live" ? "page" : undefined} className={current === "live" ? "is-active" : ""} href={runHref(runId, "live")}>Live</a>
        <a aria-current={current === "results" ? "page" : undefined} className={current === "results" ? "is-active" : ""} href={runHref(runId, "results")}>Results</a>
      </nav>
      {justFinished && current === "results" && <Notice kind="info">The run finished, so this is its report.</Notice>}
      <div className="run-view">
        {current === "live"
          ? <LivePage key={`live-${runId}`} runId={runId} scenario={scenario} mockEnabled={mockEnabled} />
          : <ReportPage key={`results-${runId}`} runId={runId} scenario={scenario} />}
      </div>
    </section>
  );
}
