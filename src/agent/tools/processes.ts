/**
 * The record of commands the agent started, including the ones it did not wait for.
 *
 * PRD §9.3 lists `get_process_output` and `terminate_process` next to `execute_command`,
 * and they only mean anything if a command can outlive the tool call that started it. So
 * `execute_command` can run in the background, and this registry is what makes the result
 * of that choice inspectable — and killable:
 *
 * - output is captured as it streams (`onOutput`), so a still-running build can be read
 *   part-way through instead of only at the end;
 * - an abort really reaches the guest, because the same `AbortSignal` is handed to
 *   `ExecutionEnvironment.execute`, which kills the program;
 * - the captured tail is bounded per stream, because a runaway `yes` must not fill the
 *   tab's memory before someone notices.
 */

import type { ExecutionResult, ExecutionOptions, OutputChunk } from "@/env/execution";

/** How much of each stream is kept per process. The tail is what matters. */
const CAPTURE_LIMIT = 64 * 1024;

/**
 * `disconnected` exists because "running" would be a lie (PRD 08 §10).
 *
 * When the guest runtime goes away, every process this app started goes with it — the registry has
 * no handle to a shell in a runtime that no longer exists, and the adapter exposes no way to ask
 * one. §10 is explicit that process persistence must not be promised across a runtime restart. So
 * a running row becomes `disconnected`: not "exited" (we were never told how it ended, and it may
 * have completed successfully), not "failed" (nothing here failed), and not "running" (nobody is
 * running it any more).
 */
export type ProcessState = "running" | "exited" | "cancelled" | "failed" | "disconnected";

/** PRD 08 §6.2: who started the command. */
export type ProcessSource = "terminal" | "agent" | "application";

export interface ProcessInfo {
  id: string;
  command: string;
  /**
   * The directory the command ran in, when the caller named one.
   *
   * `start` has always *accepted* a `cwd` and passed it to the runner; it just did not keep it,
   * so nothing could offer "open the working directory in Explorer" (PRD 08 §8). `null` means the
   * runner's own default, which this record does not know.
   */
  cwd: string | null;
  /**
   * Who started it (PRD 08 §6.2's `source`).
   *
   * `"agent"` today, and honestly so: this registry is the agent's, and nothing else has a hook
   * into it yet. The field exists as the seam for terminal-started commands, and a value is
   * recorded per process rather than assumed at render time so that a second writer can appear
   * without every reader changing.
   */
  source: ProcessSource;
  /**
   * The guest's process id, when the backend reports one (PRD 08 §6.2).
   *
   * §6.2 says to include a pid "only when the backend can reliably provide them", and for a
   * terminal session it can: the pty surface of the kernel carries `pid` and the adapter returns the
   * pty object directly. This field was absent, and the note below claimed the adapter had no pid —
   * both were wrong. `null` stays meaningful for a process the backend cannot identify.
   */
  pid: number | null;
  state: ProcessState;
  /** Exit status once finished, `null` while running or after a signal. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  startedAt: number;
  durationMs: number | null;
  /** True when a capture limit dropped earlier output. */
  truncated: boolean;
  /** Set when the call threw: cancellation, timeout, spawn failure. */
  error: string | null;
}

/** What `start` needs from the environment: one call, with output and an abort signal. */
export type CommandRunner = (
  command: string,
  options: ExecutionOptions,
) => Promise<ExecutionResult>;

