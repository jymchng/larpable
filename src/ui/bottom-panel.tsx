/**
 * The workspace bottom panel: the build's own record (UI PRD §10).
 *
 * The remediation gives the bottom panel one responsibility — development output — and
 * the diagnostics tab it used to carry is gone: the status facts have one canonical
 * destination (System Status), and a second copy of them under the panes was the
 * duplication the IA audit flagged. The terminal deliberately keeps its home in the chat
 * pane: moving a live pty session between DOM parents would tear it down on every layout
 * change (the deviation is documented in `docs/ui-redesign.md`).
 *
 * The build view shows what the build manager's own records carry: command, output
 * directory, duration, id, the failure sentence when there is one, and — new in the
 * remediation — the history of attempts in this session, which is Level 2 of the build
 * information split (compact status in the workspace, history here, output here). Nothing
 * is inferred from logs, and no state is displayed that the manager did not report.
 */

import { ChevronDown } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import type { BuildResult } from "@/build/manager";
import { IconButton } from "@/ui/components/icon-button";
import { describeBuildProgress, type BuildStatus } from "@/ui/build-state";
import { cn } from "@/lib/utils";

export interface BottomPanelProps {
  build: ReactNode;
  onCollapse?: () => void;
  className?: string;
}

export function BottomPanel({ build, onCollapse, className }: BottomPanelProps): ReactNode {
  return (
    <section
      data-testid="bottom-panel"
      aria-label="Build output"
      className={cn("border-t", className)}
    >
      <div className="flex items-center gap-0.5 border-b px-1 py-1">
        <h2
          data-testid="bottom-panel-title"
          className="text-muted-foreground min-w-0 flex-1 px-2 text-[11px] font-semibold tracking-[0.1em] uppercase"
        >
          Build output
        </h2>
        {onCollapse !== undefined ? (
          <IconButton
            testId="bottom-panel-collapse"
            label="Collapse the bottom panel"
            hint="Ctrl+J reopens it"
            tone="muted"
            onClick={onCollapse}
          >
            <ChevronDown aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>
      <div
        data-testid="bottom-body-build"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto p-1.5"
      >
        {build}
      </div>
    </section>
  );
}

/** One labelled row of the build view: what the manager's record says, verbatim. */
function BuildRow({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div className="flex min-w-0 gap-2 text-[12px]">
      <dt className="text-muted-foreground w-24 shrink-0">{label}</dt>
      <dd className="min-w-0 flex-1 break-words font-mono">{children}</dd>
    </div>
  );
}

export interface BuildOutputViewProps {
  /** The folded status the build controller publishes. */
  status: BuildStatus;
  /** The manager's last successful attempt, or null before one exists. */
  lastSuccessful: BuildResult | null;
  /** The package manager the machine installs with, named rather than implied. */
  packageManager?: string | null;
  /**
   * The session's build attempts, oldest first — the manager's own history, not a
   * reconstruction, rendered in the order it happened so the newest attempt reads last,
   * nearest the live status row above it.
   */
  history?: readonly BuildResult[];
  /**
   * The clock the elapsed time is read from. Injected so a test can assert that the number
   * grows without waiting for a real second; the app leaves it at `Date.now`.
   */
  now?: () => number;
}

/**
 * How long the run in flight has been going, or null when nothing is running.
 *
 * Measured from the command the manager named when it named one, and from the start of the run
 * before that (the warm-runtime gate is a real part of the wait, and it can be a 147 s
 * download). Never measured from a "when did this component mount" guess.
 */
export function runningElapsedMs(status: BuildStatus, nowMs: number): number | null {
  if (status.kind !== "running") return null;
  const since = status.attempt?.startedAt ?? status.startedAt;
  if (since === undefined) return null;
  return Math.max(0, nowMs - since);
}

/**
 * The pane's own clock: a re-render every second while a run is in flight.
 *
 * Nothing else in the app needs this — the status is published on every real change — but
 * "elapsed" changes without any event, and a build that is alive must not look frozen. The
 * timer is torn down the moment the run is not running, so a finished build costs nothing.
 */
function useRunTick(active: boolean, intervalMs = 1000): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setTick((tick) => tick + 1), intervalMs);
    return () => clearInterval(id);
  }, [active, intervalMs]);
}

