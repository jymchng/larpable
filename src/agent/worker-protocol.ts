/**
 * Web Worker protocol and pool state for concurrent subagent execution (PRD 09 §6).
 *
 * ## What is here and what is not
 *
 * This is the **protocol** (the typed messages §6.2 specifies, and their validation) and the **pool's
 * bookkeeping** (assignment, reuse, termination, crash handling, reconciliation). Constructing an actual
 * `Worker` and running an agent loop inside it is the caller's job: keeping it out of here is what makes
 * every rule below testable in a plain unit test, and none of these rules is about the DOM.
 *
 * ## The rule that shapes the whole design
 *
 * §6.3 ends with two sentences that are the interesting ones:
 *
 * > Do not assume a Web Worker provides durable execution.
 * > The orchestrator must reconcile worker state with the authoritative execution state.
 *
 * A worker is a thread in a tab. The tab can be refreshed, killed by the OS, or frozen, and none of those
 * events sends a message first. So after any doubt — a refresh, a worker that stopped responding, a page
 * that was hidden past the point of reliability — the *only* honest thing the pool can say about a task
 * is **unknown**, and `reconcile` says exactly that rather than optimistically keeping tasks "running".
 * Reporting a task as still running because nothing said otherwise is the failure this module exists to
 * prevent: the orchestrator would then never reap it, never re-queue it, and the user would wait forever
 * for work that stopped existing when they pressed reload.
 *
 * ## Why validation rejects rather than coerces
 *
 * §6.2: "All messages must be typed and validated." A worker message crosses a boundary the main thread
 * cannot inspect, so a malformed one is either a bug or an injection. Coercing it (defaulting a missing
 * `taskId` to `""`) would attribute work to the wrong task; `parseWorkerEvent` returns null instead and the
 * caller drops the message. It also enforces §6.2's size rule: a payload carrying file contents is refused
 * rather than accepted and then made slow, because "avoid passing large file contents" is a rule about
 * what the protocol *is*, not a performance hint.
 */

import type { SubagentResult } from "./subagent-result";

/** §6.2: the messages the main thread sends into a worker. */
export type WorkerCommand =
  | { type: "START"; task: { id: string; prompt: string; dependsOn?: readonly string[] } }
  | { type: "CANCEL"; taskId: string }
  | { type: "INSTRUCTION"; taskId: string; instruction: string };

/** §6.2: the events a worker sends back. */
export type WorkerEvent =
  | { type: "STARTED"; taskId: string }
  | { type: "PROGRESS"; taskId: string; message: string }
  | { type: "TOOL_CALL"; taskId: string; event: { name: string; summary: string } }
  | { type: "COMPLETED"; taskId: string; result: SubagentResult }
  | { type: "FAILED"; taskId: string; error: { message: string } };

/**
 * The largest `PROGRESS`/`TOOL_CALL` string this protocol will carry.
 *
 * §6.2 says to "use references to workspace resources and bounded event payloads". A reference is short; a
 * summary is short. Anything longer is a file's worth of content being pushed through `postMessage` on
 * every token, and the rule exists because that is what makes a pool of workers unusable.
 */
export const MAX_EVENT_TEXT = 2_000;

/** Rejection reasons, as data, so the caller can log them without parsing a string. */
export type ProtocolRejection =
  | "not-an-object"
  | "unknown-type"
  | "missing-task-id"
  | "payload-too-large"
  | "malformed-result";

/**
 * Validate one message from a worker.
 *
 * Returns the typed event, or null. Null rather than a throw because a malformed message is not an
 * exceptional condition at a boundary — it is expected input to be filtered, and a throw would let one bad
 * message tear down the handler for every other worker.
 *
 * `explainWorkerEvent` gives the reason when the caller wants to log it.
 */
export function parseWorkerEvent(raw: unknown): WorkerEvent | null {
  return explainWorkerEvent(raw).event;
}

