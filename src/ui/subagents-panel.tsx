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
import { Ban, ChevronDown, ChevronRight, GitBranch, Info, Loader2, Send, TriangleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { StatusDot, type StatusTone } from "@/ui/components/status-dot";
import { deriveSubagentView, type SubagentDiffView, type SubagentRow, type SubagentView } from "@/ui/subagent-view";
import type { RegistryTask, RegistryStatus } from "@/agent/task-registry";
import type { SubagentActivityRecord } from "@/agent/subagent-host";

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

/**
 * What came back from `onInstruct`.
 *
 * Not a bare `void`, which is what a "fire and forget" prop would be: §12's `instruct` can *refuse*, and a
 * refusal the panel cannot see is indistinguishable from a delivered instruction. So the caller reports both
 * outcomes, and it may add a notice on success. `App.tsx` currently supplies none: an acceptance from a runner
 * that opened its instruction channel is a real delivery, and one that never opened it is a refusal the host
 * makes itself (§12). The optional notice stays for a caller that genuinely has something to add.
 */
export type InstructFeedback = { ok: true; notice?: string } | { ok: false; reason: string };

export interface SubagentsPanelProps {
  /** The registry's snapshot. The caller re-renders when this changes. */
  tree: readonly RegistryTask[];
  /** Task -> branch and path, from the host (it is the only thing that knows the mapping). */
  worktrees?: ReadonlyMap<string, { branch: string; path: string }> | null;
  /** Activity per task, from the host — the only thing that sees the events (§14.2, §14.3). */
  activity?: ReadonlyMap<string, SubagentActivityRecord> | null;
  /**
   * §14.5 "inspect diffs": a parsed diff per task, or a stated reason it could not be read.
   *
   * Fetched by the caller rather than here, because reading a diff is a guest command with a byte bound and an
   * error case, and this component must stay a pure function of its props. Absent means "not fetched", which
   * renders nothing — deliberately not "no changes", which would be an invented claim.
   */
  diffs?: ReadonlyMap<string, SubagentDiffView> | null;
  /**
   * Ask for a task's diff (§14.5). Called when a row is opened, not before.
   *
   * Opening the details block is the moment the diff becomes useful, so that is when it is read — a pane that
   * fetched for every task would run one guest `git` per subagent the moment the inspector mounted, for rows
   * nobody opened. Absent means no fetch is possible, and the diff block then renders nothing rather than
   * claiming the task changed nothing.
   */
  onRequestDiff?: ((taskId: string) => void) | undefined;
  /** Active and queued counts against the limit (§7). */
  capacity?: { running: number; queued: number; max: number } | null;
  /** Cancel one task and its children. Absent means the panel offers no cancel. */
  onCancel?: (taskId: string) => void;
  /**
   * Send an instruction to a running task (§14.5, §12). Absent means the panel offers no instruct control.
   *
   * The *refusal* is the host's to make — only a running task can be instructed — and the panel reports what
   * came back rather than hiding it: a control that silently does nothing looks identical to one that worked.
   */
  onInstruct?: (taskId: string, instruction: string) => InstructFeedback;
  /** Why the panel has nothing to show, when it is not simply empty. */
  unavailableReason?: string | null;
}

const EMPTY_EXPLANATION =
  "When the agent delegates work, each subagent appears here with the branch it is working on, what it has done so far, and what it produced.";

export function SubagentsPanel({
  tree,
  worktrees = null,
  capacity = null,
  activity = null,
  diffs = null,
  onRequestDiff,
  onCancel,
  onInstruct,
  unavailableReason = null,
}: SubagentsPanelProps) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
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

  const view = deriveSubagentView(tree, { capacity, worktrees, activity, diffs });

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
            expanded={expanded === row.id}
            canCancel={onCancel !== undefined && (row.status === "running" || row.status === "queued")}
            canInstruct={onInstruct !== undefined}
            onAskCancel={() => setConfirming(row.id)}
            onConfirmCancel={() => cancel(row.id)}
            onDismiss={() => setConfirming(null)}
            // One row open at a time: two expanded detail blocks in a narrow inspector column push the tree
            // off screen, and comparing two runs side by side is not what this pane is for.
            onToggle={() => {
              const opening = expanded !== row.id;
              setExpanded(opening ? row.id : null);
              // Fetch on open, once. The map is the guard the user cares about ("is this being read yet?"),
              // and `use-agent-chat` holds the in-flight set that stops a double click from racing.
              if (opening && row.diff === null) onRequestDiff?.(row.id);
            }}
            {...(onInstruct === undefined ? {} : { onInstruct: (instruction: string) => onInstruct(row.id, instruction) })}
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
  expanded,
  canCancel,
  canInstruct,
  onAskCancel,
  onConfirmCancel,
  onDismiss,
  onToggle,
  onInstruct,
}: {
  row: SubagentRow;
  confirming: boolean;
  expanded: boolean;
  canCancel: boolean;
  canInstruct: boolean;
  onAskCancel: () => void;
  onConfirmCancel: () => void;
  onDismiss: () => void;
  onToggle: () => void;
  /** Absent when the caller has no host to send to; the control is then not offered at all. */
  onInstruct?: (instruction: string) => InstructFeedback;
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

      {/* §14.3: the compressed activity, always shown when anything at all was reported. The individual
          events stay available beneath it, so this is a summary of a list that still exists, not a
          replacement for it. */}
      {row.compressed.groups.length > 0 ? (
        <div data-testid="subagent-activity" className="flex flex-col gap-0.5">
          <ul className="text-muted-foreground text-[11px] leading-snug">
            {row.compressed.groups.map((group) => (
              <li key={group.key} data-testid="subagent-activity-group" data-group={group.key}>
                {group.label}
              </li>
            ))}
          </ul>
          {/* The cap is stated where the number lives: a count that is silently a floor is the kind of
              understatement this pane exists to avoid. */}
          {row.compressed.dropped > 0 ? (
            <p data-testid="subagent-activity-dropped" className="text-muted-foreground text-[10px]">
              {row.compressed.dropped} earlier {row.compressed.dropped === 1 ? "event is" : "events are"} no longer held.
            </p>
          ) : null}
        </div>
      ) : null}

      <button
        type="button"
        data-testid="subagent-details-toggle"
        aria-expanded={expanded}
        onClick={onToggle}
        className="text-muted-foreground hover:text-foreground flex items-center gap-0.5 self-start rounded text-[11px]"
      >
        {expanded ? (
          <ChevronDown aria-hidden="true" className="size-3" />
        ) : (
          <ChevronRight aria-hidden="true" className="size-3" />
        )}
        {expanded ? "Hide details" : "View details"}
      </button>

      {expanded ? <SubagentDetails row={row} canInstruct={canInstruct} onInstruct={onInstruct} /> : null}
    </li>
  );
}