export class ProcessRegistry {
  readonly #entries = new Map<string, ProcessInfo>();
  readonly #controllers = new Map<string, AbortController>();
  /** How to end a *tracked* session, whose lifecycle this registry does not own. */
  readonly #stops = new Map<string, () => void>();
  readonly #pending = new Set<Promise<unknown>>();
  /** Per-process completion, so a reader can wait for one instead of polling. */
  readonly #done = new Map<string, Promise<ProcessInfo>>();
  readonly #now: () => number;
  #sequence = 0;
  /** Insertion order, so "the last process" means what a reader expects. */
  readonly #order: string[] = [];

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /**
   * Run `command` and keep its record. Resolves when it finishes; the record stays in the
   * registry so a later `get_process_output` can read it.
   */
  start(
    command: string,
    run: CommandRunner,
    options: {
      signal?: AbortSignal;
      cwd?: string;
      /** Who started it. Defaults to `"agent"`: this registry is the agent's. */
      source?: ProcessSource;
      timeoutMs?: number;
      /** Called for every chunk as it arrives, before it is captured. */
      onOutput?: (stream: "stdout" | "stderr", text: string) => void;
    } = {},
  ): { info: ProcessInfo; done: Promise<ProcessInfo> } {
    const id = `proc-${String((this.#sequence += 1))}`;
    const controller = new AbortController();
    const startedAt = this.#now();

    const info: ProcessInfo = {
      id,
      command,
      cwd: options.cwd ?? null,
      source: options.source ?? "agent",
      // A piped command runs through `spawn(..., { pty: false })`, whose surface carries no pid —
      // so null here is the truth, not a placeholder. Only the pty surface reports one.
      pid: null,
      state: "running",
      exitCode: null,
      stdout: "",
      stderr: "",
      startedAt,
      durationMs: null,
      truncated: false,
      error: null,
    };
    this.#entries.set(id, info);
    this.#controllers.set(id, controller);
    this.#order.push(id);

    // Cancellation from outside reaches the guest, not just this bookkeeping.
    const onAbort = (): void => {
      controller.abort();
    };
    if (options.signal !== undefined) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener("abort", onAbort, { once: true });
    }

    const capture = (stream: "stdout" | "stderr", text: string): void => {
      const next = info[stream] + text;
      if (next.length > CAPTURE_LIMIT) {
        info[stream] = next.slice(next.length - CAPTURE_LIMIT);
        info.truncated = true;
      } else {
        info[stream] = next;
      }
      options.onOutput?.(stream, text);
    };

