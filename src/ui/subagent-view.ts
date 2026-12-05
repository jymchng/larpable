/**
 * The subagent tree, as the §14 panel renders it (PRD 09 §14.1, §14.2, §14.5).
 *
 * ## Why a pure derivation and not state in the component
 *
 * `agent-activity.ts` and `readiness.ts` both establish this pattern and both explain why: the
 * stale-closure bug in `availability.ts` is what happens when a view computes its own truth from mutable
 * sources. So this takes the registry's snapshot and returns exactly what the pane draws — no timers, no
 * subscriptions, no inference about a task the registry has not reported.
 *
 * ## What it refuses to invent
 *
 * - **Progress is not a percentage.** A task reports steps; it does not report how many remain, because
 *   nothing knows that. A bar that fills on guesswork is the §17.2 honesty failure in visual form, so
 *   `steps` is a count of what arrived and `active` says only "this one is working now".
 * - **A queued task is not "starting".** §9's order is real: a task behind a dependency has not begun, and
 *   saying "starting" makes a stalled queue look like progress.
 * - **A blocked task names why.** `blockedBy` is the failed prerequisite ids, from the gate's own view, so
 *   the user reads the cause rather than "waiting".
 * - **No overall success.** `summariseTree` in the registry deliberately reports counts for this reason;
 *   `overall` here is a phrase about state, never a claim that the work is good.
 */

import type { RegistryTask, RegistryStatus } from "@/agent/task-registry";
import { planCancellation, type TaskNode, type TaskStatus } from "@/agent/cancellation";

/** One row in the tree. */
export interface SubagentRow {
  id: string;
  /** The first line of the prompt, which is the task's title as delegation wrote it. */
  title: string;
  status: RegistryStatus;
  /** The branch and path, when the host allocated a worktree (§14.2). */
  worktree: { branch: string; path: string } | null;
  /** Depends on these ids (§9). */
  dependsOn: readonly string[];
  /** Ids of prerequisites that failed, so this task will never start by itself. */
  blockedBy: readonly string[];
  /** How many progress messages arrived. A count, never a percentage (see the header). */
  steps: number;
  /** The last progress message, if one arrived. */
  lastMessage: string | null;
  /** True when this task is working right now. */
  active: boolean;
  /** Results, when there are any (§14.3's detail view). */
  summary: string | null;
  changedFiles: readonly string[];
  /** One line per reason this is not a clean success. */
  reasons: readonly string[];
  /** Nesting depth: 0 for a root task, 1 for its child. */
  depth: number;
}

/** The §14.1 counts. */
export interface SubagentCounts {
  total: number;
  running: number;
  queued: number;
  /** Terminal, so the user can tell a finished tree from a stalled one. */
  settled: number;
  failed: number;
}

export interface SubagentView {
  rows: readonly SubagentRow[];
  counts: SubagentCounts;
  /**
   * One sentence about the whole tree, for the panel header.
   *
   * Says nothing about quality: "3 tasks finished" is true even if all three failed, and the failed count
   * beside it is what tells the user the rest. A single "all done!" would be the dishonest summary.
   */
  overall: string;
  /** The concurrency ceiling and what it is doing right now (§7, §14.1). */
  capacity: { running: number; queued: number; max: number };
}