/**
 * §14.2's full set of fields for one task, plus §14.5's "send instructions".
 *
 * Deliberately does not re-derive anything: every value here came from `deriveSubagentView`, so the detail
 * view and the row cannot disagree about the same fact. What it adds is *placement* — the fields a compact
 * row has no space for — and the instruct control, which needs a text input and a refusal message.
 *
 * Never renders an approve/merge control: §11 leaves integration to the foreground agent, which reads
 * `review_integration` and merges with its own tools. A button here would be that blind auto-merge wearing a
 * UI, and `tests/subagents-panel.test.tsx` asserts its absence.
 */
function SubagentDetails({
  row,
  canInstruct,
  onInstruct,
}: {
  row: SubagentRow;
  canInstruct: boolean;
  onInstruct?: (instruction: string) => InstructFeedback;
}) {
  const [draft, setDraft] = useState("");
  const [outcome, setOutcome] = useState<InstructFeedback | null>(null);

  const send = (): void => {
    if (onInstruct === undefined) return;
    const text = draft.trim();
    if (text.length === 0) return;
    try {
      const feedback = onInstruct(text);
      setOutcome(feedback);
      // Cleared only when the caller accepted it, so a refusal leaves the text where the user can act on it.
      if (feedback.ok) setDraft("");
    } catch (error) {
      // A throwing caller is reported, not swallowed: an instruction that vanished is worse than an error.
      setOutcome({ ok: false, reason: error instanceof Error ? error.message : String(error) });
    }
  };

  return (
    <div
      data-testid="subagent-details"
      className="border-border/60 mt-0.5 flex flex-col gap-1 border-t pt-1 text-[11px] leading-snug"
    >
      {/* §14.2 "task description": the whole prompt, not the row's bounded title. */}
      <div>
        <p className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase">Task</p>
        <p data-testid="subagent-description" className="whitespace-pre-wrap">
          {row.description}
        </p>
      </div>

      {row.currentActivity !== null ? (
        <div>
          <p className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase">Now</p>
          <p data-testid="subagent-current-activity">{row.currentActivity}</p>
        </div>
      ) : null}

      <div>
        <p className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase">Where</p>
        {/* Working directory and branch are one fact here because the host records them together; a task
            with no worktree says so rather than leaving the section blank. */}
        <p data-testid="subagent-worktree">
          {row.worktree === null ? "No worktree: this task works in the shared tree." : row.worktree.path}
        </p>
        {row.worktree !== null ? (
          <p data-testid="subagent-detail-branch" className="font-mono text-[10px]">
            {row.worktree.branch}
          </p>
        ) : null}
      </div>

      <div>
        <p
          data-testid="subagent-tool-calls-count"
          className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase"
        >
          Tool calls ({row.toolCalls})
        </p>
        {row.toolCalls === 0 ? (
          <p data-testid="subagent-tool-calls" className="text-muted-foreground">
            None reported.
          </p>
        ) : (
          <ol data-testid="subagent-tool-calls" className="flex flex-col gap-0.5">
            {/* Every entry, in arrival order: this is §14.3's "individual events remain inspectable". */}
            {row.activity.map((entry, index) => (
              <li key={`${String(index)}-${entry.kind}`} data-testid="subagent-event" className="font-mono text-[10px] break-words">
                {entry.kind === "message" ? <span className="whitespace-pre-wrap">{entry.text}</span> : `${entry.name} ${entry.summary}`}
              </li>
            ))}
          </ol>
        )}
      </div>

      {row.changedFiles.length > 0 ? (
        <div>
          <p className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase">
            Changed files ({row.changedFiles.length})
          </p>
          <ul className="font-mono text-[10px]">
            {row.changedFiles.map((file) => (
              <li key={file} data-testid="subagent-detail-file">
                {file}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <SubagentDiff view={row.diff} />

      {row.tests !== null ? (
        <div>
          <p className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase">Tests</p>
          {/* Three facts, never one: "executed but no counts parsed" and "3 passed" are different claims,
              and the runner's default report is the former. */}
          <p data-testid="subagent-tests">
            {row.tests.executed.length === 0
              ? "No test command was run."
              : `${row.tests.executed.join(", ")} — ${String(row.tests.passed)} passed, ${String(row.tests.failed)} failed.`}
          </p>
        </div>
      ) : null}

      {row.summary !== null ? (
        <div>
          <p className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase">Result</p>
          <p data-testid="subagent-detail-result" className="whitespace-pre-wrap">
            {row.summary}
          </p>
        </div>
      ) : null}

      {canInstruct && onInstruct !== undefined ? (
        <div className="flex flex-col gap-1">
          <label
            htmlFor={`subagent-instruction-${row.id}`}
            className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase"
          >
            Send an instruction
          </label>
          <div className="flex items-center gap-1">
            <input
              id={`subagent-instruction-${row.id}`}
              data-testid="subagent-instruct-input"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") send();
              }}
              placeholder="e.g. use the existing helper"
              className="border-border/60 bg-surface/60 min-w-0 flex-1 rounded border px-1.5 py-0.5 text-[11px]"
            />
            <button
              type="button"
              data-testid="subagent-instruct"
              aria-label={`Send an instruction to ${row.title}`}
              onClick={send}
              className="text-muted-foreground hover:text-foreground shrink-0 rounded p-0.5"
            >
              <Send aria-hidden="true" className="size-3" />
            </button>
          </div>
          {/* The host's own refusal, word for word: it names the status when the task is no longer running,
              which is the refusal a person will actually meet. A notice is still honoured for a caller that
              wants to qualify an acceptance, but the app no longer supplies one: an acceptance from a runner
              that opened its channel is a real delivery, and one that did not is a refusal. */}
          {outcome !== null && !outcome.ok ? (
            <p data-testid="subagent-instruct-refusal" className="text-warning">
              {outcome.reason}
            </p>
          ) : null}
          {outcome !== null && outcome.ok && outcome.notice !== undefined ? (
            <p data-testid="subagent-instruct-notice" className="text-muted-foreground">
              {outcome.notice}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * §14.5 "inspect diffs": git's hunks, rendered as git wrote them.
 *
 * Three states, each said out loud, because this is a review aid and a review aid that hides what it could not
 * read is worse than none:
 *
 *   - **no diff fetched** — nothing is shown at all. Rendering "no changes" here would be an invented claim:
 *     the caller may simply not have asked yet.
 *   - **could not read it** — the reason, in the caller's own words. Never an empty diff.
 *   - **read it** — each file, its change kind, and its hunks with line numbers. A truncated read says so at
 *     the bottom, and a binary file says it is binary instead of showing bytes.
 *
 * Collapsed per file so a 40-file change opens without burying the rest of the detail view; the summary line
 * carries the numbers, so a reviewer can decide what to open.
 */
function SubagentDiff({ view }: { view: SubagentDiffView | null }): React.JSX.Element | null {
  if (view === null) return null;
  if (!view.ok) {
    return (
      <div>
        <p className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase">Diff</p>
        {/* The word "could not" matters: an empty diff and an unread one are different facts, and the second
            is the one a reviewer must not mistake for the first. */}
        <p data-testid="subagent-diff-unavailable" className="text-warning text-[10px]">
          Could not read the diff, so nothing here says whether the changes are reviewable: {view.reason}
        </p>
      </div>
    );
  }
  if (view.files.length === 0) {
    return (
      <div>
        <p className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase">Diff</p>
        {/* A read that found nothing: a real fact, and different from the state above. */}
        <p data-testid="subagent-diff-empty" className="text-muted-foreground text-[10px]">
          The diff was read and is empty: this task left no committed or uncommitted change.
        </p>
      </div>
    );
  }

  return (
    <div>
      <p className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase">
        Diff ({view.files.length} {view.files.length === 1 ? "file" : "files"})
      </p>
      <ul className="space-y-1">
        {view.files.map((file) => (
          <li key={`${file.oldPath ?? ""}->${file.path}`} data-testid="subagent-diff-file">
            <p className="font-mono text-[10px]">
              <span className="text-muted-foreground">{file.change}</span> {file.path}
              {file.oldPath !== null && file.oldPath !== file.path ? (
                <span className="text-muted-foreground"> (was {file.oldPath})</span>
              ) : null}
              <span className="text-muted-foreground">
                {" "}
                +{file.added} −{file.removed}
              </span>
            </p>
            {file.binary ? (
              // The bytes are deliberately not rendered: they are not text, and pretending otherwise produces
              // mojibake that looks like a corrupt diff rather than a binary file.
              <p data-testid="subagent-diff-binary" className="text-muted-foreground text-[10px]">
                Binary file: git does not diff its contents.
              </p>
            ) : (
              file.hunks.map((hunk, index) => (
                <div key={`${hunk.header}-${String(index)}`} className="mt-1">
                  <p className="text-muted-foreground font-mono text-[10px]">{hunk.header}</p>
                  <pre className="overflow-x-auto font-mono text-[10px] leading-tight">
                    {hunk.lines.map((line, lineIndex) => (
                      <div
                        key={`${String(lineIndex)}-${line.kind}`}
                        data-testid={`subagent-diff-line-${line.kind}`}
                        className={cn(
                          line.kind === "added" && "text-success",
                          line.kind === "removed" && "text-destructive",
                          line.kind === "context" && "text-muted-foreground",
                        )}
                      >
                        <span className="inline-block w-10 shrink-0 text-right opacity-60">
                          {line.oldLine ?? ""}
                        </span>
                        <span className="inline-block w-10 shrink-0 text-right opacity-60">
                          {line.newLine ?? ""}
                        </span>
                        <span className="pl-2">
                          {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
                          {line.text}
                        </span>
                      </div>
                    ))}
                  </pre>
                </div>
              ))
            )}
          </li>
        ))}
      </ul>
      {view.truncated ? (
        // Explicit, because a truncated diff that does not say so lets a reviewer approve a part they believe
        // is the whole.
        <p data-testid="subagent-diff-truncated" className="text-warning text-[10px]">
          This diff was truncated: what is shown is the beginning, not all of it.
        </p>
      ) : null}
    </div>
  );
}
