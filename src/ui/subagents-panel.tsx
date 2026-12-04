/**
 * The Subagents panel (PRD 09 §14): what the foreground agent delegated, what each is doing, and what to do
 * with the results.
 *
 * ## What it is, and what it deliberately is not
 *
 * It is `deriveSubagentView` rendered: the counts, the tree with its worktrees and blockers, each task's
 * progress and result, and a cancel. It owns no state of its own beyond a confirmation — the view model is
 * a pure function of the registry snapshot, and everything it *says* was decided there and is tested there.
 * This file is layout and wiring.
 *
 * It does **not** merge anything. §11's integration review is the `review_integration` tool's job and the
 * foreground agent's decision; a button here that merged a branch would be the "automatically merge without
 * review" §11 forbids, wearing a UI. So the panel shows each task's branch and the review's advice by way of
 * the chat transcript, and stops at that.
 *
 * ## The rules it inherits, and therefore does not restate
 *
 * - A queued task is never shown as starting, and a blocked task names the prerequisite that failed
 *   (`blockedBy`), because a stalled queue that looks like progress is the specific lie this pane could tell.
 * - Progress is "N steps" and the last message, never a bar: nothing knows how many steps remain.
 * - The header leads with the failure when a finished tree is not clean.
 * - Partial and needs-intervention read as needing attention, not as success.
 *
 * ## Why cancel has a confirmation and nothing else does
 *
 * §13.1 makes cancellation the user's decision and §13.3 says a failure must not stop siblings — so a
 * cancel is destructive to running work and irreversible (the worktree is preserved, the run is not). The
 * Processes panel sets the precedent: "destructive actions require confirmation where appropriate" (§6.3),
 * one click to ask, one to confirm.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Ban, GitBranch, Info, Loader2, TriangleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { StatusDot, type StatusTone } from "@/ui/components/status-dot";
import { deriveSubagentView, type SubagentRow, type SubagentView } from "@/ui/subagent-view";
import type { RegistryTask, RegistryStatus } from "@/agent/task-registry";

/** What the status means, in a word. Never colour alone (the dot says it to a screen reader). */
const STATUS_LABEL: Record<RegistryStatus, string> = {
  queued: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  partial: "Needs review",
  "needs-intervention": "Needs you",
};

/**
 * Tone per status.
 *
 * `partial` and `needs-intervention` are amber rather than red: §10 keeps them distinct from `failed`
 * precisely because the work is not worthless, and painting them the same red would undo that distinction in
 * the one place a person actually looks.
 */
const STATUS_TONE: Record<RegistryStatus, StatusTone> = {
  queued: "grey",
  running: "amber",
  completed: "green",
  failed: "red",
  cancelled: "grey",
  partial: "amber",
  "needs-intervention": "amber",
};

export interface SubagentsPanelProps {
  /** The registry's snapshot. The caller re-renders when this changes. */
  tree: readonly RegistryTask[];
  /** Task -> branch and path, from the host (it is the only thing that knows the mapping). */
  worktrees?: ReadonlyMap<string, { branch: string; path: string }> | null;
  /** Progress text per task, in order. */
  progress?: ReadonlyMap<string, readonly string[]> | null;
  /** Active and queued counts against the limit (§7). */
  capacity?: { running: number; queued: number; max: number } | null;
  /** Cancel one task and its children. Absent means the panel offers no cancel. */
  onCancel?: (taskId: string) => void;
  /** Why the panel has nothing to show, when it is not simply empty. */
  unavailableReason?: string | null;
}

const EMPTY_EXPLANATION =
  "When the agent delegates work, each subagent appears here with the branch it is working on, what it has done so far, and what it produced.";

export function SubagentsPanel({
  tree,
  worktrees = null,
  progress = null,
  capacity = null,
  onCancel,
  unavailableReason = null,
}: SubagentsPanelProps) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const cancel = useCallback(
    (taskId: string) => {
      if (onCancel === undefined) return;
      setConfirming(null);
      // Called synchronously, not inside a promise chain. The Processes panel defers its `onStop` to keep a
      // spinner going while an async backend call settles; here the caller's cancel is a registry call that
      // returns immediately, and deferring it made the *only* observable effect of the click happen a
      // microtask later — which is not something a test (or a reader of the code) should have to know.
      try {
        onCancel(taskId);
      } catch {
        // A throwing caller must not leave the confirm buttons stuck on screen for a task that is gone.
        if (mounted.current) setConfirming((current) => (current === taskId ? null : current));
      }
    },
    [onCancel],
  );

  if (unavailableReason !== null && unavailableReason !== "") {
    return (
      <div data-testid="subagents-unavailable" className="flex flex-col items-center gap-1 px-3 py-6 text-center">
        <Info aria-hidden="true" className="text-muted-foreground/60 size-5" />
        <p className="text-[13px] font-medium">Subagents are unavailable</p>
        <p className="text-muted-foreground max-w-[40ch] text-[12px] leading-relaxed">{unavailableReason}</p>
      </div>
    );
  }

  const view = deriveSubagentView(tree, { capacity, worktrees, progress });

  if (view.rows.length === 0) {
    return (
      <div data-testid="subagents-empty" className="flex flex-col items-center gap-1 px-3 py-6 text-center">
        <Info aria-hidden="true" className="text-muted-foreground/60 size-5" />
        <p className="text-[13px] font-medium">No subagents yet</p>
        <p className="text-muted-foreground max-w-[46ch] text-[12px] leading-relaxed">{EMPTY_EXPLANATION}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <SubagentsHeader view={view} />
      <ul data-testid="subagents-list" aria-label="Delegated subagents" className="flex flex-col gap-1">
        {view.rows.map((row) => (
          <SubagentListRow
            key={row.id}
            row={row}
            confirming={confirming === row.id}
            canCancel={onCancel !== undefined && (row.status === "running" || row.status === "queued")}
            onAskCancel={() => setConfirming(row.id)}
            onConfirmCancel={() => cancel(row.id)}
            onDismiss={() => setConfirming(null)}
          />
        ))}
      </ul>
    </div>
  );
}