/** `parseWorkerEvent`, but also saying *why* a message was dropped. */
export function explainWorkerEvent(raw: unknown): { event: WorkerEvent | null; rejection: ProtocolRejection | null } {
  if (raw === null || typeof raw !== "object") return { event: null, rejection: "not-an-object" };
  const message = raw as Record<string, unknown>;
  const type = message["type"];

  const taskId = message["taskId"];
  if (typeof taskId !== "string" || taskId.length === 0) {
    // A message with no task cannot be attributed, so accepting it would mean attaching an event to
    // whichever task happened to be first in the map. Dropped instead.
    return { event: null, rejection: "missing-task-id" };
  }

  switch (type) {
    case "STARTED":
      return { event: { type: "STARTED", taskId }, rejection: null };

    case "PROGRESS": {
      const text = message["message"];
      if (typeof text !== "string") return { event: null, rejection: "not-an-object" };
      if (text.length > MAX_EVENT_TEXT) return { event: null, rejection: "payload-too-large" };
      return { event: { type: "PROGRESS", taskId, message: text }, rejection: null };
    }

    case "TOOL_CALL": {
      const inner = message["event"];
      if (inner === null || typeof inner !== "object") return { event: null, rejection: "not-an-object" };
      const { name, summary } = inner as Record<string, unknown>;
      if (typeof name !== "string" || typeof summary !== "string") return { event: null, rejection: "not-an-object" };
      if (summary.length > MAX_EVENT_TEXT) return { event: null, rejection: "payload-too-large" };
      return { event: { type: "TOOL_CALL", taskId, event: { name, summary } }, rejection: null };
    }

    case "COMPLETED": {
      const result = message["result"];
      // The pool does not re-derive the status here — `classifyResult` (§10) owns that — but it does check
      // the result is shaped like one, because a `COMPLETED` with no result would otherwise be recorded as
      // a finished task with nothing to integrate.
      if (result === null || typeof result !== "object") return { event: null, rejection: "malformed-result" };
      const shaped = result as Record<string, unknown>;
      if (typeof shaped["taskId"] !== "string") return { event: null, rejection: "malformed-result" };
      return { event: { type: "COMPLETED", taskId, result: result as SubagentResult }, rejection: null };
    }

    case "FAILED": {
      const error = message["error"];
      if (error === null || typeof error !== "object") return { event: null, rejection: "not-an-object" };
      const { message: text } = error as Record<string, unknown>;
      if (typeof text !== "string") return { event: null, rejection: "not-an-object" };
      return { event: { type: "FAILED", taskId, error: { message: text.slice(0, MAX_EVENT_TEXT) } }, rejection: null };
    }

    default:
      return { event: null, rejection: "unknown-type" };
  }
}

/** What the pool knows about one task. `unknown` is a first-class state, not an absence. */
export type TaskState = "queued" | "running" | "completed" | "failed" | "cancelled" | "unknown";

/** One slot in the pool: the worker, and the task it is on. */
export interface WorkerSlot {
  /** The caller's handle for its `Worker` instance. Opaque here on purpose. */
  readonly workerId: string;
  taskId: string | null;
}

/** Why `assign` refused. */
export type AssignRefusal =
  | "task-already-active"
  | "task-already-settled"
  | "no-idle-worker";

/**
 * Pool bookkeeping over opaque worker ids.
 *
 * Not a concurrency gate: `OrchestrationGate` (§7) decides *whether* a task may run, and this decides
 * *where*. Keeping them separate is deliberate — the gate's limits are workspace-wide policy, while
 * worker count is a per-tab resource question, and conflating them would make lowering the concurrency
 * limit appear to change how many workers exist.
 */
export class WorkerPool {
  readonly #slots = new Map<string, WorkerSlot>();
  /** Task id → state, for every task this pool has been told about. */
  readonly #tasks = new Map<string, TaskState>();

