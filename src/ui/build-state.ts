/**
 * The build, as the UI knows it — derived from the build manager's own records.
 *
 * PRD §13 asks for build progress and cancellation. The temptation is to keep a boolean in the
 * pane ("building…") and flip it back on any answer; that is how a failed build ends up shown
 * as a success. `BuildManager` already returns a `BuildResult` per attempt with `ok`, a
 * failure record and a log, and keeps every attempt in `history()`. So this module does one
 * thing: turn that record of attempts into the four states the UI renders, and let the pane
 * say which attempt it is talking about.
 *
 * The type lives here (not in `status-bar.ts`) because the status bar is a *consumer* of it:
 * the bar must be derivable from a build status without importing the pane.
 */

import type { BuildResult } from "@/build/manager";

/**
 * The command an attempt is running, as the *manager* named it.
 *
 * Not derived by the UI: which package manager installs (including the measured npm fallback)
 * and which build script runs are the manager's answers, so the attempt is reported to the
 * controller and carried verbatim. `timeoutMs` is the budget actually in force for that
 * command, which is what makes "240 s of 600 s" a claim rather than a guess.
 */
export interface BuildAttempt {
  command: string;
  /** When the command started, on the controller's clock. */
  startedAt: number;
  /** The wall-clock budget in force for this attempt. */
  timeoutMs: number;
}

/**
 * A run in flight.
 *
 * Every field past `stage` is *evidence*, and each one is absent until the thing it describes
 * has actually happened: no `attempt` before the manager names a command, no `detail` before
 * the guest prints a line, no `startedAt` in a status a test folded by hand. Absent means the
 * pane says nothing about it — never a placeholder that reads like progress.
 *
 * Nothing here is a verdict. `ok` still comes only from a `built` event carrying a real
 * `BuildResult`'s id, and `failed` only from a real failure.
 */
export interface RunningBuildStatus {
  kind: "running";
  stage: "installing" | "building";
  /** When the run began (the click, before the warm-runtime gate), on the controller's clock. */
  startedAt?: number;
  /** The command of the current attempt, once the manager has named one. */
  attempt?: BuildAttempt;
  /** The newest line the guest printed on the current attempt, bounded. Absent when it printed none. */
  detail?: string;
}

/** The build, as the UI knows it. */
export type BuildStatus =
  | { kind: "none" }
  | RunningBuildStatus
  | { kind: "ok"; id: string; durationMs: number | null }
  | { kind: "failed"; summary: string };

export function initialBuild(): BuildStatus {
  return { kind: "none" };
}

/** What the build manager (or a test) reports while work is in flight. */
export type BuildProgressEvent =
  | { kind: "installing"; startedAt?: number }
  | { kind: "building"; startedAt?: number }
  /** The manager named the command it is about to run, with that command's budget. */
  | { kind: "attempt"; attempt: BuildAttempt }
  /**
   * A chunk of the guest's own output, raw and unbounded. Bounding happens in the fold, so no
   * caller can install a status whose detail is a whole log.
   */
  | { kind: "output"; text: string }
  | { kind: "built"; id: string; durationMs: number | null }
  | { kind: "failed"; summary: string }
  | { kind: "reset" };

/**
 * The longest detail line the status will carry.
 *
 * One line, not one screen: the detail sits in a row of a pane, and a screen reader reads it as
 * part of a sentence. Longer lines are cut at the front-preserving end with an ellipsis, so the
 * cut is visible rather than silent.
 */
export const BUILD_DETAIL_LIMIT = 120;

/** CSI/OSC escape sequences, which a package manager's progress output is full of. */
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
/** Control characters that are not whitespace: a `\r`-driven progress bar leaves these behind. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * The newest line in a chunk of guest output, or null when the chunk carries no line.
 *
 * `null` is the important half of the contract: a chunk that is only a newline or only escape
 * bytes is not evidence of progress, and turning it into "…" would be the invented progress
 * this whole channel exists to avoid.
 *
 * Two limits worth knowing. A chunk boundary can fall inside a line, so the detail can briefly
 * show a partial line — it is completed (or replaced) by the next chunk, and it is still
 * literally what the guest printed. And an escape sequence split across two chunks can leave a
 * stray `[1m`; the control characters themselves are stripped either way.
 */
export function boundBuildDetail(text: string): string | null {
  const plain = text.replace(ANSI, "").replace(CONTROL, "");
  const lines = plain
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const newest = lines[lines.length - 1];
  if (newest === undefined) return null;
  return newest.length > BUILD_DETAIL_LIMIT
    ? `${newest.slice(0, BUILD_DETAIL_LIMIT - 1)}…`
    : newest;
}

