/**
 * Getting `git` into the guest, once per machine (the same way the image's `bun`/`node` shim is
 * acquired on first use).
 *
 * ## Why this is a runtime step and not a line in the Dockerfile
 *
 * The image genuinely has no `git` binary — `docs/evidence/guest-git.md` measured `git --version`
 * → `/bin/sh: 1: git: not found`, exit 127, and `/workspace` → exit 2, "not a git repository".
 * That measurement is still true. What is **not** true is the inference "so the image must be
 * rebuilt": the running machine has passwordless sudo and reaches `deb.debian.org` through the
 * app's Wisp proxy, and `sudo -n apt-get update && sudo -n apt-get install -y git` installs it in
 * about **five minutes** (measured; `scripts/probe-git-install-progress.mjs`).
 *
 * So git is acquired the way Bun is: at runtime, on first need, and then the persistent data disk
 * keeps it. `~/` and the root overlay live in `/data/distros/<name>/`, so the second boot finds it
 * installed and pays nothing — which is exactly the bargain `src/runtime/bootstrap.ts` records for
 * the JavaScript runtime.
 *
 * ## Why it is not part of the boot *sequence*
 *
 * Three reasons, and the third is the one that decides it:
 *
 * 1. **Five minutes.** `initialize()` is what the user watches a spinner through; making every
 *    boot five minutes longer to install a tool most sessions never call is a worse product.
 * 2. **It needs the network.** `apt-get update` is a network operation, and boot deliberately does
 *    **not** verify the network (`InitializeOptions.verifyNetwork` is off by default, because a
 *    Wisp allow-list can fail a probe "for reasons that say nothing about the environment"). A
 *    step that hard-depends on the network would make an offline guest fail to boot.
 * 3. **The guest may legitimately have no release packages.** `apt-get` can fail for reasons that
 *    are not this app's fault (the mirror is unreachable from a given proxy). A failed *install*
 *    must therefore behave exactly like the absent binary always has — delegation degrades
 *    honestly and says NOT ISOLATED — rather than refusing to start the machine.
 *
 * On a warm disk the probe is one `command -v` and costs milliseconds, so calling `ensure()` on
 * every boot is cheap; only the first call on a fresh disk pays for `apt`.
 *
 * ## Never silent
 *
 * `snapshot()` reports `state`, the version found, how long it took and the guest's own output on
 * failure. `available: false` means "there is no git and there is not going to be one this boot" —
 * which is precisely the condition `isMissingRepository` in `src/agent/worktree.ts` acts on.
 */

import type { ExecutionEnvironment } from "./execution";

export type GitState = "unknown" | "checking" | "installing" | "present" | "absent";

export interface GitSnapshot {
  state: GitState;
  /** `git --version`'s output, e.g. `git version 2.47.3`. Null until measured. */
  version: string | null;
  /** True only when a probe has actually succeeded. Never inferred from a previous boot. */
  available: boolean;
  /** Did *this* call run `apt-get`? False means the binary was already there. */
  installed: boolean;
  durationMs: number;
  /**
   * Why git is not available, when `state` is `absent`.
   *
   * The guest's own words, not a paraphrase: "the install failed" is not actionable and the apt
   * output is.
   */
  error: string | null;
  /** Non-fatal facts worth showing: no network, apt non-zero but git worked anyway, etc. */
  warnings: readonly string[];
}

export interface GitProvisionOptions {
  /**
   * Run the install when git is missing. Defaults to true.
   *
   * A caller with no network, or a test, passes `false` to get the probe alone.
   */
  install?: boolean;
  signal?: AbortSignal;
  /** Overridable so tests do not spend five minutes; the measured default is below. */
  timeoutMs?: number;
  onProgress?: (line: string) => void;
}

/**
 * The command that installs git, exactly as measured over the Wisp proxy.
 *
 * `-n` on both `sudo` calls: the guest's sudo is passwordless, and `-n` turns "it would have
 * prompted" into an immediate non-zero exit instead of a hang with no terminal to answer.
 * `DEBIAN_FRONTEND=noninteractive` keeps apt from trying to ask about tzdata.
 */
export const GIT_INSTALL_COMMAND =
  "sudo -n apt-get update && sudo -n apt-get install -y git";

/** The measured wall clock for a cold install over the proxy, with room to spare. */
export const GIT_INSTALL_TIMEOUT_MS = 900_000;

/** The probe: cheap, and it prints the version so a caller never has to guess. */
export const GIT_VERSION_PROBE = "git --version 2>/dev/null || echo GIT_MISSING";

/** The marker `GIT_VERSION_PROBE` prints when the binary is not there. */
export const GIT_MISSING_MARKER = "GIT_MISSING";

const VERSION = /\bgit version (\d+\.\d+\.\d+[^\s]*)/;

/** What a probe said, parsed rather than pattern-matched on the whole output. */
export function parseGitVersion(output: string): string | null {
  const match = VERSION.exec(output);
  return match?.[1] ?? null;
}

/**
 * Is this output "git is not installed"?
 *
 * A separate function because it is the one predicate the caller's decision rests on, and because
 * the two ways to say it look nothing alike: the probe's own marker, and a shell's
 * `git: not found` / `git: command not found`.
 */
export function isGitMissing(output: string, exitCode: number | null): boolean {
  if (output.includes(GIT_MISSING_MARKER)) return true;
  if (/git: (command )?not found/.test(output)) return true;
  return exitCode === 127;
}

export class GitProvisioner {
  readonly #environment: ExecutionEnvironment;
  readonly #installTimeoutMs: number;
  #snapshot: GitSnapshot;
  #inflight: Promise<GitSnapshot> | null = null;
  readonly #listeners = new Set<(snapshot: GitSnapshot) => void>();

