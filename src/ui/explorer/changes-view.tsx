/**
 * The Explorer's Changes view (PRD 06 §6.12): what the workspace events say changed, and —
 * separately — which open files hold edits that are not saved yet. Observed changes are
 * labelled as such ("changed (source unknown)"); only agent-attributed events say "by the agent".
 *
 * Selecting a change opens the file. Where the Explorer had read the file before it changed, a
 * diff of that previous version against the current one is offered; that is the only history
 * shown, and the view says so rather than implying a version control system.
 */

import { useState, type ReactNode } from "react";
import { FileDiff, FilePen, FilePlus2, FileX2, MoveRight, PencilLine } from "lucide-react";

import { cn } from "@/lib/utils";
import { Input } from "@/ui/components/input";
import type { EventOrigin } from "@/workspace/types";
import { filterChanges, kindLabel, originLabel, type ChangeFilter, type ChangeKind, type ChangeLog, DEFAULT_CHANGE_FILTER } from "@/ui/explorer/changes";
import { DiffView } from "@/ui/explorer/diff-view";

export interface ChangesViewProps {
  log: ChangeLog;
  /** Open files with unsaved edits. */
  unsaved: readonly string[];
  onOpen: (path: string) => void;
  /** Text the Explorer saw before the latest change, when it has it. */
  previousText: (path: string) => string | undefined;
  /** Read the current text for a diff. Rejects when it cannot. */
  readCurrent: (path: string) => Promise<string>;
}

const ICON: Record<ChangeKind, ReactNode> = {
  created: <FilePlus2 aria-hidden="true" className="text-success size-3.5 shrink-0" />,
  modified: <FilePen aria-hidden="true" className="text-info size-3.5 shrink-0" />,
  deleted: <FileX2 aria-hidden="true" className="text-destructive size-3.5 shrink-0" />,
  renamed: <MoveRight aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />,
};

type DiffState = { path: string; phase: "loading" } | { path: string; phase: "ready"; current: string } | { path: string; phase: "error"; message: string };

