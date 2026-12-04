/**
 * Agent communication and cancellation/failure decisions for subagent orchestration
 * (PRD 09 §12 and §13).
 *
 * ## Why this module only decides, and never acts
 *
 * Every requirement in §13 is a *decision* with a *side effect* attached: "stop the agent", "terminate
 * associated processes", "preserve the worktree". Those side effects live in a worker that owns
 * processes and a repository. If the decision is tangled with them, the decision cannot be tested
 * without a real process and a real checkout — and a cancellation bug is exactly the kind of thing that
 * cannot be found by reading code. So this module takes plain task records in, returns instructions
 * out, and starts nothing: no timers, no processes, no filesystem, no git.
 *
 * Concretely, the outputs are shaped for a caller that already exists:
 *
 * - `planCancellation` returns the set to cancel plus the concrete actions to perform, so the caller's
 *   loop is "for each action, do it" rather than "re-derive what cancellation means".
 * - `planFailureIsolation` names what the failure must *not* touch, because §13.3's guarantee is a
 *   negative and a negative is easy to lose when the code only returns "what changed".
 * - `decideRetry` refuses by default. See the honesty notes below.
 *
 * ## The three deliberate refusals, and why each one is a refusal
 *
 * 1. **No automatic retry of work that is not declared idempotent.** §13.4's last line is the whole
 *    reason `decideRetry` exists: "Do not automatically rerun potentially non-idempotent operations."
 *    The tempting implementation retries once "just to be safe", and that is a data-loss bug — a crashed
 *    worker may have half-applied a git checkout, a file write or a dependency install, and re-running
 *    it on top of the partial state doubles the damage. Idempotency is therefore a *declaration* the
 *    caller must make (`idempotent: true`); absence means non-idempotent, because an unproven claim is
 *    the bug. Nothing in this module infers idempotency from a task name or a previous success.
 * 2. **No peer-to-peer messaging.** §12: "Do not implement unrestricted peer-to-peer agent messaging in
 *    the initial release. The orchestrator is the authoritative communication channel." `sendInstruction`
 *    therefore only accepts the foreground as the sender and returns a *refusal* (never throws) for a
 *    subagent-originated instruction, so a caller that tries it gets a sentence to show rather than an
 *    exception it will swallow. Subagents talk to the foreground through `AgentEvent`s, which is the
 *    other half of §12.
 * 3. **No instruction is reported as delivered to a task that is not running.** A queued, finished or
 *    cancelled task has nobody listening. Accepting the instruction would make the foreground believe it
 *    changed a run's direction when nothing read the text. The refusal names the actual state so the
 *    caller can decide (start it, or wait, or drop the instruction).
 *
 * ## The honesty rules that shaped the return types
 *
 * - `preserveWorktree` is typed as the literal `true`, not `boolean`. §13.1 says cancellation must
 *   preserve the worktree; §13.4 says the same for a worker crash. A `false` is not a policy option we
 *   offer, so the type does not offer it — a caller cannot set it even by mistake.
 * - A task that never ran is never described as "stopped". A queued child of a cancelled parent is
 *   removed from the queue (`wasRunning: false`, no stop actions); saying we stopped something that was
 *   not executing would make the audit trail wrong in the direction that hides real runaway processes.
 * - An unknown task id is reported as unknown. It is not treated as cancelled (inventing a state) nor as
 *   finished (allowing the caller to proceed as if the work happened). `planCancellation` returns
 *   `known: false` and an `unknown` list, and `nothingToDo` stays `false` for it so a caller cannot read
 *   "nothing to do" as "done".
 */

import type { OrchestrationTask } from "./orchestration";

// ---------------------------------------------------------------------------------------------
// Shared task record
// ---------------------------------------------------------------------------------------------

/** The lifecycle state of a task, as the orchestration layer records it. */
export type TaskStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/**
 * A node in the orchestration tree.
 *
 * It extends §9's `OrchestrationTask` rather than re-declaring `dependsOn`, so a caller can pass the
 * same records it already gave the scheduler and the dependency edges are not maintained twice.
 * `parentId: null` is the foreground's own task: every other node has a parent, because §13.2
 * propagation is defined over that tree.
 */
export interface TaskNode extends OrchestrationTask {
  parentId: string | null;
  status: TaskStatus;
}

