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
 * - **"Executed 24 tests" is not available, so it is not shown.** §14.3's example counts individual tests.
 *   The runner reports tool calls and assistant messages, and its default test report counts *commands*
 *   (`passed`/`failed` stay 0 unless a caller parses a reporter). `compressActivity` therefore counts what
 *   exists and says what each line counts — see its own note, which is the honest version of that example.
 */

import type { SubagentActivityEntry, SubagentActivityRecord } from "@/agent/subagent-host";
import type { SubagentTestReport } from "@/agent/subagent-result";
import type { RegistryTask, RegistryStatus } from "@/agent/task-registry";
import type { DiffFile } from "@/ui/subagent-diff";
import { planCancellation, type TaskNode, type TaskStatus } from "@/agent/cancellation";

/** One row in the tree. */
export interface SubagentRow {
  id: string;
  /** The first line of the prompt, which is the task's title as delegation wrote it. */
  title: string;
  /**
   * The task as it was delegated, whole (§14.2 "task description").
   *
   * Not derived from `title`: the title is the bounded first line for a row label, and the description is what
   * the foreground agent actually asked for. Truncating this one would delete the task's requirements.
   */
  description: string;
  status: RegistryStatus;
  /** The branch and path, when the host allocated a worktree (§14.2). */
  worktree: { branch: string; path: string } | null;
  /** Depends on these ids (§9). */
  dependsOn: readonly string[];
  /** Ids of prerequisites that failed, so this task will never start by itself. */
  blockedBy: readonly string[];
  /** How many activity entries arrived (messages and tool calls). A count, never a percentage. */
  steps: number;
  /** The last *message* the subagent wrote, if one arrived. */
  lastMessage: string | null;
  /**
   * Every event the host recorded, in arrival order (§14.2 "progress", §14.3's "individual events remain
   * inspectable").
   *
   * Kept whole rather than pre-summarised: `compressed` below is a *view* of this list, so the detail view can
   * always reveal what the compression counted.
   */
  activity: readonly SubagentActivityEntry[];
  /** How many earlier entries the host discarded to stay bounded. Always said, never silently dropped. */
  activityDropped: number;
  /** The §14.3 compression of `activity`. */
  compressed: CompressedActivity;
  /** How many tool calls were made: §14.1's "12 tool calls", counted from real entries. */
  toolCalls: number;
  /**
   * What the subagent is doing now, in one line — only while it is running.
   *
   * Null for a settled task on purpose: "current activity" of a finished run is its last activity, and showing
   * that under the word "now" would present history as a live state.
   */
  currentActivity: string | null;
  /** True when this task is working right now. */
  active: boolean;
  /** Results, when there are any (§14.3's detail view). */
  summary: string | null;
  changedFiles: readonly string[];
  /** What the tests actually did (§14.2 "test results"), or null when no result arrived. */
  tests: SubagentTestReport | null;
  /** One line per reason this is not a clean success. */
  reasons: readonly string[];
  /** §14.5: the diff of this task's work, or why it could not be read. Null when nothing was fetched. */
  diff: SubagentDiffView | null;
  /** Nesting depth: 0 for a root task, 1 for its child. */
  depth: number;
}

/**
 * A task's diff, as the detail view shows it (§14.5).
 *
 * Two states and no third: a diff that was read (`ok`), or a stated reason it was not. There is deliberately
 * no representation of "read successfully and was empty" *as* a failure, and no representation of a failure as
 * empty — that distinction is the difference between "this task changed nothing" and "I could not look", and
 * conflating them is how a review approves work nobody read.
 */
export type SubagentDiffView =
  | { ok: true; files: readonly DiffFile[]; truncated: boolean }
  | { ok: false; reason: string };

/**
 * One line of the §14.3 compression: a kind of thing a subagent did, and how many times.
 *
 * `key` is stable so the panel can attach a testid and a caller can assert on it without matching prose;
 * `label` is the sentence a person reads.
 */
export interface ActivityGroup {
  key: string;
  label: string;
  count: number;
}