  constructor(environment: ExecutionEnvironment, options: { installTimeoutMs?: number } = {}) {
    this.#environment = environment;
    this.#installTimeoutMs = options.installTimeoutMs ?? GIT_INSTALL_TIMEOUT_MS;
    this.#snapshot = {
      state: "unknown",
      version: null,
      available: false,
      installed: false,
      durationMs: 0,
      error: null,
      warnings: [],
    };
  }

  snapshot(): GitSnapshot {
    return this.#snapshot;
  }

  onState(listener: (snapshot: GitSnapshot) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Forget what a previous boot measured. The disk is untouched, so the next probe still finds git. */
  invalidate(): void {
    this.#set({ ...this.#snapshot, state: "unknown", installed: false, durationMs: 0, error: null });
  }

  /**
   * Make git available, or report honestly that it is not.
   *
   * Concurrent callers share one attempt: two tool calls must not both run `apt-get`, which would
   * fight over apt's lock and turn a five-minute install into a five-minute failure.
   */
  async ensure(options: GitProvisionOptions = {}): Promise<GitSnapshot> {
    if (this.#inflight !== null) return this.#inflight;
    if (this.#snapshot.state === "present" && this.#snapshot.available) return this.#snapshot;

    let run: Promise<GitSnapshot>;
    run = this.#run(options).finally(() => {
      if (this.#inflight === run) this.#inflight = null;
    });
    this.#inflight = run;
    return run;
  }

  async #run(options: GitProvisionOptions): Promise<GitSnapshot> {
    const startedAt = Date.now();
    this.#set({ ...this.#snapshot, state: "checking", error: null, installed: false, warnings: [] });

    // 1. Already there? This is the warm-disk case and it must cost nothing.
    const probe = await this.#exec(GIT_VERSION_PROBE, options, 60_000);
    const version = parseGitVersion(probe.stdout);
    if (version !== null) {
      return this.#succeed(version, false, startedAt);
    }

    const missing = isGitMissing(`${probe.stdout}${probe.stderr}`, probe.exitCode);
    if (!missing) {
      // Something answered but it was not a version. Reporting "missing" here would send the
      // caller down the degrade path for a bug, so it is an error instead.
      return this.#fail(
        `\`git --version\` did not answer with a version (exit ${String(probe.exitCode)}): ${tail(probe.stdout + probe.stderr)}`,
        startedAt,
      );
    }

    if (options.install === false) {
      return this.#fail("There is no `git` in this guest, and installing it was not requested.", startedAt, {
        state: "absent",
      });
    }

    if (options.signal?.aborted === true) {
      return this.#fail("The turn was cancelled before `git` was installed.", startedAt);
    }

    // 2. Install. Five minutes on a cold disk, nothing on a warm one (we would have returned above).
    this.#set({ ...this.#snapshot, state: "installing" });
    options.onProgress?.("Installing git in the guest. This takes about five minutes the first time.");

    const install = await this.#exec(GIT_INSTALL_COMMAND, options, this.#installTimeoutMs);

    // 3. Verify, and this is not a formality: apt reports success on a package that is installed
    //    but unusable, and the whole point of the probe is that a binary in the image and a working
    //    `git` are different claims.
    const after = await this.#exec(GIT_VERSION_PROBE, options, 60_000);
    const afterVersion = parseGitVersion(after.stdout);
    if (afterVersion !== null) {
      const warnings: string[] = [];
      if (install.exitCode !== 0) {
        // Worth saying: it means the install "failed" but git arrived anyway — usually a
        // partially-satisfied apt run. The binary is the fact, so this is a warning, not a failure.
        warnings.push(
          `\`apt-get\` exited ${String(install.exitCode)}, but \`git\` is installed anyway: ${tail(install.stderr)}`,
        );
      }
      return this.#succeed(afterVersion, true, startedAt, warnings);
    }

    return this.#fail(
      `Installing git did not leave a usable \`git\`. \`apt-get\` exited ${String(install.exitCode)}: ${tail(
        `${install.stderr}${install.stdout}`,
      )}`,
      startedAt,
    );
  }

  async #exec(
    command: string,
    options: GitProvisionOptions,
    timeoutMs: number,
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    try {
      const result = await this.#environment.execute(command, {
        timeoutMs,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        onOutput: (chunk) => {
          if (chunk.stream === "stdout" && options.onProgress !== undefined) options.onProgress(chunk.text);
        },
      });
      return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    } catch (error) {
      // A throw is a timeout or a cancellation. Both are "we did not learn anything", which is
      // different from "git is absent" — the caller must not degrade on a measurement that failed.
      return {
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        exitCode: null,
      };
    }
  }

  #succeed(
    version: string,
    installed: boolean,
    startedAt: number,
    warnings: readonly string[] = [],
  ): GitSnapshot {
    const snapshot: GitSnapshot = {
      state: "present",
      version,
      available: true,
      installed,
      durationMs: Date.now() - startedAt,
      error: null,
      warnings,
    };
    this.#set(snapshot);
    return snapshot;
  }

  #fail(
    error: string,
    startedAt: number,
    overrides: { state?: GitState } = {},
  ): GitSnapshot {
    const snapshot: GitSnapshot = {
      ...this.#snapshot,
      state: overrides.state ?? "absent",
      available: false,
      installed: false,
      durationMs: Date.now() - startedAt,
      error,
    };
    this.#set(snapshot);
    return snapshot;
  }

  #set(snapshot: GitSnapshot): void {
    this.#snapshot = snapshot;
    for (const listener of this.#listeners) listener(snapshot);
  }
}

/** The last few lines, because apt's failure is at the end of a very long log. */
function tail(text: string, limit = 600): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : `…${trimmed.slice(-limit)}`;
}