/** §13.1 and §13.4: the worktree survives cancellation and failure. Not a configurable. */
export const PRESERVE_WORKTREE = true as const;

// ---------------------------------------------------------------------------------------------
// §13.1 / §13.2 cancellation
// ---------------------------------------------------------------------------------------------

/**
 * The work a caller must do to stop one task (§13.1).
 *
 * Each is a *kind*, not a handle: this module does not know a tool-call id or a process id, and
 * inventing placeholders for them would be worse than naming the operation. The caller resolves them
 * from its own registry.
 */
export type CancellationActionKind =
  /** Stop handing new model turns to the task. First, so no new work appears while we tear down. */
  | "stop-agent-loop"
  /** Withdraw in-flight tool calls where the tool supports it. */
  | "cancel-tool-calls"
  /** Kill the processes the task started (dev server, test runner, shell). */
  | "terminate-processes"
  /** Release the worker slot/handle so it can be reused. */
  | "stop-worker"
  /**
   * Record the task as cancelled. Last on purpose: if a kill fails, the recorded state must not claim
   * the task is stopped, and the caller's error path then still sees it as running.
   */
  | "mark-task-cancelled";

export interface CancellationAction {
  kind: CancellationActionKind;
  taskId: string;
}

/**
 * What happened to one task in a cancellation plan.
 *
 * The distinction between `cancelled-running` and `cancelled-queued` is the whole honesty requirement
 * of §13.2: both end up cancelled, but only the first had anything to stop.
 */
export type CancellationOutcome =
  /** Was executing; actions stop it. */
  | "cancelled-running"
  /** Was queued for a worker; removed from the queue without any stop action, because it never ran. */
  | "cancelled-queued"
  /** Had already completed; its work stands and nothing is stopped. */
  | "already-completed"
  /** Had already failed; a failure is a fact, not something that can be cancelled after the fact. */
  | "already-failed"
  /** Already cancelled; cancelling again would log a second stop that never happened. */
  | "already-cancelled"
  /** Named by the tree walk but not present in the tree. Never counted as cancelled. */
  | "unknown";

export interface CancellationEntry {
  taskId: string;
  outcome: CancellationOutcome;
  /** The state found before the decision. `"unknown"` when the id is not in the tree. */
  wasStatus: TaskStatus | "unknown";
  /** True only for `cancelled-running`: the only case where anything was actually executing. */
  wasRunning: boolean;
  /** Always `true`. See the header: §13.1 does not make this optional. */
  preserveWorktree: true;
  /** Ordered work for the caller; empty for no-ops and unknown ids. */
  actions: readonly CancellationAction[];
  /** One sentence for the UI or the audit log, stating what was and was not done. */
  note: string;
}

export interface CancellationPlan {
  /** The task the caller asked to cancel. */
  requested: string;
  /** False when `requested` is not in the tree. Everything else in the plan is then empty. */
  known: boolean;
  /** Pre-order: the requested task, then its descendants in tree order. Deterministic. */
  entries: readonly CancellationEntry[];
  /** Ids whose recorded state becomes `cancelled`. Queued and running only. */
  cancelled: readonly string[];
  /** Ids that keep the state they had (already terminal). */
  noop: readonly string[];
  /** Ids named but absent from the tree. Never cancelled. */
  unknown: readonly string[];
  /**
   * True only when everything requested was already terminal or cancelled — i.e. the caller has no work
   * to do *and* every id resolved. False for an unknown id, so "nothing to do" can never be mistaken for
   * "it was handled".
   */
  nothingToDo: boolean;
}

const POST_CANCEL_ACTIONS = [
  "stop-agent-loop",
  "cancel-tool-calls",
  "terminate-processes",
  "stop-worker",
  "mark-task-cancelled",
] as const satisfies readonly CancellationActionKind[];

function actionsFor(outcome: Exclude<CancellationOutcome, "unknown">, taskId: string): CancellationAction[] {
  if (outcome === "cancelled-running") return POST_CANCEL_ACTIONS.map((kind) => ({ kind, taskId }));
  // A queued task has no loop, no tool call, no process and no worker yet (§13.1's list of things to stop
  // presumes they exist). Only the bookkeeping changes.
  if (outcome === "cancelled-queued") return [{ kind: "mark-task-cancelled", taskId }];
  return [];
}