  /** Register a worker the caller has created and not yet assigned. */
  add(workerId: string): void {
    if (this.#slots.has(workerId)) return;
    this.#slots.set(workerId, { workerId, taskId: null });
  }

  /** The worker ids currently holding no task. §6.3: "reuse idle workers where appropriate". */
  idleWorkers(): readonly string[] {
    return [...this.#slots.values()].filter((slot) => slot.taskId === null).map((slot) => slot.workerId);
  }

  /** Which worker is on `taskId`, or null. */
  workerFor(taskId: string): string | null {
    for (const slot of this.#slots.values()) if (slot.taskId === taskId) return slot.workerId;
    return null;
  }

  stateOf(taskId: string): TaskState | null {
    return this.#tasks.get(taskId) ?? null;
  }

  /**
   * Put `taskId` on an idle worker.
   *
   * §6.3's "prevent duplicate task execution" is enforced here rather than by trusting the caller: a task
   * that is already running, or already settled, is refused. The dangerous case is the running one — deux
   * workers on one task do the work twice and then race to write it, and the damage is silent.
   */
  assign(taskId: string, workerId?: string): { ok: true; workerId: string } | { ok: false; refusal: AssignRefusal } {
    const existing = this.#tasks.get(taskId);
    if (existing === "running" || existing === "queued") return { ok: false, refusal: "task-already-active" };
    if (existing === "completed" || existing === "failed" || existing === "cancelled") {
      // Re-assigning a settled task would restart work the parent may already have integrated.
      return { ok: false, refusal: "task-already-settled" };
    }

    const chosen = workerId ?? this.idleWorkers()[0];
    if (chosen === undefined) return { ok: false, refusal: "no-idle-worker" };
    const slot = this.#slots.get(chosen);
    if (slot === undefined || slot.taskId !== null) return { ok: false, refusal: "no-idle-worker" };

    this.#slots.set(chosen, { workerId: chosen, taskId });
    this.#tasks.set(taskId, "running");
    return { ok: true, workerId: chosen };
  }

  /** Record that a task reached a finished state and free its worker. */
  settle(taskId: string, state: Extract<TaskState, "completed" | "failed" | "cancelled">): void {
    const workerId = this.workerFor(taskId);
    if (workerId !== null) this.#slots.set(workerId, { workerId, taskId: null });
    this.#tasks.set(taskId, state);
  }

  /**
   * A worker died: its task is `unknown`, and its slot is free.
   *
   * `unknown`, not `failed`. §13.4 says a crashed worker's failure is reported and reconciled, and §6.3
   * forbids assuming durability. A crashed worker tells us nothing about whether the *work* completed
   * before the crash — it may have written its result and then died before posting `COMPLETED`. Calling it
   * `failed` would invite a re-run that duplicates a side effect; calling it `running` would hang forever.
   * `unknown` is the only state that does not assert something unmeasured, and it forces the orchestrator to
   * check the workspace, which §6.3 asks for.
   */
  crash(workerId: string): string | null {
    const slot = this.#slots.get(workerId);
    if (slot === undefined) return null;
    const taskId = slot.taskId;
    this.#slots.delete(workerId);
    if (taskId !== null) this.#tasks.set(taskId, "unknown");
    return taskId;
  }

  /**
   * Reconcile the pool against the authoritative execution state (§6.3).
   *
   * `authoritative` is the set of task ids the orchestrator can *prove* are still executing (because it
   * holds a live handle for them). Every task this pool believed was running but that is not in that set
   * becomes `unknown` — including after a browser refresh, when the set is empty and every previously
   * running task has, in fact, ceased to exist.
   *
   * Returns the ids that were demoted so the caller can report them: silently changing a state is how a
   * user ends up staring at a spinner with no explanation.
   */
  reconcile(authoritative: ReadonlySet<string>): readonly string[] {
    const demoted: string[] = [];
    for (const [taskId, state] of this.#tasks) {
      if (state !== "running" && state !== "queued") continue;
      if (authoritative.has(taskId)) continue;
      this.#tasks.set(taskId, "unknown");
      demoted.push(taskId);
    }
    // Any slot still claiming a demoted task is freed, so the worker can be reused rather than being
    // pinned to work that no longer exists.
    for (const slot of [...this.#slots.values()]) {
      if (slot.taskId !== null && demoted.includes(slot.taskId)) {
        this.#slots.set(slot.workerId, { workerId: slot.workerId, taskId: null });
      }
    }
    return demoted;
  }

  /** Every task the pool knows, with its state. */
  snapshot(): readonly { taskId: string; state: TaskState }[] {
    return [...this.#tasks].map(([taskId, state]) => ({ taskId, state }));
  }
}

/**
 * Build a `START` command.
 *
 * Separate from `WorkerCommand` so the caller never hand-writes the literal: §6.2 wants typed messages, and
 * a typo'd `type` would be dropped by `parseWorkerEvent` on the way back with no clue why.
 */
export function startCommand(task: { id: string; prompt: string; dependsOn?: readonly string[] }): WorkerCommand {
  return { type: "START", task };
}

/** Build an `INSTRUCTION` command — §12's "send instructions to a running subagent". */
export function instructionCommand(taskId: string, instruction: string): WorkerCommand {
  return { type: "INSTRUCTION", taskId, instruction: instruction.slice(0, MAX_EVENT_TEXT) };
}

/** Build a `CANCEL` command. */
export function cancelCommand(taskId: string): WorkerCommand {
  return { type: "CANCEL", taskId };
}
