/**
 * The Processes panel (PRD 08 §6): what Larpable has started in the guest, and what can be done
 * about it.
 *
 * §6.1 asks for a manager "showing processes launched by Larpable, including those started by the
 * agent and terminal", distinguishing foreground commands, background processes, development
 * servers, build processes, package installations and agent-initiated commands. §6.2 defines the
 * fields; §6.3 the actions, with "destructive actions require confirmation where appropriate".
 *
 * What this module does and does not do:
 *
 * - It reads the records `ProcessRegistry` (`src/agent/tools/processes.ts`) already keeps: every
 *   command the agent ran, still running or finished, with its output tail. That is the half of
 *   §6 Larpable genuinely knows. The terminal's interactive sessions are not in it — a shell
 *   session is not a command with an exit code — and this panel says so in the empty state rather
 *   than inventing rows.
 * - **It never claims a process died before the backend agrees.** §6.3 is explicit, and it is the
 *   reason `terminate` returns a boolean and the record's own `state` is what the row renders: the
 *   panel asks, then re-reads, and shows what it read. A `terminated` label comes from the record,
 *   never from the click.
 * - It classifies (`classifyCommand`) and phrases (`processStatusLabel`) from the command text,
 *   because §6.2's `source` is not something the registry knows for a terminal-started command.
 *   Classification is presentation: it chooses a word and an icon, and decides nothing about
 *   whether a process may be stopped.
 * - PID, resource usage and ports are shown "only when the backend can reliably provide them"
 *   (§6.2). The registry has none of them, so the panel shows none of them — see
 *   `PROCESS_DETAILS_UNAVAILABLE`.
 */

import { CircleStop, Copy, FolderOpen, Info } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import type { ProcessInfo, ProcessSource, ProcessState } from "@/agent/tools/processes";
import { Button } from "@/ui/components/button";
import { cn } from "@/lib/utils";

/**
 * §6.2's fields that this backend cannot supply, named rather than silently omitted.
 *
 * §6.2 permits the omission ("only when the backend can reliably provide them") but a user
 * looking for a PID deserves to know why there is not one, so the detail spells it out.
 */
export const PROCESS_DETAILS_UNAVAILABLE =
  "PIDs, ports and resource usage are not reported for agent commands yet.";

/** §6.1's categories, as the panel's own vocabulary. */
export type ProcessKind = "server" | "build" | "install" | "test" | "command";

/**
 * What a command is, from its text.
 *
 * Deliberately conservative and ordered: a `bun run build` is a build before it is a dev server,
 * and an `npm install` is an install even though it runs a package manager. The first match wins,
 * so the specific patterns come before the general ones.
 */
export function classifyCommand(command: string): ProcessKind {
  const text = command.toLowerCase();
  if (/\b(install|add|ci)\b/.test(text) && /\b(npm|pnpm|yarn|bun|apt|apk)\b/.test(text)) return "install";
  if (/\b(build)\b/.test(text)) return "build";
  if (/\b(test|vitest|jest|spec)\b/.test(text)) return "test";
  if (/\b(dev|serve|start|preview)\b/.test(text) || /\b--port\b/.test(text)) return "server";
  return "command";
}

/** The word a row shows for a kind. */
export function processKindLabel(kind: ProcessKind): string {
  switch (kind) {
    case "server":
      return "Server";
    case "build":
      return "Build";
    case "install":
      return "Install";
    case "test":
      return "Test";
    case "command":
      return "Command";
  }
}

/**
 * The word a row shows for a state. `running` is the only state that offers Stop, so the label
 * has to agree with the control beside it.
 */
export function processStatusLabel(state: ProcessState, exitCode: number | null): string {
  switch (state) {
    case "running":
      return "Running";
    case "exited":
      return exitCode === null ? "Exited" : `Exited ${String(exitCode)}`;
    case "cancelled":
      return "Stopped";
    case "failed":
      return "Failed";
    case "disconnected":
      // Not "Exited": we were never told how it ended, and the process may have finished fine.
      return "Lost";
  }
}