/** Never `"unknown"`: this is only called for a task that is in the tree. The narrower return type says so. */
function outcomeFor(status: TaskStatus): Exclude<CancellationOutcome, "unknown"> {
  switch (status) {
    case "running":
      return "cancelled-running";
    case "queued":
      return "cancelled-queued";
    case "completed":
      return "already-completed";
    case "failed":
      return "already-failed";
    case "cancelled":
      return "already-cancelled";
  }
}

const NOTE_BY_OUTCOME: Record<Exclude<CancellationOutcome, "unknown">, string> = {
  "cancelled-running": "Was running: its loop, tool calls, processes and worker are stopped, and its worktree is kept for inspection.",
  "cancelled-queued": "Was queued and never started, so it was removed from the queue; nothing was stopped because nothing was running.",
  "already-completed": "Had already completed before the cancellation, so its work stands and nothing was stopped.",
  "already-failed": "Had already failed; the failure stands and is not converted into a cancellation.",
  "already-cancelled": "Was already cancelled; this request changed nothing.",
};

/**
 * The subtree that §13.2 must cancel when `requestedId` is cancelled: the task itself and every
 * descendant, active *and* queued.
 *
 * ## Why the whole subtree, and not just the running part
 *
 * A queued descendant would start as soon as a slot frees, which after the parent is cancelled means
 * doing work nobody will collect. §13.2 says "all its active and queued subagents", so the walk visits
 * every child and does not prune at a finished intermediate node: `parent → A (completed) → B (running)`
 * still cancels `B`, because `B` is executing even though `A` is not.
 *
 * ## Why the order is parent-then-descendants
 *
 * The parent is what would dispatch more work, so stopping it first closes the tap; then the children
 * are stopped. Within a level the order follows the caller's array, then its children's order, which
 * makes the plan reproducible and diffable. A cycle in a malformed `parentId` graph is guarded by the
 * visited set, so a bad tree cannot hang the cancellation path (the one place that must always answer).
 *
 * ## What is deliberately *not* here
 *
 * Siblings of `requestedId` and unrelated tasks are untouched. Cancelling a parent must not become
 * "cancel everything", which would turn a scoped user action into a workspace-wide stop.
 */
export function planCancellation(tree: readonly TaskNode[], requestedId: string): CancellationPlan {
  const byId = new Map<string, TaskNode>();
  const children = new Map<string, TaskNode[]>();
  for (const task of tree) {
    // First record wins for a duplicated id: a plan built on the last duplicate could contradict the
    // one the caller is looking at, and silently picking either is worse than being stable.
    if (!byId.has(task.id)) byId.set(task.id, task);
    if (task.parentId !== null) {
      const siblings = children.get(task.parentId);
      if (siblings === undefined) children.set(task.parentId, [task]);
      else siblings.push(task);
    }
  }

  if (!byId.has(requestedId)) {
    return {
      requested: requestedId,
      known: false,
      entries: [],
      cancelled: [],
      noop: [],
      unknown: [requestedId],
      nothingToDo: false,
    };
  }

  const ordered: TaskNode[] = [];
  const visited = new Set<string>();
  const walk = (node: TaskNode): void => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    ordered.push(node);
    for (const child of children.get(node.id) ?? []) walk(child);
  };
  const root = byId.get(requestedId);
  if (root === undefined) {
    // Unreachable: checked immediately above. Kept so the control flow does not depend on the map lookup
    // being remembered, which is exactly how "unknown" ids become "cancelled" by accident.
    return { requested: requestedId, known: false, entries: [], cancelled: [], noop: [], unknown: [requestedId], nothingToDo: false };
  }
  walk(root);

  const entries: CancellationEntry[] = [];
  const cancelled: string[] = [];
  const noop: string[] = [];

  for (const task of ordered) {
    const outcome = outcomeFor(task.status);
    const entry: CancellationEntry = {
      taskId: task.id,
      outcome,
      wasStatus: task.status,
      wasRunning: task.status === "running",
      preserveWorktree: PRESERVE_WORKTREE,
      actions: actionsFor(outcome, task.id),
      note: NOTE_BY_OUTCOME[outcome],
    };
    entries.push(entry);
    if (outcome === "cancelled-running" || outcome === "cancelled-queued") cancelled.push(task.id);
    else noop.push(task.id);
  }

  return {
    requested: requestedId,
    known: true,
    entries,
    cancelled,
    noop,
    unknown: [],
    nothingToDo: cancelled.length === 0,
  };
}