/** The first line of a prompt, bounded, for a row label. */
function titleOf(task: RegistryTask): string {
  const firstLine = task.prompt.split("\n").find((line) => line.trim().length > 0) ?? task.id;
  const trimmed = firstLine.trim();
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}…` : trimmed;
}

/** The registry status as `cancellation.ts` sees it, for the dependency query only. */
function toNode(task: RegistryTask, depth: number): TaskNode & { depth: number } {
  const status: TaskStatus =
    task.status === "partial" || task.status === "needs-intervention" ? "failed" : task.status;
  return { id: task.id, parentId: task.parentId, status, dependsOn: task.dependsOn ?? [], depth };
}

/**
 * Flatten the tree into rows, parents before their children, with depth.
 *
 * Recursive rather than iterative because cancellation and dependency logic in this codebase already walk
 * `parentId` recursively and a tree of dozens is what §7 permits at most.
 */
function flatten(tree: readonly RegistryTask[]): { task: RegistryTask; depth: number }[] {
  const byParent = new Map<string | null, RegistryTask[]>();
  for (const task of tree) {
    const key = task.parentId;
    const existing = byParent.get(key);
    if (existing === undefined) byParent.set(key, [task]);
    else existing.push(task);
  }
  const rows: { task: RegistryTask; depth: number }[] = [];
  const walk = (parentId: string | null, depth: number): void => {
    for (const task of byParent.get(parentId) ?? []) {
      rows.push({ task, depth });
      walk(task.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

/**
 * Build the panel's view.
 *
 * `worktrees` is supplied by the caller because the registry does not hold it: the host knows which branch
 * it allocated for which task, and duplicating that fact into the tree would give two sources of truth for
 * it. A task without an entry has no worktree, which is the honest reading.
 */
export function deriveSubagentView(
  tree: readonly RegistryTask[],
  options: {
    capacity?: { running: number; queued: number; max: number } | null;
    worktrees?: ReadonlyMap<string, { branch: string; path: string }> | null;
    /** Progress text per task, as the host reported it. */
    progress?: ReadonlyMap<string, readonly string[]> | null;
  } = {},
): SubagentView {
  const flat = flatten(tree);
  const statusById = new Map(tree.map((task) => [task.id, task.status]));

  const rows: SubagentRow[] = flat.map(({ task, depth }) => {
    const dependsOn = task.dependsOn ?? [];
    // Only a *failed* prerequisite blocks permanently; one that is merely unfinished is "waiting", and the
    // distinction is what stops a queue from looking stalled when it is progressing.
    const blockedBy = dependsOn.filter((id) => {
      const status = statusById.get(id);
      return status === "failed" || status === "cancelled" || status === "partial" || status === "needs-intervention";
    });
    const messages = options.progress?.get(task.id) ?? [];
    const result = task.result;
    return {
      id: task.id,
      title: titleOf(task),
      status: task.status,
      worktree: options.worktrees?.get(task.id) ?? null,
      dependsOn,
      blockedBy,
      steps: messages.length,
      lastMessage: messages.length === 0 ? null : (messages[messages.length - 1] ?? null),
      active: task.status === "running",
      summary: result === null ? null : result.summary,
      changedFiles: result === null ? [] : result.changedFiles,
      // A failure produced no result, so `result.reasons` is empty exactly when there is most to say. Measured
      // in a real browser: a task that failed at worktree allocation rendered as a bare "FAILED" with no reason
      // at all, while the registry held the real message in `lastProblem`. The reason is the one thing a person
      // looking at a failed task needs, so it is read from whichever source actually has it — the classified
      // result's reasons when there is a result, the registry's last problem otherwise.
      reasons: result === null ? (task.lastProblem === null ? [] : [task.lastProblem]) : result.reasons,
      depth,
    };
  });

  const counts: SubagentCounts = {
    total: rows.length,
    running: rows.filter((row) => row.status === "running").length,
    queued: rows.filter((row) => row.status === "queued").length,
    settled: rows.filter((row) => !["running", "queued"].includes(row.status)).length,
    failed: rows.filter((row) => row.status === "failed" || row.status === "partial" || row.status === "needs-intervention")
      .length,
  };

  return {
    rows,
    counts,
    overall: describeOverall(counts),
    capacity: options.capacity ?? { running: counts.running, queued: counts.queued, max: 0 },
  };
}

/**
 * The header sentence.
 *
 * Every branch names counts, and the failing one leads with the failure rather than burying it after "3
 * finished". A person scanning the header should be able to stop reading after it.
 */
export function describeOverall(counts: SubagentCounts): string {
  if (counts.total === 0) return "No subagents have been delegated.";
  const noun = counts.total === 1 ? "subagent" : "subagents";
  if (counts.failed > 0 && counts.running === 0 && counts.queued === 0) {
    return `${String(counts.total)} ${noun} finished, ${String(counts.failed)} of them not cleanly.`;
  }
  if (counts.failed > 0) {
    return `${String(counts.running)} of ${String(counts.total)} ${noun} working, ${String(counts.failed)} need attention.`;
  }
  if (counts.running > 0) {
    const queued = counts.queued > 0 ? `, ${String(counts.queued)} queued` : "";
    return `${String(counts.running)} of ${String(counts.total)} ${noun} working${queued}.`;
  }
  if (counts.queued > 0) {
    return `${String(counts.queued)} waiting to start; nothing is running.`;
  }
  return `${String(counts.total)} ${noun} finished.`;
}

/**
 * Which tasks a cancel of `id` would stop, before it happens (§13.1, §13.2).
 *
 * Delegated to `cancellation.ts` rather than reimplemented: that module owns the subtree walk, the
 * preserving of the worktree, and the terminal-state rules, and a second implementation here would drift
 * from it. This wrapper exists only to supply the nodes.
 */
export function cancelPreview(tree: readonly RegistryTask[], id: string): { ids: readonly string[]; note: string } {
  const nodes = flatten(tree).map(({ task, depth }) => toNode(task, depth));
  const plan = planCancellation(nodes, id);
  return { ids: plan.cancelled, note: plan.entries.map((entry) => entry.note).join(" ") };
}
