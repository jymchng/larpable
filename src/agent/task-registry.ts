/**
 * The task registry: the tree of subagent tasks the orchestrator holds (PRD 09 §6, §7, §9, §13).
 *
 * ## Why this exists
 *
 * PRD 09's §6/§7/§9/§10/§11/§12/§13 shipped as five pure decision modules — `orchestration.ts`,
 * `worker-protocol.ts`, `cancellation.ts`, `subagent-result.ts`, `integration.ts` — with **no consumer**.
 * Each plans beautifully and nothing holds the tree those plans are about, so none of the decisions can
 * be acted on. `grep -rn subagent src/` outside those five files returned nothing. This module is the
 * thing they were waiting for: mutable state, and a call path into each planner.
 *
 * ## What it is NOT, stated plainly
 *
 * There is no worker host here. This registry does not construct a `Worker`, does not run a model loop,
 * and does not spawn a process. `worker-protocol.ts` describes the messages a host would exchange and
 * `WorkerPool` the bookkeeping a host would keep; the thread itself is still missing, so a task can be
 * created, queued, cancelled and reported on, but the registry cannot make one *run*. That gap is
 * `section 6 worker hosting`, and pretending otherwise would be the "module plus tests is not a
 * capability" mistake in its purest form.
 *
 * It is also not persisted: a reload loses the tree. That follows from §6.3's own premise — a browser tab
 * is not durable execution — and is why `reconcile` exists rather than a resume.
 *
 * ## The rules this module enforces, and why each is a refusal rather than a coercion
 *
 * - **Ids are unique.** Adding a duplicate id is refused. Overwriting would silently re-point every
 *   dependency and every child at a different task, which is a corrupt tree that still looks valid.
 * - **A child needs a live parent.** Adding under an id that does not exist is refused with the id in
 *   the reason. Creating an orphan turns the tree into a forest and breaks cancellation, which walks
 *   `parentId`.
 * - **States do not go backwards.** A `completed` task receiving `STARTED` is refused. §10 derives status
 *   from evidence, and evidence only accumulates: a worker that says "running" after a result arrived is
 *   a stale message (a queue draining, a reload racing a postMessage), not new information. Accepting it
 *   would un-finish work the parent may already have integrated.
 * - **A terminal state is terminal.** `failed` does not become `running` either, for the same reason, and
 *   `cancelled` is not reopened at all — §13's cancellation is the user's decision, and a late message
 *   must not undo it.
 *
 * Every refusal is a returned value with a sentence a person can read, never a throw: this sits on a
 * message path, and a message path that throws on bad input is a message path that dies.
 */

import {
  planCancellation,
  planFailureIsolation,
  type TaskNode,
  type TaskStatus,
  type CancellationPlan,
  type FailureIsolationPlan,
} from "@/agent/cancellation";
import { classifyResult, type SubagentResult } from "@/agent/subagent-result";
import { explainWorkerEvent, type WorkerEvent } from "@/agent/worker-protocol";

/** What a caller supplies to create a task. */
export interface TaskSpec {
  id: string;
  prompt: string;
  /**
   * A short name for the task, used to build its branch (`agent/<id>-<slug>`, §8.2).
   *
   * Separate from `prompt` because a branch name must stay readable and short: deriving it from the prompt
   * produced `agent/auth-add-authentication-implement-a-login-form-with-tests`, which is unreadable in
   * `git branch` and gains nothing. Falls back to the prompt's first line when absent.
   */
  slug?: string;
  /** Prerequisites (§9). Validated by the caller's gate; carried through so a plan can read it. */
  dependsOn?: readonly string[];
}

/**
 * A task's state in the registry.
 *
 * Wider than `TaskStatus` on purpose. `subagent-result.ts` distinguishes `partial` (real work, but no
 * passing tests or no tests at all) from `needs-intervention` (a question for the parent) from `completed`.
 * Collapsing those into the tree's three terminal values would throw away exactly the distinctions that
 * module was built to make, and the parent's next action differs for each: integrate, ask, or ignore.
 */
export type RegistryStatus = TaskStatus | "partial" | "needs-intervention";

