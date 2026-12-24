import { Star } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createApiClient } from "../api/client";
import type { MockScenario, RunRecord, RunState } from "../api/types";
import { EmptyState, LoadingState, Notice, PageHeading } from "../components/PagePrimitives";
import { RunLedger } from "../components/RunLedger";
import { compareHref, getBaseline, setBaseline } from "../lib/baseline";
import { startPolling } from "../lib/poll";
import { NEW_RUN_HREF } from "../lib/routes";
import { KIND_LABEL, runKind, runLabel, type RunKind } from "../lib/runs";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Checkbox } from "@/components/ui/checkbox";

const PAGE = 25;

const STATES: Array<{ id: RunState | "all"; label: string }> = [
  { id: "all", label: "Any state" },
  { id: "running", label: "Running" },
  { id: "complete", label: "Finished" },
  { id: "failed", label: "Failed" },
  { id: "coordinator_lost", label: "Lost contact" },
];

/** Every stored run, newest first: the way back to any earlier result. */
export function RunsPage({ scenario, filterState }: { scenario: MockScenario; filterState: string | null }) {
  const api = useMemo(() => createApiClient(scenario), [scenario]);
  const [runs, setRuns] = useState<RunRecord[] | null>(null);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<RunKind | "all">("all");
  // Ticked rows feed Compare; the starred row is the baseline it is read against.
  const [picked, setPicked] = useState<string[]>([]);
  const [baseline, setBaselineState] = useState<string | null>(getBaseline);
  const togglePick = (id: string) => setPicked((list) => (list.includes(id) ? list.filter((v) => v !== id) : [...list, id]));
  const toggleBaseline = (id: string) => {
    const next = baseline === id ? null : id;
    setBaseline(next);
    setBaselineState(next);
  };
  const [state, setState] = useState<RunState | "all">(
    filterState === "running" || filterState === "complete" || filterState === "failed" ? filterState : "all",
  );

  // Refresh while the page is open, so running rows move to finished on their own.
  useEffect(() => {
    let active = true;
    const stop = startPolling(async () => {
      try {
        const list = await api.listRuns(limit, 0);
        if (!active) return;
        setRuns(list.runs);
        setTotal(list.total);
        setError(null);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Could not load runs.");
      }
    }, 4000);
    return () => { active = false; stop(); };
  }, [api, limit]);

  const shown = (runs ?? []).filter((run) => (kind === "all" || runKind(run) === kind) && (state === "all" || run.state === state));

  return (
    <section className="page-content" aria-labelledby="runs-heading">
      <PageHeading
        id="runs-heading"
        title="Runs"
        lede="Every run started through this gateway, newest first. Each keeps its seed, so any of them can be run again to the same result."
        actions={<Button asChild><a href="#/new">New run</a></Button>}
      />
      {error && <Notice kind="error">{error}</Notice>}

      <div className="runs-toolbar">
        <ToggleGroup type="single" variant="outline" spacing={0} aria-label="Filter by kind"
          value={kind} onValueChange={(value) => { if (value) setKind(value as RunKind | "all"); }}>
          <ToggleGroupItem value="all">All kinds</ToggleGroupItem>
          {(Object.keys(KIND_LABEL) as RunKind[]).map((value) => (
            <ToggleGroupItem key={value} value={value}>{KIND_LABEL[value]}</ToggleGroupItem>
          ))}
        </ToggleGroup>
        <label className="inline-select">
          <span>State</span>
          <NativeSelect size="sm" value={state} onChange={(event) => setState(event.target.value as RunState | "all")}>
            {STATES.map((item) => <NativeSelectOption key={item.id} value={item.id}>{item.label}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <span className="runs-count">{runs ? `${shown.length} shown of ${total} stored` : ""}</span>
      </div>

      <div className={`compare-bar${picked.length > 0 ? " is-active" : ""}`} role="status">
        <span>{picked.length === 0 ? "Tick two or more runs to compare them side by side. Star one to read the others against it." : `${picked.length} selected${picked.length === 1 ? ". Pick one more." : ""}`}</span>
        {picked.length > 0 && <button type="button" className="text-button" onClick={() => setPicked([])}>Clear</button>}
        {picked.length >= 2 && <Button asChild><a href={compareHref(picked, baseline)}>Compare {picked.length} runs</a></Button>}
      </div>

      {runs === null && !error ? (
        <LoadingState>Loading runs</LoadingState>
      ) : runs !== null && runs.length === 0 ? (
        <EmptyState title="No runs yet">
          <span>A run appears here as soon as it starts.</span>
          <a href={NEW_RUN_HREF.queue}>Start a queue batch</a>
        </EmptyState>
      ) : (
        <RunLedger
          runs={shown}
          rowClass={(run) => `${picked.includes(run.run_id) ? "is-picked" : ""}${baseline === run.run_id ? " is-baseline" : ""}`}
          lead={(run) => (
            <label className="run-line-pick">
              <Checkbox checked={picked.includes(run.run_id)} onCheckedChange={() => togglePick(run.run_id)} />
              <span className="sr-only">Select this {runLabel(run).toLowerCase()} to compare</span>
            </label>
          )}
          trail={(run) => (
            <button type="button" className={`baseline-star${baseline === run.run_id ? " is-on" : ""}`} aria-pressed={baseline === run.run_id}
              aria-label={baseline === run.run_id ? "This run is the baseline. Unset it." : "Make this run the baseline"}
              title={baseline === run.run_id ? "Baseline run (select to unset)" : "Make this the baseline"} onClick={() => toggleBaseline(run.run_id)}>
              <Star size={16} fill={baseline === run.run_id ? "currentColor" : "none"} aria-hidden="true" />
            </button>
          )}
          empty="No runs match these filters."
        />
      )}
      {runs !== null && runs.length < total && (
        <Button type="button" variant="outline" className="runs-more" onClick={() => setLimit((value) => value + PAGE)}>Show older runs</Button>
      )}
    </section>
  );
}