// ---------------------------------------------------------------------------------------------
// §13.3 failure isolation
// ---------------------------------------------------------------------------------------------

export interface FailureIsolationPlan {
  failed: string;
  /** False when `failedId` is not in the tree; every list is then empty. */
  known: boolean;
  /**
   * Tasks executing now that stay executing, including the failed task's own running children.
   * §13.3's guarantee, stated positively.
   */
  stillRunning: readonly string[];
  /**
   * Tasks still waiting for a worker that stay queued, including the failed task's own queued children.
   * Listed even though they may be poor bets: they *are* queued, and saying otherwise would be a lie
   * about state rather than a decision about it.
   */
  stillQueued: readonly string[];
  /**
   * Tasks that could never start without the failed one, directly or transitively (§9's blocked
   * prerequisites). They are not cancelled — they are reported, because the foreground decides whether
   * to drop them or re-dispatch the prerequisite.
   */
  blockedByFailure: readonly string[];
  /**
   * Children of the failed task, whatever their state: the parent that would collect their result is
   * gone. A running or queued orphan also appears in `stillRunning`/`stillQueued`, because it genuinely
   * is running or queued; this list says the extra thing — nobody is waiting for it. Cancelling them is
   * the foreground's option, not this function's.
   */
  orphaned: readonly string[];
  /** Everything else, listed so the isolation is visible and not merely implied. */
  untouched: readonly string[];
  /**
   * Always empty. A failure decision cancels nothing; §13.3 forbids the automatic termination, and an
   * empty list here is the machine-checkable form of that sentence.
   */
  cancelled: readonly [];
  note: string;
}

/**
 * What a failure does and does not affect (§13.3).
 *
 * The load-bearing output is the negative: siblings of the failed task keep running, and the function
 * cannot cancel anything even if a caller wanted it to (the `cancelled` field is the literal empty
 * tuple). §13.3 gives the foreground the decision; a module that quietly propagated a failure down
 * every branch would make that decision irrelevant.
 */
export function planFailureIsolation(tree: readonly TaskNode[], failedId: string): FailureIsolationPlan {
  const byId = new Map<string, TaskNode>();
  for (const task of tree) if (!byId.has(task.id)) byId.set(task.id, task);

  if (!byId.has(failedId)) {
    return {
      failed: failedId,
      known: false,
      stillRunning: [],
      stillQueued: [],
      blockedByFailure: [],
      orphaned: [],
      untouched: [],
      cancelled: [],
      note: `No task "${failedId}" is in the tree, so there is no failure to isolate. Nothing was changed.`,
    };
  }

  // Reverse dependency edges: who can no longer start because this task did not succeed.
  const dependants = new Map<string, string[]>();
  for (const task of tree) {
    for (const dependency of task.dependsOn ?? []) {
      const list = dependants.get(dependency);
      if (list === undefined) dependants.set(dependency, [task.id]);
      else list.push(task.id);
    }
  }
  const blocked = new Set<string>();
  const frontier = [failedId];
  while (frontier.length > 0) {
    const current = frontier.pop();
    if (current === undefined) break;
    for (const dependant of dependants.get(current) ?? []) {
      // A cycle among dependants must not loop forever; the set is the guard as well as the answer.
      if (dependant === failedId || blocked.has(dependant)) continue;
      blocked.add(dependant);
      frontier.push(dependant);
    }
  }

  const orphaned: string[] = [];
  for (const task of tree) if (task.parentId === failedId) orphaned.push(task.id);

  const stillRunning: string[] = [];
  const stillQueued: string[] = [];
  const untouched: string[] = [];

  for (const task of tree) {
    if (task.id === failedId) continue;
    // A blocked task is named in `blockedByFailure` and not repeated here: the two lists answer different
    // questions ("can this ever start?" vs "what is happening right now"), and a task appearing as both
    // "still queued" and "blocked" reads as a contradiction to whoever renders it.
    if (blocked.has(task.id)) continue;
    if (task.status === "running") stillRunning.push(task.id);
    else if (task.status === "queued") stillQueued.push(task.id);
    else untouched.push(task.id);
  }

  return {
    failed: failedId,
    known: true,
    stillRunning,
    stillQueued,
    blockedByFailure: [...blocked],
    orphaned,
    untouched,
    cancelled: [],
    note:
      `"${failedId}" failed. ${String(stillRunning.length)} other task(s) keep running: a failure is not a ` +
      `reason to stop work that does not depend on it. The foreground decides what happens to the blocked ` +
      `and orphaned tasks.`,
  };
}