/** §14.3's grouped summary, plus the numbers that keep it honest. */
export interface CompressedActivity {
  groups: readonly ActivityGroup[];
  /** How many activity entries were compressed into `groups`. */
  events: number;
  /** How many earlier entries the host no longer holds, so the counts are known to be a floor. */
  dropped: number;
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

/**
 * Which §14.3 line a tool call belongs to, by tool name.
 *
 * Read off `SUBAGENT_TOOL_NAMES` in `subagent-runner.ts`, which is the complete set a subagent can be offered:
 * nothing here is a guess about a tool the runner might make up. A name not listed falls back to its own
 * group in `compressActivity`, so a tool added to the allow-list later is *counted and named*, never dropped
 * from the summary and never silently folded into "other".
 *
 * The modification verbs share one line because §14.3's example says "Modified 4 files", not "wrote 2, edited
 * 1, deleted 1" — but each call keeps its own verb in the detail list beneath.
 */
const TOOL_GROUPS: ReadonlyMap<string, "read" | "modified" | "commands"> = new Map([
  ["read_file", "read"],
  ["write_file", "modified"],
  ["edit_file", "modified"],
  ["delete_file", "modified"],
  ["execute_command", "commands"],
]);

/** The sentence for a group key, or null when the key is a tool name with no group of its own. */
function labelFor(key: string, count: number): string {
  const noun = (one: string, many: string): string => (count === 1 ? one : many);
  switch (key) {
    case "read":
      return `Read ${String(count)} ${noun("file", "files")}`;
    case "modified":
      return `Modified ${String(count)} ${noun("file", "files")}`;
    case "commands":
      return `Ran ${String(count)} ${noun("command", "commands")}`;
    case "tests":
      return `Executed ${String(count)} ${noun("test command", "test commands")}`;
    case "messages":
      return `Sent ${String(count)} ${noun("message", "messages")}`;
    default:
      return `${key} ×${String(count)}`;
  }
}

/** §14.3's fixed order, so two renders of the same activity never reorder the lines. */
const GROUP_ORDER: readonly string[] = ["read", "modified", "commands", "tests", "messages"];

/**
 * Compress a task's activity into §14.3's grouped counts.
 *
 * ## What the real messages are, and what this therefore counts
 *
 * The runner reports exactly two things (`subagent-runner.ts`'s `forward`): one `message` per **assistant
 * turn** (not per streamed delta), and one `tool` per **tool call**, carrying the tool's name and its most
 * identifying argument. There is no per-file event, no per-test event and no typed `read`/`write` vocabulary —
 * the *tool name* is the only reliable classification signal, which is why this groups on it.
 *
 * So every count here is a count of **calls**, not of distinct things:
 *
 * - "Read 8 files" means `read_file` was called eight times. Read the same file twice and it counts twice;
 *   the detail list beneath shows both, and this note is the reason the panel does not claim "8 files read".
 * - "Modified 4 files" is `write_file` + `edit_file` + `delete_file` calls, for §14.3's wording.
 * - "Ran 3 commands" is `execute_command` calls — which may include a test run, because a test run *is* a
 *   command. The test line below is the one derived from the run's own test report, not from matching
 *   command text, so a test command appears in both lines and neither count is wrong.
 * - "Executed N test commands" comes from `tests.executed`, which the runner builds from the `execute_command`
 *   calls that actually ran a test command. It is absent when no result arrived, because before a settle
 *   nothing has parsed test evidence and this module will not guess from a command's text.
 *
 * §14.3's own example says "Executed 24 tests". That count does not exist in this system: the default runner
 * does not parse a reporter, so `passed`/`failed` are 0 unless a caller supplies a real one, and a per-test
 * event is never reported. A "24 tests" line here would be the invented number the view model's header warns
 * about, so the count of *test commands* is what is shown, and the pass/fail counts appear as the report's own
 * numbers beside it.
 */
export function compressActivity(
  entries: readonly SubagentActivityEntry[],
  options: { dropped?: number; tests?: SubagentTestReport | null } = {},
): CompressedActivity {
  const counts = new Map<string, number>();
  const bump = (key: string): void => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  for (const entry of entries) {
    if (entry.kind === "message") {
      bump("messages");
      continue;
    }
    bump(TOOL_GROUPS.get(entry.name) ?? entry.name);
  }
  const executedTests = options.tests?.executed.length ?? 0;
  if (executedTests > 0) counts.set("tests", executedTests);

  // Known groups first in §14.3's order, then any tool the allow-list has that this map does not know, in
  // first-appearance order — never dropped, because a summary that omits a whole kind of work is a summary
  // that lies by silence.
  const keys = [
    ...GROUP_ORDER.filter((key) => (counts.get(key) ?? 0) > 0),
    ...[...counts.keys()].filter((key) => !GROUP_ORDER.includes(key)),
  ];
  return {
    groups: keys.map((key) => ({ key, label: labelFor(key, counts.get(key) ?? 0), count: counts.get(key) ?? 0 })),
    events: entries.length,
    dropped: options.dropped ?? 0,
  };
}

/**
 * What a running subagent is doing now: its most recent entry, whatever kind it is.
 *
 * Returns null for a settled task: the last thing a finished run did is history, and labelling history "now"
 * is a lie about liveness. That is the same rule as `active`, applied to a sentence instead of a dot.
 */
function currentActivityOf(status: RegistryStatus, entries: readonly SubagentActivityEntry[]): string | null {
  if (status !== "running") return null;
  const last = entries[entries.length - 1];
  if (last === undefined) return null;
  return last.kind === "message" ? last.text : `${last.name} ${last.summary}`.trim();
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
    /**
     * Activity per task, as the host reported it (§14.2, §14.3).
     *
     * A map of *records*, because the host caps each task's list and reports what it discarded: taking a bare
     * `readonly string[]` here would force this module either to hide the truncation or to invent it.
     */
    activity?: ReadonlyMap<string, SubagentActivityRecord> | null;
    /**
     * §14.5 "inspect diffs". A parsed diff per task, or a stated reason it could not be read.
     *
     * Supplied rather than fetched here: this module is pure and synchronous (it is called during render), and
     * reading a diff needs the guest and the network of a git call. The caller owns the fetch and its honesty —
     * the shape below deliberately has no "empty diff" case, so a caller cannot present a failed read as
     * "this task changed nothing", which would be a false clean bill of health.
     */
    diffs?: ReadonlyMap<string, SubagentDiffView> | null;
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
    const record = options.activity?.get(task.id);
    const entries: readonly SubagentActivityEntry[] = record?.entries ?? [];
    const result = task.result;
    const lastMessage = [...entries].reverse().find((entry) => entry.kind === "message");
    return {
      id: task.id,
      title: titleOf(task),
      description: task.prompt,
      status: task.status,
      worktree: options.worktrees?.get(task.id) ?? null,
      dependsOn,
      blockedBy,
      steps: entries.length,
      lastMessage: lastMessage === undefined ? null : lastMessage.text,
      activity: entries,
      activityDropped: record?.dropped ?? 0,
      compressed: compressActivity(entries, {
        dropped: record?.dropped ?? 0,
        tests: result === null ? null : result.tests,
      }),
      toolCalls: entries.filter((entry) => entry.kind === "tool").length,
      currentActivity: currentActivityOf(task.status, entries),
      active: task.status === "running",
      summary: result === null ? null : result.summary,
      changedFiles: result === null ? [] : result.changedFiles,
      tests: result === null ? null : result.tests,
      // A failure produced no result, so `result.reasons` is empty exactly when there is most to say. Measured
      // in a real browser: a task that failed at worktree allocation rendered as a bare "FAILED" with no reason
      // at all, while the registry held the real message in `lastProblem`. The reason is the one thing a person
      // looking at a failed task needs, so it is read from whichever source actually has it — the classified
      // result's reasons when there is a result, the registry's last problem otherwise.
      reasons: result === null ? (task.lastProblem === null ? [] : [task.lastProblem]) : result.reasons,
      diff: options.diffs?.get(task.id) ?? null,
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
