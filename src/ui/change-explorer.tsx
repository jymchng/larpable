/**
 * The change explorer (UI PRD §9.4).
 *
 * Files the agent *actually touched* during the run, grouped by what happened to them.
 * The data comes from the transcript's tool records — `write_file`, `edit_file`,
 * `delete_file`, `create_directory` — which are the loop's own execution records; §9.4
 * explicitly forbids inferring changes from assistant message text, so the assistant's
 * prose is never read here.
 *
 * A file that was written twice in one run appears once, with the final outcome: the
 * newest record decides whether it exists as created/modified or was deleted after being
 * written.
 */

import { FilePlus2, FilePen, FileX2 } from "lucide-react";
import type { ReactNode } from "react";

import type { ChatEntry } from "@/ui/chat";
import { cn } from "@/lib/utils";

export type ChangeAction = "created" | "modified" | "deleted";

export interface ChangeRecord {
  path: string;
  action: ChangeAction;
  /** True when the tool call failed; a failed write did not necessarily happen. */
  failed: boolean;
}

export interface ChangeExplorerProps {
  entries: readonly ChatEntry[];
  /** Paths the listing diff observed as changed (the explorer's own watch). */
  observedPaths?: readonly string[];
  className?: string;
}

const WRITE_TOOLS = new Set(["write_file", "edit_file", "delete_file", "create_directory"]);

/** Derive the change list from the transcript's tool records, newest last, folded by path. */
export function deriveChanges(entries: readonly ChatEntry[]): ChangeRecord[] {
  const byPath = new Map<string, ChangeRecord>();
  for (const entry of entries) {
    if (entry.kind !== "tool" || !WRITE_TOOLS.has(entry.name)) continue;
    const path = entry.summary.trim();
    if (path.length === 0) continue;
    const action: ChangeAction =
      entry.name === "delete_file" ? "deleted" : entry.name === "edit_file" ? "modified" : "created";
    // write_file on an existing path is a modification; without the earlier listing we
    // keep the tool's own name: `edit_file` is the agent's statement of intent, and a
    // write over a file the run itself created is folded below by the newest-record rule.
    byPath.set(path, { path, action, failed: entry.status === "failed" });
  }
  return [...byPath.values()];
}

export function ChangeExplorer({ entries, observedPaths = [], className }: ChangeExplorerProps): ReactNode {
  const changes = deriveChanges(entries);

  if (changes.length === 0) {
    return (
      <div data-testid="change-explorer-empty" className={cn("px-1", className)}>
        <p className="text-[12px] font-medium">No file changes yet</p>
        <p className="text-muted-foreground mt-0.5 text-[11.5px]">
          Files the agent creates, edits or deletes appear here while it works.
        </p>
      </div>
    );
  }

  const created = changes.filter((change) => change.action === "created");
  const modified = changes.filter((change) => change.action === "modified");
  const deleted = changes.filter((change) => change.action === "deleted");

  const observed = new Set(observedPaths);

  const group = (title: string, records: readonly ChangeRecord[], testId: string, icon: ReactNode): ReactNode =>
    records.length === 0 ? null : (
      <div data-testid={testId} className="space-y-0.5">
        <h3 className="text-muted-foreground text-[10px] font-semibold tracking-[0.1em] uppercase">
          {title} <span className="font-mono normal-case">{String(records.length)}</span>
        </h3>
        <ul className="space-y-px">
          {records.map((record) => (
            <li
              key={`${record.action}:${record.path}`}
              data-testid="change-row"
              data-action={record.action}
              data-failed={record.failed ? "true" : "false"}
              className={cn(
                "flex items-center gap-1.5 rounded px-1 py-0.5 text-[12px]",
                record.failed && "text-destructive",
              )}
            >
              <span aria-hidden="true" className="shrink-0 [&_svg]:size-3.5">{icon}</span>
              <span className="min-w-0 flex-1 truncate font-mono" title={record.path}>
                {record.path}
              </span>
              {observed.has(record.path) ? (
                <span
                  data-testid="change-observed"
                  role="img"
                  aria-label="Seen in the workspace listing"
                  title="The workspace listing saw this change"
                  className="bg-success size-1.5 shrink-0 rounded-full"
                />
              ) : null}
              {record.failed ? (
                <span className="text-destructive shrink-0 font-mono text-[10px]">failed</span>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    );

  return (
    <div data-testid="change-explorer" className={cn("min-h-0 flex-1 space-y-2 overflow-y-auto", className)}>
      {group("Created", created, "changes-created", <FilePlus2 />)}
      {group("Modified", modified, "changes-modified", <FilePen />)}
      {group("Deleted", deleted, "changes-deleted", <FileX2 />)}
    </div>
  );
}