// ---------------------------------------------------------------------------------------------
// §13.4 worker failure and the retry decision
// ---------------------------------------------------------------------------------------------

/**
 * The upper bound on attempts this module will honour, whatever a policy asks for.
 *
 * A policy is caller-supplied configuration, and configuration is where "just set it to 100" lives. A
 * bounded attempt count is part of the requirement, so the bound is enforced here rather than trusted.
 */
export const MAX_RETRY_ATTEMPTS = 5;

export interface RetryPolicy {
  /** Total attempts allowed, counting the one that failed. Clamped into [1, MAX_RETRY_ATTEMPTS]. */
  maxAttempts: number;
  /**
   * Explicit permission to retry work that is *not* declared idempotent. Off in the default policy, and
   * the default is the only safe starting point: a caller that wants this must write it down, which is
   * the "retries must be explicit" half of §13.4.
   */
  allowNonIdempotentRetries: boolean;
}

/**
 * The default policy. `maxAttempts` is the ceiling for operations that declared themselves idempotent;
 * for everything else the effective ceiling is one attempt, because `allowNonIdempotentRetries: false`
 * refuses before the count is consulted. That asymmetry is deliberate: idempotency is a property the
 * caller proved, and re-running proven work is not the dangerous case.
 */
export const DEFAULT_RETRY_POLICY: RetryPolicy = { maxAttempts: 3, allowNonIdempotentRetries: false };

export interface RetryRequest {
  taskId: string;
  /**
   * Declared by the dispatcher, not inferred. `undefined` and `false` are the same thing here: unproven
   * work is non-idempotent work.
   */
  idempotent?: boolean;
  /** How many attempts have already run, including the one that failed. Must be at least 1. */
  attemptsMade: number;
  /** When omitted, `DEFAULT_RETRY_POLICY` applies. */
  policy?: RetryPolicy;
  /** A cancelled task is never retried, whatever the policy says. */
  cancelled?: boolean;
}

export type RetryRefusalCode =
  /** §13.4's main rule: unproven idempotency, no explicit permission. */
  | "non-idempotent"
  /** The bounded attempt count is used up. */
  | "attempts-exhausted"
  /** `attemptsMade` is not a positive whole number; guessing would let a loop run unbounded. */
  | "invalid-attempts"
  /** Retrying a cancelled run would resurrect work the user stopped. */
  | "cancelled";

export type RetryDecision =
  | { retry: true; taskId: string; attempt: number; reason: string }
  | { retry: false; taskId: string; code: RetryRefusalCode; reason: string };

function normaliseAttempts(value: number): number {
  if (!Number.isFinite(value)) return 1;
  const whole = Math.floor(value);
  if (whole < 1) return 1;
  return whole > MAX_RETRY_ATTEMPTS ? MAX_RETRY_ATTEMPTS : whole;
}

/**
 * Whether to run a failed operation again (§13.4).
 *
 * Order matters, and this is the honesty trap the module was written for:
 *
 * 1. Cancelled wins: a user stop is not a crash to recover from.
 * 2. A nonsense attempt count is refused rather than normalised into "0 attempts made", which is the
 *    direction that permits another run.
 * 3. Count exhaustion next, so no later rule can bypass the bound.
 * 4. Only then idempotency: unproven idempotency without explicit permission is the default refusal, and
 *    it is deliberately last to be *checked* so that its message is the one a caller sees for ordinary
 *    work — "I will not rerun something that may not be safe to rerun" is the answer they need.
 */