    const done = run(command, {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      signal: controller.signal,
      onOutput: (chunk: OutputChunk) => {
        capture(chunk.stream, chunk.text);
      },
    })
      .then((result) => {
        info.exitCode = result.exitCode;
        // A command killed by its own signal must read as cancelled, not as a failure of
        // the command: the difference is what the agent is told to do next.
        info.state = controller.signal.aborted
          ? "cancelled"
          : result.exitCode === 0
            ? "exited"
            : "failed";
        if (result.truncated) info.truncated = true;
        // The runner already streamed the output; keep the final text in case a runner
        // reports output without streaming it.
        if (info.stdout.length === 0 && result.stdout.length > 0) capture("stdout", result.stdout);
        if (info.stderr.length === 0 && result.stderr.length > 0) capture("stderr", result.stderr);
        return info;
      })
      .catch((cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause);
        info.error = message;
        info.state = controller.signal.aborted ? "cancelled" : "failed";
        return info;
      })
      .finally(() => {
        info.durationMs = this.#now() - startedAt;
        this.#controllers.delete(id);
        options.signal?.removeEventListener("abort", onAbort);
      });

    this.#pending.add(done);
    this.#done.set(id, done);
    void done.finally(() => this.#pending.delete(done));
    return { info, done };
  }

  /** Every process this run started, oldest first. */
  list(): readonly ProcessInfo[] {
    return this.#order.map((id) => this.#entries.get(id)).filter((info) => info !== undefined);
  }

  /** The most recent process, or the one with `id`. */
  get(id?: string): ProcessInfo | undefined {
    if (id !== undefined) return this.#entries.get(id);
    const last = this.#order[this.#order.length - 1];
    return last === undefined ? undefined : this.#entries.get(last);
  }

  /**
   * Wait up to `timeoutMs` for a process to finish, then report its record.
   *
   * Waiting beats polling here: `get_process_output` wants "the output so far", and a
   * poll loop would either spin or need a timer the caller has to fake in tests. The
   * record is returned even on timeout, because a build still running has a useful tail.
   */
  async wait(id: string, timeoutMs: number): Promise<ProcessInfo | undefined> {
    const info = this.#entries.get(id);
    if (info === undefined) return undefined;
    const done = this.#done.get(id);
    if (done === undefined || timeoutMs <= 0) return info;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const expiry = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        resolve(null);
      }, timeoutMs);
    });
    try {
      const settled = await Promise.race([done, expiry]);
      return settled ?? info;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * Give up on processes that cannot still be running (PRD 08 §10: "on reconnection, reconcile
   * displayed process state with the actual backend", and do not promise persistence across a
   * runtime restart).
   *
   * Called when the guest runtime stops or errors. There is no backend to ask which processes
   * survived — `ExecutionAdapter` exposes no such query, and a process is scoped to a runtime that
   * is gone — so the honest move is to stop *claiming* they run. Anything already settled is left
   * exactly as it was: this must not rewrite history that was actually observed.
   *
   * Returns how many records changed, so a caller can decide whether the panel needs to re-render.
   */
  reconcileDisconnected(reason: "stopped" | "lost" = "lost"): number {
    let changed = 0;
    for (const info of this.#entries.values()) {
      if (info.state !== "running") continue;
      info.state = "disconnected";
      // A duration is computed from a clock that no longer applies, so it is left as it was
      // observed; the error explains the state rather than inventing an exit.
      info.error =
        reason === "stopped"
          ? "The runtime stopped while this was running, so its outcome is unknown."
          : "The connection to the runtime was lost while this was running, so its outcome is unknown.";
      changed += 1;
    }
    // The controllers are for processes the runtime was running; aborting them now would be a
    // no-op at best and a lie at worst, so they are dropped rather than fired.
    this.#controllers.clear();
    this.#stops.clear();
    return changed;
  }

  /** Kill a running command. Returns false when there was nothing to kill. */
  terminate(id: string): boolean {
    // A tracked session (a terminal pty) has no controller of its own; its owner supplied the way
    // to end it. Trying the controller first keeps the agent path exactly as it was.
    const stop = this.#stops.get(id);
    if (stop !== undefined) {
      stop();
      const tracked = this.#entries.get(id);
      if (tracked !== undefined && tracked.state === "running") tracked.state = "cancelled";
      return true;
    }
    const controller = this.#controllers.get(id);
    if (controller === undefined) return false;
    controller.abort();
    const info = this.#entries.get(id);
    if (info !== undefined && info.state === "running") info.state = "cancelled";
    return true;
  }

  /**
   * Record a process this registry does not run: a terminal session (PRD 08 §6.2 `source`).
   *
   * A pty started by the user is a real process that deserves a row in the process manager, but it
   * is the *opposite* of what `start` handles: nothing here hands it a command to run, and it has
   * no exit status until the shell ends. So it is tracked rather than started — the caller keeps
   * ownership and reports back through the returned handle.
   *
   * This is not a pretend record. The caller passes the pty's own `pid` when it has one, and
   * `terminate` on a tracked process calls the caller's own `stop` instead of aborting a controller
   * that never existed. What the record is good for is
   * exactly what §6 asks: a list of what is running, which shell it belongs to, and a way to end
   * it — from one place rather than two.
   */
  track(session: {
    /** What to show: the shell, and the directory it opened in. */
    command: string;
    cwd?: string | null;
    /** Ends the session. Called by `terminate`, so the button and the pty agree. */
    stop: () => void;
    /** Who started it. A terminal session is `"terminal"`; the default is for other callers. */
    source?: ProcessSource;
    /** The guest's pid for the session, when the caller has one (PRD 08 §6.2). */
    pid?: number | null;
  }): {
    id: string;
    /** Mark the session ended. Idempotent: a pty can end by exiting *and* by being closed. */
    finish: (state?: ProcessState, exitCode?: number | null) => void;
  } {
    const id = `shell-${String((this.#sequence += 1))}`;
    const info: ProcessInfo = {
      id,
      command: session.command,
      cwd: session.cwd ?? null,
      source: session.source ?? "terminal",
      pid: session.pid ?? null,
      state: "running",
      exitCode: null,
      // No capture: the transcript already exists twice (xterm and the pane's mirror), and a
      // third copy in the registry would double the memory for no reader.
      stdout: "",
      stderr: "",
      startedAt: this.#now(),
      durationMs: null,
      truncated: false,
      error: null,
    };
    this.#entries.set(id, info);
    this.#order.push(id);
    this.#stops.set(id, session.stop);
    // A resolved promise: a tracked session is never awaited by `start`'s caller, but `wait` must
    // not return a *pending* one for a process that has already finished.
    let settle: (value: ProcessInfo) => void = () => undefined;
    this.#done.set(id, new Promise<ProcessInfo>((resolve) => { settle = resolve; }));

    let finished = false;
    return {
      id,
      finish: (state = "exited", exitCode = null) => {
        if (finished) return;
        finished = true;
        info.state = state;
        info.exitCode = exitCode;
        info.durationMs = this.#now() - info.startedAt;
        this.#stops.delete(id);
        settle(info);
      },
    };
  }

  /** Wait for every in-flight command. Used when a run ends so nothing leaks. */
  async settle(): Promise<void> {
    await Promise.allSettled([...this.#pending]);
  }
}