/** A fresh running status: a new stage has started, so the previous attempt's evidence is gone. */
function running(stage: "installing" | "building", startedAt?: number): RunningBuildStatus {
  return startedAt === undefined ? { kind: "running", stage } : { kind: "running", stage, startedAt };
}

/**
 * Fold one progress event into the status.
 *
 * `building` is deliberately *not* reachable from `ok`: an install step after a successful
 * build is a rebuild, so both progress events start a new attempt and both are amber. Nothing
 * here can turn a failure into a success — only a `built` event can, and it carries the id.
 *
 * The two evidence events are additive and stage-bound. `output` and `attempt` only apply to a
 * status that is already running: a line that arrives after the verdict (a trailing chunk, a
 * late callback) is dropped rather than reopening a finished run as a progress view. A new
 * stage clears the previous attempt's command and its output, because a line from the install
 * is not evidence about the build.
 */
export function applyBuildProgress(status: BuildStatus, event: BuildProgressEvent): BuildStatus {
  switch (event.kind) {
    case "installing":
      return running("installing", event.startedAt);
    case "building":
      return running("building", event.startedAt);
    case "attempt":
      return status.kind === "running" ? { ...status, attempt: event.attempt } : status;
    case "output": {
      if (status.kind !== "running") return status;
      const detail = boundBuildDetail(event.text);
      return detail === null ? status : { ...status, detail };
    }
    case "built":
      return { kind: "ok", id: event.id, durationMs: event.durationMs };
    case "failed":
      return { kind: "failed", summary: event.summary };
    case "reset":
      return initialBuild();
  }
}

/** The failure sentence a build result carries, without inventing one when it has none. */
export function summarizeBuildFailure(result: BuildResult): string {
  if (result.ok) return "";
  const failure = result.failure;
  if (failure === null) return "the build failed without a recorded reason";
  const detail = failure.detail.trim();
  return detail.length > 0 ? detail : failure.kind;
}

/**
 * The status implied by a build history, oldest first.
 *
 * An empty history is `none` — not "ok", and not "failed". The last attempt decides: a
 * successful rebuild after a failure is an `ok` status, and a failure after a success is a
 * failure, because the newest attempt is the one the user is looking at. `lastSuccessfulBuild`
 * is still what the preview serves; that is a different question from "how did it go".
 */
export function buildStatusFromHistory(history: readonly BuildResult[]): BuildStatus {
  const last = history[history.length - 1];
  if (last === undefined) return initialBuild();
  if (last.ok) {
    return { kind: "ok", id: last.id, durationMs: last.durationMs };
  }
  return { kind: "failed", summary: summarizeBuildFailure(last) };
}

/**
 * One sentence for `aria-live`, so a screenshot-less reader knows what changed.
 *
 * Kept next to the derivation rather than in the component: the same sentence is asserted by
 * `tests/build-state.test.ts`, which is how "the bar says building while it builds" is a
 * property and not a screenshot.
 *
 * While a run is in flight the sentence carries `status.detail` — the newest line the guest
 * actually printed — because a reader with no pane has only these words. When there is no
 * detail the sentence is exactly the stage sentence it has always been: nothing is invented to
 * fill the gap. Elapsed time is deliberately *not* here: this sentence is announced, and a
 * clock re-announced every second would bury whatever else the region says. The clock is in
 * the pane, where it is read on demand.
 *
 * `includeDetail` exists for the toast (`src/ui/notifications.ts`), which is *news* and must not
 * be re-raised once per output line; the detail is state, and state belongs in the pane.
 */
export function describeBuildProgress(
  status: BuildStatus,
  options: { includeDetail?: boolean } = {},
): string {
  const includeDetail = options.includeDetail ?? true;
  switch (status.kind) {
    case "none":
      // Silent when nothing has happened: the strip's own controls say what they would do, and a
      // sentence announcing that no build exists is noise on a fresh pane (removed on request).
      return "";
    case "running": {
      const stage =
        status.stage === "installing"
          ? "Installing dependencies in the guest…"
          : "Building the site in the guest…";
      const detail = status.detail;
      return includeDetail && detail !== undefined && detail.length > 0
        ? `${stage} ${detail}`
        : stage;
    }
    case "ok":
      return status.durationMs === null
        ? `Build ${status.id} succeeded.`
        : `Build ${status.id} succeeded in ${(status.durationMs / 1000).toFixed(1)} s.`;
    case "failed":
      return `The build failed: ${status.summary}`;
  }
}