export function decideRetry(request: RetryRequest): RetryDecision {
  const policy = request.policy ?? DEFAULT_RETRY_POLICY;
  const maxAttempts = normaliseAttempts(policy.maxAttempts);

  if (request.cancelled === true) {
    return {
      retry: false,
      taskId: request.taskId,
      code: "cancelled",
      reason: `"${request.taskId}" was cancelled, so it is not retried; a stop is not a crash to recover from.`,
    };
  }

  if (!Number.isInteger(request.attemptsMade) || request.attemptsMade < 1) {
    return {
      retry: false,
      taskId: request.taskId,
      code: "invalid-attempts",
      reason:
        `"${request.taskId}" reported ${String(request.attemptsMade)} attempts made; at least one attempt must ` +
        `have run for there to be a failure to retry, so no retry is scheduled.`,
    };
  }

  if (request.attemptsMade >= maxAttempts) {
    return {
      retry: false,
      taskId: request.taskId,
      code: "attempts-exhausted",
      reason:
        `"${request.taskId}" has already used ${String(request.attemptsMade)} of ${String(maxAttempts)} allowed ` +
        `attempt(s), so it is not retried automatically.`,
    };
  }

  if (request.idempotent !== true && !policy.allowNonIdempotentRetries) {
    return {
      retry: false,
      taskId: request.taskId,
      code: "non-idempotent",
      reason:
        `"${request.taskId}" is not declared idempotent and the retry policy does not permit rerunning ` +
        `non-idempotent work, so it is not retried. Retrying could duplicate a write that partly happened.`,
    };
  }

  const attempt = request.attemptsMade + 1;
  return {
    retry: true,
    taskId: request.taskId,
    attempt,
    reason:
      request.idempotent === true
        ? `"${request.taskId}" is declared idempotent, so attempt ${String(attempt)} of ${String(maxAttempts)} is safe.`
        : `The retry policy explicitly permits rerunning non-idempotent work, so attempt ${String(attempt)} of ${String(maxAttempts)} is scheduled.`,
  };
}

/** §13.4's failure report, which is also §12's failure event. */
export interface WorkerFailureReport {
  kind: "failure";
  taskId: string;
  reason: string;
}

export interface ReconciledTask {
  taskId: string;
  /** What the tree said before reconciliation. */
  recorded: TaskStatus | "unknown";
  /** What it must say afterwards. */
  resolved: TaskStatus | "unknown";
  changed: boolean;
  note: string;
}

export interface WorkerFailureOutcome {
  workerState: "failed";
  workerId: string;
  /** §13.4: preserve the worktree. Literal `true` so it cannot be configured away. */
  preserveWorktree: true;
  /** Execution-state reconciliation for every task the crashed worker had claimed. */
  reconciled: readonly ReconciledTask[];
  /** §13.4's "report the failure", in §12's event vocabulary. */
  report: WorkerFailureReport;
  /** The retry decision for the failed task. Default: no retry. */
  retry: RetryDecision;
  /** Always true: a worker crash is the foreground's call, never resolved silently. */
  requiresForegroundDecision: true;
}

export interface WorkerFailureInput {
  workerId: string;
  /** The task whose run the crash belongs to. */
  taskId: string;
  reason: string;
  /** Every task id the worker had claimed, so state left behind by it can be corrected. */
  assignedTaskIds: readonly string[];
  tree: readonly TaskNode[];
  idempotent?: boolean;
  /** Attempts already made for `taskId`, including the crashed one. Defaults to 1: the crash *is* one. */
  attemptsMade?: number;
  policy?: RetryPolicy;
  cancelled?: boolean;
}

/**
 * Record a worker crash and reconcile the state it left behind (§13.4).
 *
 * Reconciliation is deliberately narrow: any task the crashed worker had claimed that is still recorded
 * as `running` is marked `failed`, because nothing is executing it any more and "running" would keep the
 * concurrency slot occupied forever and hide the failure from the foreground. Tasks it claimed that are
 * already terminal are left alone — the crash does not retroactively change a completed or cancelled
 * task — and ids that are not in the tree are reported as unknown, never invented.
 */