/** A task as the registry holds it: the spec plus where it is in its life. */
export interface RegistryTask extends Omit<TaskNode, "status"> {
  status: RegistryStatus;
  prompt: string;
  /** The short name a branch is built from (§8.2). Absent when the caller gave none. */
  slug?: string;
  /** The validated result, once one arrived. Null until then, and never inferred from silence. */
  result: SubagentResult | null;
  /**
   * The last refusal this task's events produced, if any.
   *
   * Kept rather than dropped so a caller can show *why* a message did not apply. A silently ignored
   * event is indistinguishable from one that never arrived, and those have different causes.
   */
  lastProblem: string | null;
}

/** Why an operation did not happen. Returned, never thrown. */
export interface Refusal {
  kind: "duplicate-id" | "unknown-parent" | "unknown-task" | "empty-id" | "transition";
  reason: string;
}

/** The outcome of an operation that either happened or did not. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; refusal: Refusal };

export interface TaskRegistryOptions {
  /**
   * Called after any change, so a UI or a host can act.
   *
   * The registry does not own a render loop. Like `CaptureBridge.subscribe`, this exists because the
   * alternative — a caller re-reading the tree on a timer — is how a panel freezes at its first render.
   */
  onChange?: (tree: readonly RegistryTask[]) => void;
}

export interface TaskRegistry {
  /** Add a root task. Refused if the id is already used. */
  addRoot(spec: TaskSpec): Outcome<RegistryTask>;
  /** Add a child under `parentId`. Refused if the parent does not exist or the id is used. */
  addChild(parentId: string, spec: TaskSpec): Outcome<RegistryTask>;
  /** Apply a worker event. Malformed events are refused, and so are events that break the rules above. */
  applyEvent(raw: unknown): Outcome<{ event: WorkerEvent; task: RegistryTask }>;
  /** The §13.1 plan for cancelling `requestedId`, and the state change that follows from it. */
  cancel(requestedId: string): Outcome<CancellationPlan>;
  /** The §13.2 plan for isolating a failure, plus the state changes it implies. */
  isolate(failedId: string): Outcome<FailureIsolationPlan>;
  /** A snapshot, children after parents in insertion order. A copy: callers cannot mutate the tree. */
  tree(): readonly RegistryTask[];
  /** One task, or null. */
  get(id: string): RegistryTask | null;
  /** How many tasks are in each state. Derived from the tree, never stored separately. */
  counts(): Readonly<Record<RegistryStatus, number>>;
}

/** The states from which nothing may move. Named, so the rule is stated once rather than sprinkled. */
const TERMINAL: ReadonlySet<RegistryStatus> = new Set<RegistryStatus>([
  "completed",
  "failed",
  "cancelled",
  // Both are terminal *for scheduling*: the run ended, nothing is still working, and no message will
  // arrive. They are not successes — `partial` has failing or absent tests, and `needs-intervention` has
  // an open question — so `summariseTree` reports counts rather than calling the tree "successful".
  "partial",
  "needs-intervention",
]);

/** The status a `STARTED`/`PROGRESS`/`TOOL_CALL` event asserts. */
const RUNNING_EVENTS: ReadonlySet<WorkerEvent["type"]> = new Set(["STARTED", "PROGRESS", "TOOL_CALL"] as const);

/**
 * Project a registry task onto the narrower `TaskNode` the planners take.
 *
 * `cancellation.ts` knows three states plus `queued`/`running`, and it needs only one fact from a terminal
 * one: nothing more will arrive. So `partial` and `needs-intervention` map to `failed` here — which is what
 * a planner must assume about a run that ended without a clean success. The registry itself keeps the
 * distinction; only the planning view flattens it, and it flattens it pessimistically.
 */
function toTaskNode(task: RegistryTask): TaskNode {
  const status: TaskStatus =
    task.status === "partial" || task.status === "needs-intervention" ? "failed" : task.status;
  return {
    id: task.id,
    parentId: task.parentId,
    status,
    ...(task.dependsOn === undefined ? {} : { dependsOn: task.dependsOn }),
  };
}

/** A zeroed tally of every `RegistryStatus`. One place, so a new status cannot be forgotten. */
function emptyCounts(): Record<RegistryStatus, number> {
  return { queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0, partial: 0, "needs-intervention": 0 };
}