export function BuildOutputView({
  status,
  lastSuccessful,
  packageManager,
  history,
  now = () => Date.now(),
}: BuildOutputViewProps): ReactNode {
  useRunTick(status.kind === "running");

  if (status.kind === "none" && lastSuccessful === null) {
    return (
      <div data-testid="build-output-empty" className="px-1">
        <p className="text-[12px] font-medium">No build yet</p>
        <p className="text-muted-foreground mt-0.5 text-[11.5px]">
          The agent builds the site when it finishes writing files; you can also run{" "}
          <code className="bg-muted/60 rounded px-1 font-mono text-[11px]">npm run build</code> in the
          terminal. This panel then shows the command, the output directory and how long it took.
        </p>
      </div>
    );
  }

  const elapsedMs = runningElapsedMs(status, now());

  return (
    <div className="space-y-2 px-1">
      <dl data-testid="build-output" className="space-y-1">
        <BuildRow label="Status">
          <span
            data-testid="build-output-status"
            data-state={status.kind}
            className={cn(
              status.kind === "ok" && "text-success",
              status.kind === "failed" && "text-destructive",
              status.kind === "running" && "text-warning",
            )}
          >
            {status.kind === "none"
              ? "idle"
              : status.kind === "running"
                ? status.stage === "installing"
                  ? "installing dependencies"
                  : "building"
                : status.kind === "ok"
                  ? "success"
                  : "failed"}
          </span>
          {status.kind === "failed" && status.summary.length > 0 ? (
            <span className="text-muted-foreground"> — {status.summary}</span>
          ) : null}
        </BuildRow>

        {/* The live half: only while a run is in flight, and only out of facts the manager and
            the guest produced. Each row is omitted entirely when its fact is absent — a
            "waiting…" line here would be the invented progress this pane exists to avoid. */}
        {status.kind === "running" ? (
          <>
            {status.attempt !== undefined ? (
              <BuildRow label="Command">
                <span data-testid="build-output-command" title={status.attempt.command}>
                  {status.attempt.command}
                </span>
              </BuildRow>
            ) : null}
            {elapsedMs !== null ? (
              <BuildRow label="Elapsed">
                <span data-testid="build-output-elapsed" data-elapsed-ms={String(Math.round(elapsedMs))}>
                  {formatDuration(elapsedMs)}
                </span>
                {status.attempt !== undefined ? (
                  <span
                    data-testid="build-output-budget"
                    className="text-muted-foreground"
                  >
                    {" "}
                    of {formatDuration(status.attempt.timeoutMs)}
                  </span>
                ) : null}
              </BuildRow>
            ) : null}
            <BuildRow label="Latest output">
              {status.detail !== undefined && status.detail.length > 0 ? (
                <span data-testid="build-output-detail" data-empty="false">
                  {status.detail}
                </span>
              ) : (
                // Absence, stated as absence. No ellipsis, no "please wait": a build that has
                // printed nothing must read as a build that has printed nothing.
                <span
                  data-testid="build-output-detail"
                  data-empty="true"
                  className="text-muted-foreground"
                >
                  the guest has printed nothing yet
                </span>
              )}
            </BuildRow>
            {/*
              What a screen-reader user has instead of this pane. The toast announced the stage
              once; this region carries the changing detail. `describeBuildProgress` is the
              single owner of the sentence, so the two cannot drift.
            */}
            <p
              data-testid="build-output-announcer"
              role="status"
              aria-live="polite"
              className="sr-only"
            >
              {describeBuildProgress(status)}
            </p>
          </>
        ) : null}

        {lastSuccessful !== null ? (
          <>
            <BuildRow label="Command">{lastSuccessful.command}</BuildRow>
            <BuildRow label="Output dir">{lastSuccessful.outputDir}</BuildRow>
            <BuildRow label="Duration">{formatDuration(lastSuccessful.durationMs)}</BuildRow>
            <BuildRow label="Build id">
              <span title="The id the preview published, so the frame shows exactly these bytes">
                {lastSuccessful.id}
              </span>
            </BuildRow>
          </>
        ) : null}
        {packageManager !== null && packageManager !== undefined ? (
          <BuildRow label="Packages">{packageManager}</BuildRow>
        ) : null}
      </dl>

      {history !== undefined && history.length > 0 ? (
        <div data-testid="build-history">
          <h3 className="text-muted-foreground mb-1 text-[10px] font-semibold tracking-[0.1em] uppercase">
            This session
          </h3>
          <ul className="space-y-1">
            {history.map((attempt, index) => (
              <li
                key={`${attempt.id}-${index}`}
                data-testid="build-history-row"
                data-ok={attempt.ok ? "true" : "false"}
                className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0 font-mono text-[11px]"
              >
                <span
                  className={cn(
                    "inline-block size-1.5 shrink-0 rounded-full",
                    attempt.ok ? "bg-success" : "bg-destructive",
                  )}
                  aria-hidden="true"
                />
                <span
                  className={cn(
                    "min-w-0 truncate",
                    attempt.ok ? "text-foreground" : "text-destructive",
                  )}
                  title={
                    attempt.ok
                      ? `${attempt.id} succeeded in ${String(attempt.durationMs)} ms`
                      : summarizeAttemptFailure(attempt)
                  }
                >
                  {attempt.id}
                </span>
                <span>{formatDuration(attempt.durationMs)}</span>
                <span aria-hidden="true">·</span>
                <span className="min-w-0 truncate">{attempt.command}</span>
                {!attempt.ok ? (
                  <span className="text-destructive min-w-0 truncate">
                    {summarizeAttemptFailure(attempt)}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** The failure sentence a history row carries, without inventing one when there is none. */
function summarizeAttemptFailure(result: BuildResult): string {
  const failure = result.failure;
  if (failure === null) return "failed without a recorded reason";
  const detail = failure.detail.trim();
  return detail.length > 0 ? detail : failure.kind;
}

/** "42 s" / "3.1 min" — the transcript's own convention, one owner of the wording. */
function formatDuration(durationMs: number): string {
  if (durationMs < 1000) return `${String(durationMs)} ms`;
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)} s`;
  return `${(durationMs / 60_000).toFixed(1)} min`;
}