/** §6.2's `source`, in the few words a row can carry. */
export function processSourceLabel(source: ProcessSource): string {
  switch (source) {
    case "terminal":
      return "Terminal";
    case "agent":
      return "Agent";
    case "application":
      return "Larpable";
  }
}

/** Whether a record is still going, and therefore stoppable. */
export function isRunning(process: ProcessInfo): boolean {
  return process.state === "running";
}

/** A duration the row can show without a unit it has to explain: "3.2 s", "1 m 04 s". */
export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${String(Math.round(ms))} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${String(minutes)} m ${String(rest).padStart(2, "0")} s`;
}

/** The one-line command a row shows: collapsed whitespace, and bounded so a heredoc cannot flood it. */
export function commandLabel(command: string, limit = 120): string {
  const collapsed = command.replace(/\s+/g, " ").trim();
  if (collapsed.length <= limit) return collapsed;
  return `${collapsed.slice(0, limit - 1)}…`;
}

/**
 * The colours a state maps to, as class names rather than a tone passed down: the panel is the
 * only place that knows what "Stopped" should look like.
 */
export function stateClasses(state: ProcessState): string {
  switch (state) {
    case "running":
      return "text-emerald-600 dark:text-emerald-400";
    case "exited":
      return "text-muted-foreground";
    case "cancelled":
      return "text-amber-600 dark:text-amber-400";
    case "failed":
      return "text-destructive";
    case "disconnected":
      // Muted, not alarming: the process did not fail, we simply cannot say what became of it.
      return "text-muted-foreground";
  }
}

export interface ProcessesListProps {
  processes: readonly ProcessInfo[];
  /**
   * Stop a running process. §6.3: destructive, so the panel asks first — this is called only
   * after the user confirms. Resolves when the attempt is over; announcing the outcome is the
   * caller's.
   */
  onStop?: (id: string) => Promise<unknown> | void;
  /** Why there is no list at all (no machine), instead of "no processes". */
  unavailableReason?: string | null;
  /**
   * Copy a process's command (§6.3 "copy command"). Without it the action is not offered.
   */
  onCopyCommand?: (command: string) => void;
  /**
   * Open the directory the command ran in (§6.3 "open working directory", §8). Offered only for
   * a record whose `cwd` the backend actually knows — see `ProcessInfo.cwd`.
   */
  onOpenCwd?: (cwd: string) => void;
}

export function ProcessesList({
  processes,
  onStop,
  unavailableReason,
  onCopyCommand,
  onOpenCwd,
}: ProcessesListProps): ReactNode {
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  if (unavailableReason !== undefined && unavailableReason !== null) {
    return (
      <p data-testid="processes-unavailable" className="text-muted-foreground px-1 py-1 text-[12px]">
        {unavailableReason}
      </p>
    );
  }
  if (processes.length === 0) {
    return (
      <div data-testid="processes-empty" className="px-1 py-1">
        <p className="text-[12.5px] font-medium">No processes yet</p>
        <p className="text-muted-foreground mt-0.5 text-[11.5px]">
          Commands the agent runs appear here while they run and after they finish. Interactive
          terminal sessions are not listed: they have no exit status to report.
        </p>
      </div>
    );
  }

  const confirmStop = (process: ProcessInfo) => {
    if (onStop === undefined) return;
    setStopping(process.id);
    void Promise.resolve()
      .then(() => onStop(process.id))
      .catch(() => undefined)
      .finally(() => {
        if (!mounted.current) return;
        setStopping((current) => (current === process.id ? null : current));
        setConfirming((current) => (current === process.id ? null : current));
      });
  };

  return (
    <ul data-testid="processes-list" aria-label="Workspace processes" className="flex flex-col gap-0.5">
      {processes.map((process) => {
        const kind = classifyCommand(process.command);
        const running = isRunning(process);
        const expanded = inspecting === process.id;
        const detailId = `process-detail-${process.id}`;
        const pendingStop = confirming === process.id;
        const isStopping = stopping === process.id;
        const duration = formatDuration(
          process.durationMs ?? Math.max(0, Date.now() - process.startedAt),
        );
        return (
          <li
            key={process.id}
            data-testid="process-row"
            data-process={process.id}
            data-status={process.state}
            data-kind={kind}
            className="rounded-md border px-2 py-1.5"
          >
            <div className="flex items-start gap-1.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span
                    data-testid="process-kind"
                    className="text-muted-foreground shrink-0 text-[10px] font-medium tracking-wide uppercase"
                  >
                    {processKindLabel(kind)}
                  </span>
                  {/* Who started it. Always that short word rather than an icon: "Agent" beside
                      "Server" is the one distinction §6.1 asks the list to make at a glance. */}
                  <span data-testid="process-source" className="text-muted-foreground shrink-0 text-[10px]">
                    {processSourceLabel(process.source)}
                  </span>
                  <span
                    data-testid="process-status"
                    className={cn("shrink-0 text-[11px] font-medium", stateClasses(process.state))}
                  >
                    {processStatusLabel(process.state, process.exitCode)}
                  </span>
                  <span className="text-muted-foreground ml-auto shrink-0 font-mono text-[10.5px] tabular-nums">
                    {duration}
                  </span>
                </div>
                <p
                  data-testid="process-command"
                  title={process.command}
                  className="mt-0.5 truncate font-mono text-[11.5px]"
                >
                  {commandLabel(process.command)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={expanded ? "Hide details" : "Show details"}
                  aria-expanded={expanded}
                  aria-controls={expanded ? detailId : undefined}
                  onClick={() => setInspecting((current) => (current === process.id ? null : process.id))}
                >
                  <Info />
                </Button>
                {onCopyCommand !== undefined ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Copy the command for ${commandLabel(process.command, 40)}`}
                    onClick={() => onCopyCommand(process.command)}
                  >
                    <Copy />
                  </Button>
                ) : null}
                {onOpenCwd !== undefined && process.cwd !== null ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Open the working directory for ${commandLabel(process.command, 40)}`}
                    title={process.cwd}
                    onClick={() => onOpenCwd(process.cwd as string)}
                  >
                    <FolderOpen />
                  </Button>
                ) : null}
                {running && onStop !== undefined ? (
                  <Button
                    type="button"
                    variant={pendingStop ? "destructive" : "ghost"}
                    size="icon"
                    aria-label={pendingStop ? `Confirm stopping ${commandLabel(process.command, 40)}` : `Stop ${commandLabel(process.command, 40)}`}
                    disabled={isStopping}
                    onClick={() => {
                      // Two steps, per §6.3: the first press asks, the second kills.
                      if (pendingStop) confirmStop(process);
                      else setConfirming(process.id);
                    }}
                  >
                    <CircleStop />
                  </Button>
                ) : null}
              </div>
            </div>
            {expanded ? (
              <div data-testid="process-detail" id={detailId} className="mt-1.5 border-t pt-1.5">
                {process.cwd !== null ? (
                  <p className="text-muted-foreground font-mono text-[10.5px] break-all">{process.cwd}</p>
                ) : null}
                {process.pid !== null ? (
                  // §6.2's pid, when the backend reported one: a terminal session is a real guest
                  // process, and "which one" is what makes the row answerable outside the app.
                  <p data-testid="process-pid" className="text-muted-foreground font-mono text-[10.5px]">
                    PID {process.pid}
                  </p>
                ) : null}
                <p className="text-muted-foreground text-[11px]">{PROCESS_DETAILS_UNAVAILABLE}</p>
                {process.truncated ? (
                  <p className="text-amber-600 dark:text-amber-400 mt-1 text-[11px]">
                    Earlier output was dropped: only the tail of a long run is kept.
                  </p>
                ) : null}
                {process.error !== null ? (
                  <p className="text-destructive mt-1 text-[11px]">{process.error}</p>
                ) : null}
                <pre className="bg-muted/50 mt-1.5 max-h-40 overflow-auto rounded p-1.5 font-mono text-[10.5px] whitespace-pre-wrap">
                  {[process.stdout, process.stderr].filter((part) => part !== "").join("\n") || "(no output)"}
                </pre>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
