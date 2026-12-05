/**
 * The concurrency gate and task dependencies for subagent orchestration (PRD 09 §7 and §9).
 *
 * ## Why this module is pure
 *
 * §7 and §9 are the two requirements in PRD 09 that are *decisions*, not plumbing: how many tasks may
 * run at once, which are queued, and which are blocked behind an unfinished or failed prerequisite.
 * Everything else in the PRD (workers, worktrees, git, messaging) needs a real browser, a real guest
 * or a real repository, so building those atop an untested scheduler would be building on sand.
 *
 * ## The two rules that are easy to get wrong, and are the reason for most of this file
 *
 * 1. **The limit is per workspace, not per parent.** §7 is explicit: "The concurrency limit applies to
 *    the entire workspace orchestration tree, not separately to each parent." A naive implementation
 *    hands each parent its own semaphore, so three parents with a limit of three run nine tasks. That
 *    is why this is one gate object, not a factory.
 * 2. **A dependency cycle is a hang, not an error.** If A waits on B and B waits on A, a scheduler that
 *    only checks "are all prerequisites done?" waits forever and reports nothing. §9 requires the cycle
 *    be *detected*, so validation is a separate, synchronous pass before anything is queued.
 *
 * ## What is deliberately not here
 *
 * No timers, no promises, no I/O. The scheduler reports what *should* run; the caller starts tasks and
 * calls back. That keeps the ordering decisions testable without a clock or a worker, which is the only
 * way the "three parents" rule above can be proven.
 */

/** §7's default when the user has not chosen: three, the number the PRD's own example uses. */
export const DEFAULT_MAX_CONCURRENT = 3;

/**
 * §7's "upper bound enforced by application configuration".
 *
 * The bound is a product decision, not a technical one: each subagent is a model conversation with its
 * own context and a worktree, so an unbounded number is a way to exhaust memory and the provider's rate
 * limit at the same time. Twelve is enough for a wide fan-out and small enough that a runaway spawn
 * cannot take the tab down.
 */
export const MAX_CONCURRENT_LIMIT = 12;

/** A task as the scheduler needs it: who it is, and what must finish before it starts. */
export interface OrchestrationTask {
  id: string;
  /** Task ids that must complete successfully first (§9). */
  dependsOn?: readonly string[];
}

/** Why a task is not running. Each maps to one sentence a person can read. */
export type TaskBlock =
  | { kind: "ready" }
  | { kind: "running" }
  | { kind: "done" }
  | { kind: "failed" }
  /** Its prerequisites have not all finished. `waitingOn` is the remaining set, never empty. */
  | { kind: "waiting"; waitingOn: readonly string[] }
  /** A prerequisite failed, so this can never start on its own (§9: "detect failed prerequisites"). */
  | { kind: "blocked"; by: readonly string[] }
  /** The task names a prerequisite that does not exist. */
  | { kind: "unknown-dependency"; missing: readonly string[] };

export interface TaskState extends OrchestrationTask {
  block: TaskBlock;
}

/** The validation failures §9 names, returned together so a user sees them all at once. */
export interface DependencyProblems {
  /** References to task ids that are not in the graph. */
  missing: ReadonlyArray<{ task: string; missing: string }>;
  /** Every cycle found, as the ids that form it, so the message can name the loop. */
  cycles: readonly (readonly string[])[];
}

/**
 * Validate a task graph before anything is queued (§9: "validate dependency references", "prevent
 * dependency cycles").
 *
 * Unknown references and cycles are reported *together* rather than short-circuiting on the first,
 * because a user fixing a graph wants the whole list. A self-dependency (`a` depends on `a`) is a cycle
 * of length one and is reported as such — it is the easiest cycle to write and the easiest to overlook.
 */