export function createTaskRegistry(options: TaskRegistryOptions = {}): TaskRegistry {
  // Insertion-ordered, so a snapshot reads in the order work was added. A Map rather than an array
  // because every lookup is by id and the tree is small enough that the ordering is free.
  const tasks = new Map<string, RegistryTask>();

  const publish = (): void => {
    options.onChange?.(snapshot());
  };

  const snapshot = (): readonly RegistryTask[] =>
    [...tasks.values()].map((task) => ({ ...task, result: task.result === null ? null : { ...task.result } }));

  const refuse = (kind: Refusal["kind"], reason: string): { ok: false; refusal: Refusal } => ({
    ok: false,
    refusal: { kind, reason },
  });

  const insert = (spec: TaskSpec, parentId: string | null): Outcome<RegistryTask> => {
    if (spec.id.length === 0) {
      // An empty id is not a small mistake: it is the value a missing field defaults to, and accepting it
      // would make every such task the same task.
      return refuse("empty-id", "A task needs a non-empty id.");
    }
    if (tasks.has(spec.id)) {
      return refuse(
        "duplicate-id",
        `Task "${spec.id}" already exists. Overwriting it would re-point its children and dependents.`,
      );
    }
    if (parentId !== null && !tasks.has(parentId)) {
      return refuse("unknown-parent", `No task "${parentId}" to add "${spec.id}" under.`);
    }
    const task: RegistryTask = {
      id: spec.id,
      prompt: spec.prompt,
      parentId,
      status: "queued",
      result: null,
      lastProblem: null,
      ...(spec.slug === undefined ? {} : { slug: spec.slug }),
      ...(spec.dependsOn === undefined ? {} : { dependsOn: spec.dependsOn }),
    };
    tasks.set(task.id, task);
    publish();
    return { ok: true, value: { ...task } };
  };

  const setStatus = (id: string, status: RegistryStatus, problem: string | null = null): void => {
    const task = tasks.get(id);
    if (task === undefined) return;
    tasks.set(id, { ...task, status, lastProblem: problem });
  };

  return {
    addRoot: (spec) => insert(spec, null),
    addChild: (parentId, spec) => insert(spec, parentId),

    applyEvent(raw: unknown): Outcome<{ event: WorkerEvent; task: RegistryTask }> {
      // Validation is delegated, not re-implemented: `explainWorkerEvent` is the one place that decides
      // what a well-formed message is, and a second opinion here would drift from it.
      const { event, rejection } = explainWorkerEvent(raw);
      if (event === null) {
        return refuse(
          "transition",
          // `ProtocolRejection` is a bare string union, not an object: the value *is* the reason.
          rejection === null ? "The worker event could not be read." : `The worker event was rejected: ${rejection}.`,
        );
      }
      const task = tasks.get(event.taskId);
      if (task === undefined) {
        return refuse("unknown-task", `No task "${event.taskId}" to apply a ${event.type} event to.`);
      }

      const running = RUNNING_EVENTS.has(event.type);
      if (running && TERMINAL.has(task.status)) {
        // The rule that matters most: evidence only accumulates. A stale "running" after a result arrived
        // would un-finish work the parent may already have integrated.
        const problem = `A ${event.type} event arrived for "${task.id}", which is already ${task.status}. Ignored.`;
        tasks.set(task.id, { ...task, lastProblem: problem });
        publish();
        return refuse("transition", problem);
      }

      if (event.type === "STARTED") {
        setStatus(task.id, "running");
      } else if (event.type === "PROGRESS" || event.type === "TOOL_CALL") {
        // Progress implies the task is running: a worker that reports progress without a STARTED (a reused
        // worker, a lost message) is still working, and refusing the progress for want of the preamble
        // would throw away real information about a live task.
        setStatus(task.id, "running");
      } else if (event.type === "COMPLETED") {
        // §10: the status comes from `classifyResult`, never from the worker's own prose. A worker that
        // says "done" having produced nothing is classified `failed`, and that is the whole point.
        const result = classifyResult({
          ...event.result,
          taskId: event.taskId,
          ...(task.status === "cancelled" ? { cancelled: true } : {}),
        });
        tasks.set(task.id, { ...task, status: result.status, result, lastProblem: null });
      } else {
        // FAILED. `cancelled` wins over `failed`: if the parent cancelled the run, the failure is the
        // cancellation's consequence, and reporting it as a task failure would blame the worker.
        const status: RegistryStatus = task.status === "cancelled" ? "cancelled" : "failed";
        tasks.set(task.id, {
          ...task,
          status,
          lastProblem: status === "cancelled" ? "The run had been cancelled; the failure is its consequence." : event.error.message,
        });
      }
      publish();
      const updated = tasks.get(task.id);
      if (updated === undefined) {
        // Unreachable: every branch above writes the task it read. Kept as a refusal rather than a `!`
        // because a non-null assertion here would be a claim this function has not checked.
        return refuse("unknown-task", `Task "${task.id}" disappeared while its event was applied.`);
      }
      return { ok: true, value: { event, task: { ...updated } } };
    },

    cancel(requestedId: string): Outcome<CancellationPlan> {
      const plan = planCancellation(snapshot().map(toTaskNode), requestedId);
      if (!plan.known) {
        return refuse("unknown-task", `No task "${requestedId}" to cancel.`);
      }
      // The plan names work the caller must do; the state change is ours.
      //
      // No terminal-state check here, and that is deliberate: `planCancellation` builds `cancelled` from
      // queued and running tasks only, sending everything else to `noop` (see its line 289). A guard
      // re-testing `TERMINAL` would be unreachable code that reads like a safety net — the exact defect
      // this repo has removed before. The plan is the single place that decides, and it is the planner's
      // own tests that pin it.
      for (const id of plan.cancelled) {
        const task = tasks.get(id);
        if (task === undefined) continue;
        tasks.set(id, { ...task, status: "cancelled", lastProblem: null });
      }
      publish();
      return { ok: true, value: plan };
    },

    isolate(failedId: string): Outcome<FailureIsolationPlan> {
      const plan = planFailureIsolation(snapshot().map(toTaskNode), failedId);
      if (!tasks.has(failedId)) {
        return refuse("unknown-task", `No task "${failedId}" to isolate.`);
      }
      // Isolating does not kill anything: §13.3's guarantee is about what must *not* happen to the other
      // tasks. The failed task is the only one whose state changes, and only if it was not already final.
      const failed = tasks.get(failedId);
      if (failed !== undefined && !TERMINAL.has(failed.status)) {
        tasks.set(failedId, { ...failed, status: "failed" });
      }
      publish();
      return { ok: true, value: plan };
    },

    tree: snapshot,

    get: (id) => {
      const task = tasks.get(id);
      return task === undefined ? null : { ...task, result: task.result === null ? null : { ...task.result } };
    },

    counts: () => {
      // Derived, not stored. A stored counter and a tree can disagree, and then the counter is a lie that
      // survives every edit.
      const counts: Record<RegistryStatus, number> = emptyCounts();
      for (const task of tasks.values()) counts[task.status] += 1;
      return counts;
    },
  };
}

/**
 * What the whole tree amounts to, for a caller deciding whether to wait, intervene or finish.
 *
 * Deliberately not a single status string: "3 done, 1 failed, 2 queued" is actionable and "failed" is not.
 */
export interface TreeSummary {
  total: number;
  counts: Readonly<Record<RegistryStatus, number>>;
  /** True when every task is terminal. Note that `failed` and `cancelled` are terminal, so this is not
   * "everything succeeded" — that would need a second function and a second question. */
  settled: boolean;
  /** The first task with a recorded problem, and what it was. Null when there is none. */
  problem: { id: string; problem: string } | null;
}

export function summariseTree(tree: readonly RegistryTask[]): TreeSummary {
  const counts: Record<RegistryStatus, number> = emptyCounts();
  let problem: { id: string; problem: string } | null = null;
  for (const task of tree) {
    counts[task.status] += 1;
    if (problem === null && task.lastProblem !== null) problem = { id: task.id, problem: task.lastProblem };
  }
  return {
    total: tree.length,
    counts,
    settled: tree.length > 0 && tree.every((task) => TERMINAL.has(task.status)),
    problem,
  };
}