export function recordWorkerFailure(input: WorkerFailureInput): WorkerFailureOutcome {
  const byId = new Map<string, TaskNode>();
  for (const task of input.tree) if (!byId.has(task.id)) byId.set(task.id, task);

  const reconciled: ReconciledTask[] = [];
  const seen = new Set<string>();
  for (const taskId of input.assignedTaskIds) {
    if (seen.has(taskId)) continue;
    seen.add(taskId);
    const task = byId.get(taskId);
    if (task === undefined) {
      reconciled.push({
        taskId,
        recorded: "unknown",
        resolved: "unknown",
        changed: false,
        note: `"${taskId}" was not reported for "${input.workerId}" and is not in the tree, so nothing was assumed about it.`,
      });
      continue;
    }
    if (task.status === "running") {
      reconciled.push({
        taskId,
        recorded: "running",
        resolved: "failed",
        changed: true,
        note: `"${taskId}" was running on the crashed worker, so it is marked failed rather than left as running.`,
      });
      continue;
    }
    reconciled.push({
      taskId,
      recorded: task.status,
      resolved: task.status,
      changed: false,
      note: `"${taskId}" was already ${task.status}; the crash does not change a finished task.`,
    });
  }

  return {
    workerState: "failed",
    workerId: input.workerId,
    preserveWorktree: PRESERVE_WORKTREE,
    reconciled,
    report: { kind: "failure", taskId: input.taskId, reason: input.reason },
    retry: decideRetry({
      taskId: input.taskId,
      idempotent: input.idempotent,
      attemptsMade: input.attemptsMade ?? 1,
      policy: input.policy,
      cancelled: input.cancelled,
    }),
    requiresForegroundDecision: true,
  };
}

// ---------------------------------------------------------------------------------------------
// §12 structured events
// ---------------------------------------------------------------------------------------------

/**
 * The events a subagent reports to the foreground (§12's list, one member each).
 *
 * Every event names the task that sent it, because §12's channel is keyed on tasks, not on agent
 * identities: the foreground knows which task it dispatched, and a message from "some agent" is not
 * actionable.
 */
export interface ProgressEvent {
  kind: "progress";
  taskId: string;
  /** One line a person can read. Deliberately not a percentage: a made-up percentage is a lie. */
  summary: string;
  /** Optional honest progress, only when the subagent knows the size of the work. */
  step?: number;
  totalSteps?: number;
}

/** Announces that a §10 `SubagentResult` exists. It carries no status, on purpose: status is derived. */
export interface CompletionEvent {
  kind: "completion";
  taskId: string;
  summary: string;
}

export interface FailureEvent {
  kind: "failure";
  taskId: string;
  reason: string;
}

export interface BlockerEvent {
  kind: "blocker";
  taskId: string;
  blocker: string;
}

export interface ClarificationRequestEvent {
  kind: "clarification-request";
  taskId: string;
  question: string;
}

export interface InstructionRequestEvent {
  kind: "instruction-request";
  taskId: string;
  /** What the subagent is about to do, so the foreground can redirect before it does. */
  context: string;
}

export type AgentEvent =
  | ProgressEvent
  | CompletionEvent
  | FailureEvent
  | BlockerEvent
  | ClarificationRequestEvent
  | InstructionRequestEvent;

/**
 * True when the foreground has to decide something before the run can continue.
 *
 * This is the routing question the foreground actually asks of the inbox, and it is a property of the
 * kind rather than of the text: a failure, a blocker, a question and a request for instructions all
 * need an answer, while progress and completion are informational decomposition of "still going" and
 * "check the result".
 */
export function requiresForegroundDecision(event: AgentEvent): boolean {
  switch (event.kind) {
    case "progress":
    case "completion":
      return false;
    case "failure":
    case "blocker":
    case "clarification-request":
    case "instruction-request":
      return true;
  }
}

/** One line per event, for a task log. */
export function summariseEvent(event: AgentEvent): string {
  switch (event.kind) {
    case "progress": {
      const step =
        event.step !== undefined && event.totalSteps !== undefined
          ? ` (${String(event.step)}/${String(event.totalSteps)})`
          : "";
      return `${event.taskId} — progress${step}: ${event.summary}`;
    }
    case "completion":
      return `${event.taskId} — finished: ${event.summary} (check the structured result before integrating)`;
    case "failure":
      return `${event.taskId} — failed: ${event.reason}`;
    case "blocker":
      return `${event.taskId} — blocked: ${event.blocker}`;
    case "clarification-request":
      return `${event.taskId} — asks: ${event.question}`;
    case "instruction-request":
      return `${event.taskId} — needs instructions: ${event.context}`;
  }
}