export function validateDependencies(tasks: readonly OrchestrationTask[]): DependencyProblems {
  const ids = new Set(tasks.map((task) => task.id));
  const missing: Array<{ task: string; missing: string }> = [];
  const edges = new Map<string, readonly string[]>();

  for (const task of tasks) {
    const dependencies = task.dependsOn ?? [];
    edges.set(task.id, dependencies);
    for (const dependency of dependencies) {
      if (!ids.has(dependency)) missing.push({ task: task.id, missing: dependency });
    }
  }

  // Depth-first search with three colours: unvisited, on the current path, and finished. A dependency
  // met while it is still on the path is the back edge that closes a cycle; recording the slice of the
  // path between the two makes the message name the actual loop ("a → b → a") instead of "a cycle".
  const state = new Map<string, "visiting" | "done">();
  const cycles: string[][] = [];
  const seenCycles = new Set<string>();
  const path: string[] = [];

  const visit = (id: string): void => {
    const current = state.get(id);
    // A finished node cannot close a new cycle, and re-walking it would be exponential on a wide graph.
    if (current === "done") return;
    if (current === "visiting") {
      const at = path.lastIndexOf(id);
      // `path` holds the chain from the root to here, and `path[at]` is this same id: the back edge
      // closes the loop at it. So the cycle is that slice, written once, and the loop is *shown*
      // closed by the caller when it joins the ids — appending `id` here would list it twice and make
      // `["a","a","b"]`, which reads as if "a" appeared twice in the graph.
      const cycle = [...path.slice(at)];
      // The same loop can be reached from several entry points; keep one, keyed by its sorted members
      // so "a → b → a" and "b → a → b" are recognised as the same cycle.
      const key = [...new Set(cycle)].sort().join(",");
      if (!seenCycles.has(key)) {
        seenCycles.add(key);
        cycles.push(cycle);
      }
      return;
    }
    state.set(id, "visiting");
    path.push(id);
    for (const dependency of edges.get(id) ?? []) {
      // A missing dependency is already reported above; walking it here would invent a node.
      if (ids.has(dependency)) visit(dependency);
    }
    path.pop();
    state.set(id, "done");
  };

  for (const task of tasks) visit(task.id);
  return { missing, cycles };
}

/** One sentence for a validation failure, or null when the graph is sound. */
export function describeDependencyProblems(problems: DependencyProblems): string | null {
  const parts: string[] = [];
  if (problems.missing.length > 0) {
    const listed = problems.missing.map(({ task, missing }) => `"${task}" needs "${missing}"`).join(", ");
    parts.push(`a task refers to one that does not exist (${listed})`);
  }
  if (problems.cycles.length > 0) {
    // Closed for display: the stored cycle is the set of nodes, and showing where it rejoins is what
    // makes "a → b → a" read as a loop rather than as a path.
    const listed = problems.cycles.map((cycle) => [...cycle, cycle[0]].join(" → ")).join(", ");
    parts.push(`the dependencies form a loop (${listed}), so nothing in it could ever start`);
  }
  return parts.length === 0 ? null : `These tasks cannot be scheduled: ${parts.join("; ")}.`;
}

/** Clamp a configured limit into §7's range, falling back to the default for a non-number. */
export function normaliseMaxConcurrent(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_MAX_CONCURRENT;
  const whole = Math.floor(value);
  if (whole < 1) return 1;
  if (whole > MAX_CONCURRENT_LIMIT) return MAX_CONCURRENT_LIMIT;
  return whole;
}

/**
 * The workspace-wide scheduler (§7 and §9).
 *
 * State is one record per task plus one running set — **one**, for the whole tree, which is the §7 rule
 * a per-parent implementation gets wrong. Every method returns the state it produced so a caller can
 * render without a second query, and none of them start anything: `ready()` is a query, and the caller
 * decides when to act on it.
 */
export class OrchestrationGate {
  readonly #tasks = new Map<string, OrchestrationTask>();
  readonly #status = new Map<string, "pending" | "running" | "done" | "failed">();
  #max: number;

  constructor(maxConcurrent: unknown = DEFAULT_MAX_CONCURRENT) {
    this.#max = normaliseMaxConcurrent(maxConcurrent);
  }

  get maxConcurrent(): number {
    return this.#max;
  }

  /** Change the ceiling at runtime (§7 wants it configurable). Lowering it never preempts a running task. */
  setMaxConcurrent(value: unknown): void {
    this.#max = normaliseMaxConcurrent(value);
  }

  /**
   * Add tasks. Returns the validation problems and adds **nothing** when the graph is unsound.
   *
   * All-or-nothing on purpose: half a graph is worse than none, because the tasks that did land would
   * run with prerequisites that silently do not exist.
   */
  add(tasks: readonly OrchestrationTask[]): { added: boolean; problems: DependencyProblems } {
    const problems = validateDependencies(tasks);
    if (problems.missing.length > 0 || problems.cycles.length > 0) return { added: false, problems };
    for (const task of tasks) {
      this.#tasks.set(task.id, task);
      this.#status.set(task.id, "pending");
    }
    return { added: true, problems };
  }