function SubagentsHeader({ view }: { view: SubagentView }) {
  const { counts, capacity } = view;
  return (
    <div data-testid="subagents-header" className="flex flex-wrap items-baseline justify-between gap-1 px-1">
      <p data-testid="subagents-overall" className="text-[12px] font-medium">
        {view.overall}
      </p>
      <p className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase">
        {/* The limit is shown whenever it is known, because "2 running" means different things at 3 and 12. */}
        {capacity.max > 0
          ? `${String(capacity.running)} / ${String(capacity.max)} running · ${String(capacity.queued)} queued`
          : `${String(counts.running)} running · ${String(counts.queued)} queued`}
      </p>
    </div>
  );
}

function SubagentListRow({
  row,
  confirming,
  canCancel,
  onAskCancel,
  onConfirmCancel,
  onDismiss,
}: {
  row: SubagentRow;
  confirming: boolean;
  canCancel: boolean;
  onAskCancel: () => void;
  onConfirmCancel: () => void;
  onDismiss: () => void;
}) {
  const blocked = row.blockedBy.length > 0;
  return (
    <li
      data-testid="subagent-row"
      data-status={row.status}
      className="border-border/60 bg-surface/40 flex flex-col gap-1 rounded-md border px-2 py-1.5"
      // Depth is shown with a left rule rather than nesting boxes, so a child reads as subordinate without
      // shrinking the text or the hit targets.
      style={{ marginLeft: `${String(row.depth * 10)}px` }}
    >
      <div className="flex items-start gap-1.5">
        {row.status === "running" ? (
          <Loader2 aria-hidden="true" className="text-warning mt-0.5 size-3 shrink-0 animate-spin" />
        ) : (
          <StatusDot tone={STATUS_TONE[row.status]} label={STATUS_LABEL[row.status]} className="mt-1" />
        )}
        <div className="min-w-0 flex-1">
          <p data-testid="subagent-title" className="truncate text-[12px] font-medium">
            {row.title}
          </p>
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 font-mono text-[10px] tracking-[0.14em] uppercase">
            {/* The word, not only the dot: colour is never the only channel. */}
            <span data-testid="subagent-status">{STATUS_LABEL[row.status]}</span>
            {row.worktree !== null ? (
              <span data-testid="subagent-branch" className="flex min-w-0 items-center gap-0.5 normal-case">
                <GitBranch aria-hidden="true" className="size-2.5 shrink-0" />
                <span className="truncate">{row.worktree.branch}</span>
              </span>
            ) : null}
            {row.steps > 0 ? (
              <span data-testid="subagent-steps">
                {row.steps} {row.steps === 1 ? "step" : "steps"}
              </span>
            ) : null}
          </div>
        </div>
        {canCancel ? (
          confirming ? (
            <span className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="subagent-cancel-confirm"
                onClick={onConfirmCancel}
                className="text-destructive hover:bg-destructive/10 rounded px-1 text-[11px] font-medium"
              >
                Stop
              </button>
              <button
                type="button"
                data-testid="subagent-cancel-dismiss"
                onClick={onDismiss}
                className="text-muted-foreground hover:bg-surface rounded px-1 text-[11px]"
              >
                Keep
              </button>
            </span>
          ) : (
            <button
              type="button"
              data-testid="subagent-cancel"
              aria-label={`Stop ${row.title}`}
              onClick={onAskCancel}
              className="text-muted-foreground hover:text-destructive shrink-0 rounded p-0.5"
            >
              <Ban aria-hidden="true" className="size-3" />
            </button>
          )
        ) : null}
      </div>

      {/* A blocked task names why, so a queue that will never move is not mistaken for one that is slow. */}
      {blocked ? (
        <p data-testid="subagent-blocked" className="text-warning flex items-center gap-1 text-[11px]">
          <TriangleAlert aria-hidden="true" className="size-3 shrink-0" />
          Blocked: {row.blockedBy.join(", ")} did not finish cleanly.
        </p>
      ) : null}

      {row.lastMessage !== null && row.status === "running" ? (
        <p data-testid="subagent-last-message" className="text-muted-foreground truncate text-[11px]">
          {row.lastMessage}
        </p>
      ) : null}

      {row.summary !== null ? (
        <p data-testid="subagent-summary" className={cn("text-[11px] leading-snug", row.status === "failed" && "text-destructive")}>
          {row.summary}
        </p>
      ) : null}

      {/* Reasons are shown for anything that is not a clean success, in §10's own words. */}
      {row.reasons.length > 0 ? (
        <ul data-testid="subagent-reasons" className="text-muted-foreground list-disc pl-4 text-[11px] leading-snug">
          {row.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}

      {row.changedFiles.length > 0 ? (
        <p data-testid="subagent-files" className="text-muted-foreground font-mono text-[10px]">
          {row.changedFiles.length} {row.changedFiles.length === 1 ? "file" : "files"}: {row.changedFiles.slice(0, 3).join(", ")}
          {row.changedFiles.length > 3 ? `, +${String(row.changedFiles.length - 3)}` : ""}
        </p>
      ) : null}
    </li>
  );
}