export interface EventReview {
  /** Events that need an answer from the foreground, in the order they arrived. */
  requiresDecision: readonly AgentEvent[];
  /** Everything else: safe to log and continue. */
  informational: readonly AgentEvent[];
}

/** Split an inbox into "answer this" and "note this", which is the only triage the foreground needs. */
export function reviewEvents(events: readonly AgentEvent[]): EventReview {
  const requiresDecision: AgentEvent[] = [];
  const informational: AgentEvent[] = [];
  for (const event of events) {
    if (requiresForegroundDecision(event)) requiresDecision.push(event);
    else informational.push(event);
  }
  return { requiresDecision, informational };
}

// ---------------------------------------------------------------------------------------------
// §12 instruction channel, foreground → running subagent only
// ---------------------------------------------------------------------------------------------

/**
 * Who is speaking. `foreground` is the orchestrator; a subagent is identified by the task it is running.
 */
export type InstructionSender = { role: "foreground" } | { role: "subagent"; taskId: string };

export interface InstructionRequest {
  from: InstructionSender;
  /** The task that should receive the instruction. Instructions go to a task, never to "all". */
  to: string;
  text: string;
}

export type InstructionRefusalCode =
  /** §12's explicit prohibition: subagent → subagent. */
  | "peer-to-peer"
  /** A subagent may report events, but it may not issue instructions at all (§12's channel direction). */
  | "subagent-cannot-instruct"
  /** The recipient is not in the tree. Nothing was delivered. */
  | "unknown-recipient"
  /** The recipient exists but is not running, so nothing is listening. */
  | "recipient-not-running"
  /** Whitespace-only text would be delivered as an instruction and read as silence. */
  | "empty-instruction";

export type InstructionDelivery =
  | { delivered: true; to: string; text: string; note: string }
  | { delivered: false; code: InstructionRefusalCode; reason: string };

/**
 * Deliver an instruction to a running task, or refuse with a reason (§12).
 *
 * Refusals are values, not exceptions: the caller here is a model-driven orchestrator, and a thrown
 * error in that loop becomes a swallowed `catch` or a terminal failure that loses the rest of the turn.
 * A returned refusal is a sentence the foreground can act on.
 *
 * The sender check is structural, not authenticated: a subagent that lies about being the foreground
 * cannot be caught by a pure function. What *is* enforced is that the only constructor this API offers
 * for the safe path is `{ role: "foreground" }`, and that a message carrying a subagent identity is
 * refused rather than quietly honoured, so the peer-to-peer path cannot be reached by accident.
 */
export function sendInstruction(tree: readonly TaskNode[], request: InstructionRequest): InstructionDelivery {
  const byId = new Map<string, TaskNode>();
  for (const task of tree) if (!byId.has(task.id)) byId.set(task.id, task);

  if (request.text.trim().length === 0) {
    return {
      delivered: false,
      code: "empty-instruction",
      reason: `The instruction to "${request.to}" is empty, so nothing was sent; an empty instruction would read to the task as silence.`,
    };
  }

  if (request.from.role === "subagent") {
    const sender = request.from.taskId;
    const recipient = byId.get(request.to);
    if (recipient !== undefined && recipient.id !== sender) {
      return {
        delivered: false,
        code: "peer-to-peer",
        reason:
          `"${sender}" tried to instruct "${request.to}" directly. Peer-to-peer agent messaging is not ` +
          `available: report to the foreground, which is the authoritative channel, and it will relay.`,
      };
    }
    return {
      delivered: false,
      code: "subagent-cannot-instruct",
      reason:
        `"${sender}" tried to send an instruction. Subagents report through events, not instructions; ` +
        `the foreground is the only sender on this channel.`,
    };
  }

  const recipient = byId.get(request.to);
  if (recipient === undefined) {
    return {
      delivered: false,
      code: "unknown-recipient",
      reason: `No task "${request.to}" is in the tree, so the instruction was not delivered anywhere.`,
    };
  }

  if (recipient.status !== "running") {
    return {
      delivered: false,
      code: "recipient-not-running",
      reason: `"${request.to}" is ${recipient.status}, so nothing is listening; the instruction was not delivered.`,
    };
  }

  return {
    delivered: true,
    to: recipient.id,
    text: request.text,
    note: `Delivered to "${recipient.id}", which is running and will see it on its next turn.`,
  };
}