  /** How many tasks are running — the number §7 caps. */
  get running(): number {
    let count = 0;
    for (const status of this.#status.values()) if (status === "running") count += 1;
    return count;
  }

  /** Tasks added but neither running nor finished, including those waiting on a prerequisite. */
  get queued(): number {
    let count = 0;
    for (const status of this.#status.values()) if (status === "pending") count += 1;
    return count;
  }

  /** Every task's block, in insertion order, so the UI can list active and queued counts (§7). */
  state(): TaskState[] {
    return [...this.#tasks.values()].map((task) => {
      const status = this.#status.get(task.id) ?? "pending";
      return { ...task, block: this.#blockFor(task, status) };
    });
  }

  #blockFor(task: OrchestrationTask, status: "pending" | "running" | "done" | "failed"): TaskBlock {
    if (status === "running") return { kind: "running" };
    if (status === "done") return { kind: "done" };
    if (status === "failed") return { kind: "failed" };
    const dependencies = task.dependsOn ?? [];
    const missing = dependencies.filter((id) => !this.#tasks.has(id));
    if (missing.length > 0) return { kind: "unknown-dependency", missing };
    const failed = dependencies.filter((id) => this.#status.get(id) === "failed");
    // A failed prerequisite is reported before "waiting": the task will never start by itself, and
    // saying "waiting" would suggest it eventually would.
    if (failed.length > 0) return { kind: "blocked", by: failed };
    const waitingOn = dependencies.filter((id) => this.#status.get(id) !== "done");
    if (waitingOn.length > 0) return { kind: "waiting", waitingOn };
    return { kind: "ready" };
  }

  /**
   * The tasks that may start right now, in insertion order, capped by the remaining capacity.
   *
   * Empty when the limit is reached — §7's "prevent exceeding the configured limit" — and a task whose
   * prerequisites are unfinished or failed is never returned, which is §9's "avoid starting blocked
   * tasks".
   */
  ready(): string[] {
    const capacity = this.#max - this.running;
    if (capacity <= 0) return [];
    const eligible: string[] = [];
    for (const task of this.#tasks.values()) {
      if (this.#status.get(task.id) !== "pending") continue;
      if (this.#blockFor(task, "pending").kind !== "ready") continue;
      eligible.push(task.id);
      if (eligible.length === capacity) break;
    }
    return eligible;
  }

  /** Claim a task. False when it is not startable (already running, blocked, or over the limit). */
  start(id: string): boolean {
    if (this.#status.get(id) !== "pending") return false;
    if (this.running >= this.#max) return false;
    const task = this.#tasks.get(id);
    if (task === undefined) return false;
    if (this.#blockFor(task, "pending").kind !== "ready") return false;
    this.#status.set(id, "running");
    return true;
  }

  /**
   * Claim as many ready tasks as capacity allows, and return the ids claimed.
   *
   * This is the call a caller makes after any task finishes: it fills the freed slots in insertion
   * order, which is §7's "start queued tasks when capacity becomes available".
   */
  fill(): string[] {
    const started: string[] = [];
    for (const id of this.ready()) {
      if (this.start(id)) started.push(id);
    }
    return started;
  }

  /**
   * Abandon a task that has not started and never will (§9's blocked prerequisites, PRD 09 §13.4).
   *
   * `finish` refuses anything that is not running, which is right — a task that never ran did not succeed or
   * fail — but it leaves a task whose prerequisite failed permanently `pending`. That is not a harmless
   * bookkeeping wart: `settled` counts `pending` as unsettled, so the tree never settles, and `spawn_subagent`
   * waits its full 120 s to report "still running" about a task that is not running and will not.
   *
   * Abandoning is not failing it. The status becomes `failed` because that is the only terminal state this
   * gate has and because the task genuinely will not be done, but the caller must say *why* to the user — the
   * prerequisite's failure is the cause, not anything this task did. `blockedByFailure` names that task.
   *
   * Refuses a running task on purpose: a running task has a controller and must be cancelled by the host, so
   * that its process is stopped and its worktree recorded. Marking it failed here would skip both.
   */
  abandon(id: string): boolean {
    if (this.#status.get(id) !== "pending") return false;
    this.#status.set(id, "failed");
    return true;
  }

  /**
   * Finish a task. `ok: false` fails it, which (§9) blocks its dependants rather than letting them run
   * on a prerequisite that did not succeed.
   */
  finish(id: string, ok = true): boolean {
    if (this.#status.get(id) !== "running") return false;
    this.#status.set(id, ok ? "done" : "failed");
    return true;
  }

  /** True when nothing is running and nothing could start: the tree is settled (§7's counts, settled). */
  get settled(): boolean {
    for (const status of this.#status.values()) if (status === "pending" || status === "running") return false;
    return true;
  }
}