export function ChangesView({ log, unsaved, onOpen, previousText, readCurrent }: ChangesViewProps): ReactNode {
  const [filter, setFilter] = useState<ChangeFilter>(DEFAULT_CHANGE_FILTER);
  const [diff, setDiff] = useState<DiffState | null>(null);
  const records = filterChanges(log, filter);
  const total = log.records.size;

  const showDiff = (path: string) => {
    if (diff?.path === path) {
      setDiff(null);
      return;
    }
    setDiff({ path, phase: "loading" });
    readCurrent(path)
      .then((current) => setDiff((state) => (state?.path === path ? { path, phase: "ready", current } : state)))
      .catch((error: unknown) => setDiff((state) => (state?.path === path ? { path, phase: "error", message: error instanceof Error ? error.message : String(error) } : state)));
  };

  const selectClass = "border-input bg-background h-8 rounded-md border px-1.5 text-[12px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:h-9";

  return (
    <section aria-label="Workspace changes" data-testid="explorer-changes" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-1">
      {unsaved.length > 0 ? (
        <div data-testid="explorer-changes-unsaved" className="space-y-0.5">
          <h3 className="text-role-meta">Unsaved in the editor · {String(unsaved.length)}</h3>
          <ul className="space-y-px">
            {unsaved.map((path) => (
              <li key={path}>
                <button type="button" onClick={() => onOpen(path)} className="hover:bg-muted/60 flex w-full min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-[12px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:min-h-11">
                  <PencilLine aria-hidden="true" className="text-warning size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate font-mono">{path}</span>
                  <span className="text-warning shrink-0 text-[11px]">not saved</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="space-y-1">
        <h3 className="text-role-meta">Workspace changes · {String(total)}</h3>
        <p className="text-muted-foreground text-[11.5px]">
          Seen since the Explorer opened. Files changed outside the app are labelled "source unknown"; there is no saved history beyond this session.
        </p>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter changes">
          <label className="sr-only" htmlFor="explorer-changes-kind">
            Kind of change
          </label>
          <select id="explorer-changes-kind" data-testid="explorer-changes-kind" value={filter.kind} onChange={(event) => setFilter({ ...filter, kind: event.currentTarget.value as ChangeFilter["kind"] })} className={selectClass}>
            <option value="all">All kinds</option>
            <option value="created">Created</option>
            <option value="modified">Modified</option>
            <option value="deleted">Deleted</option>
            <option value="renamed">Renamed</option>
          </select>
          <label className="sr-only" htmlFor="explorer-changes-origin">
            Source of change
          </label>
          <select id="explorer-changes-origin" data-testid="explorer-changes-origin" value={filter.origin} onChange={(event) => setFilter({ ...filter, origin: event.currentTarget.value as EventOrigin | "all" })} className={selectClass}>
            <option value="all">Any source</option>
            <option value="agent">By the agent</option>
            <option value="ui">By you</option>
            <option value="observed">Source unknown</option>
          </select>
          <label className="sr-only" htmlFor="explorer-changes-text">
            Filter by path
          </label>
          <Input id="explorer-changes-text" data-testid="explorer-changes-text" type="search" placeholder="Filter paths" value={filter.text} onChange={(event) => setFilter({ ...filter, text: event.currentTarget.value })} className="h-8 w-36 flex-1 font-mono text-[12px] max-lg:h-9" />
        </div>
      </div>

      {records.length === 0 ? (
        <p data-testid="explorer-changes-empty" className="text-muted-foreground text-[12px]">
          {total === 0 ? "No changes yet. Files the agent, the terminal or you change appear here." : "No change matches the filter."}
        </p>
      ) : (
        <ul className="space-y-px">
          {records.map((record) => {
            const previous = record.kind === "modified" ? previousText(record.path) : undefined;
            return (
              <li key={record.path} data-testid="explorer-change" data-kind={record.kind} data-origin={record.origin} className="space-y-1">
                <div className="flex min-w-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={record.kind === "deleted" || record.isDirectory}
                    onClick={() => onOpen(record.path)}
                    className="hover:bg-muted/60 flex min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-[12px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default disabled:hover:bg-transparent max-lg:min-h-11"
                  >
                    {ICON[record.kind]}
                    <span className="sr-only">{kindLabel(record.kind)}: </span>
                    <span className={cn("min-w-0 truncate font-mono", record.kind === "deleted" && "line-through opacity-70")} title={record.path}>
                      {record.from !== undefined ? `${record.from} → ` : ""}
                      {record.path}
                      {record.isDirectory ? "/" : ""}
                    </span>
                    <span data-testid="explorer-change-origin" className={cn("ml-auto shrink-0 text-[11px]", record.origin === "agent" ? "text-primary" : "text-muted-foreground")}>
                      {originLabel(record.origin)}
                    </span>
                  </button>
                  {previous !== undefined ? (
                    <button
                      type="button"
                      aria-pressed={diff?.path === record.path}
                      aria-label={`Compare ${record.path} with the version seen before`}
                      title="Compare with the version seen before"
                      data-testid="explorer-change-diff"
                      onClick={() => showDiff(record.path)}
                      className="text-muted-foreground hover:bg-muted/60 hover:text-foreground flex size-7 shrink-0 items-center justify-center rounded outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:size-11"
                    >
                      <FileDiff aria-hidden="true" className="size-3.5" />
                    </button>
                  ) : null}
                </div>
                {diff?.path === record.path && previous !== undefined ? (
                  diff.phase === "loading" ? (
                    <p className="text-muted-foreground px-1.5 text-[12px]">Reading the current version…</p>
                  ) : diff.phase === "error" ? (
                    <p role="alert" className="text-destructive px-1.5 text-[12px]">
                      Could not read the current version: {diff.message}
                    </p>
                  ) : (
                    <DiffView oldText={previous} newText={diff.current} oldLabel="Seen before" newLabel="Current" testId="explorer-change-diffview" />
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
