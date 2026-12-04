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
 *   command the agent ran, still running or finished, with its output tail, plus the terminal's
 *   tracked shell sessions. That is the half of §6 Larpable genuinely knows. A shell *is* tracked
 *   (`ProcessRegistry.track`), so the empty state no longer explains its absence — see
 *   `EMPTY_EXPLANATION`.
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
 *
 * ## The row, and why it is shaped this way
 *
 * Two lines, one column of actions:
 *
 * ```
 * ●  sleep 900 & echo reachable                          ⓘ  ⧉  ⌸  ■
 *    COMMAND · TERMINAL · 12.4 s
 * ```
 *
 * - The **command** is the row's subject, so it is the largest thing in it and it is set in the
 *   code face (`--font-mono`), because that is what it is.
 * - The **meta line** is the house eyebrow role: mono, uppercase, `+0.14em`, muted — kind, source,
 *   and elapsed time. The duration is `tabular-nums`, so a column of them does not jitter as the
 *   digits change.
 * - The **status** is a dot *and* the word: colour is never the only channel
 *   (`components/status-dot.tsx` makes the same trade), and a row whose only status signal were a
 *   green glyph would say nothing to a colour-blind reader or a screen reader.
 * - The **actions** are `IconButton`s with semantic tones (`nav` / `muted` / `stop`), the same
 *   controls the Ports panel's rows use, so two Tight-listed tools do not invent two vocabularies.
 *
 * The earlier version put kind, source, status and duration on one 10 px line above the command
 * with four 32 px icon buttons at a 34 px pitch beside it. Measured in the browser that was 10-11.5
 * px text in a 369 px column with the buttons flush to the edge; the fix is the hierarchy above
 * plus real inset, not a bigger font in the same crush.
 */

import { CircleStop, Copy, FolderOpen, Info } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { ProcessInfo, ProcessSource, ProcessState } from "@/agent/tools/processes";
import { IconButton } from "@/ui/components/icon-button";
import { StatusDot, type StatusTone } from "@/ui/components/status-dot";
import { cn } from "@/lib/utils";

/**
 * §6.2's fields that this backend cannot supply, named rather than silently omitted.
 *
 * §6.2 permits the omission ("only when the backend can reliably provide them") but a user
 * looking for a PID deserves to know why there is not one, so the detail spells it out.
 */
export const PROCESS_DETAILS_UNAVAILABLE =
  "PIDs, ports and resource usage are not reported for agent commands yet.";

/** What the empty list says: what appears here, and what does not. */
export const EMPTY_EXPLANATION =
  "Commands the agent runs and the shells you open appear here. A shell is listed while it is open, and a command stays after it finishes so you can read its output.";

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
 * One state, one table.
 *
 * `stateClasses` and `stateTone` used to be two independent `switch` statements with a comment
 * claiming "the dot and the word cannot disagree — they are two renderings of one switch". They
 * were not: they were two switches, and `tsconfig.json` has no `noImplicitReturns`, so adding a
 * `ProcessState` member would compile while both quietly returned `undefined` at runtime. The table
 * is exhaustive by type now — a new member is a compile error here, and both readers derive from it.
 */
const STATE_LOOK: Record<ProcessState, { tone: StatusTone; text: string }> = {
  running: { tone: "green", text: "text-success-text" },
  exited: { tone: "grey", text: "text-muted-foreground" },
  // Amber, and the text-grade amber: these classes land on 11px words.
  cancelled: { tone: "amber", text: "text-warning-text" },
  failed: { tone: "red", text: "text-destructive-text" },
  // Muted, not alarming: the process did not fail, we simply cannot say what became of it.
  disconnected: { tone: "grey", text: "text-muted-foreground" },
};

/**
 * The colours a state maps to, as class names rather than a tone passed down: the panel is the
 * only place that knows what "Stopped" should look like.
 *
 * The *text-grade* twins (`--success-text` etc.) rather than the indicator hues: these classes land
 * on 11px words, and the indicator hues measure 3.75:1 (success) and 3.16:1 (warning) on the light
 * theme's row ground — under the 4.5:1 normal-size text needs. The twins are 5.98 and 5.86.
 * Measured, not assumed: `scripts/probe-process-contrast.mjs` prints every pair.
 */
export function stateClasses(state: ProcessState): string {
  return STATE_LOOK[state].text;
}

/**
 * The same state as a `StatusDot` tone, so the dot and the word cannot disagree: both read
 * `STATE_LOOK`, so there is one opinion about the record, not two.
 */
export function stateTone(state: ProcessState): StatusTone {
  return STATE_LOOK[state].tone;
}

/**
 * The elapsed time a row shows.
 *
 * A running record's `durationMs` is null (nothing has ended, so the backend has not measured it),
 * so the row derives it from `startedAt`. Derived once at render that number is frozen: a shell
 * opened two minutes ago said "3.2 s" forever. So the panel keeps one clock while anything is
 * running — one timer for the list, not one per row — and drops it when nothing is.
 */
export function elapsedFor(process: ProcessInfo, now: number): string {
  if (process.durationMs !== null) return formatDuration(process.durationMs);
  if (!isRunning(process)) return formatDuration(null);
  return formatDuration(Math.max(0, now - process.startedAt));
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

/**
 * One row's meta line: kind · source.
 *
 * `d-eyebrow`, not `d-readout`: `d-readout` is 10px at `opacity: 0.75` and is used everywhere else
 * on the discovery page as *aria-hidden decoration*; here it carried content a person has to read,
 * at 3.30:1 (light) / 4.23:1 (dark) on the row ground — both under 4.5. `d-eyebrow` is the same
 * voice (mono, uppercase, +0.14em, tabular) at 11px at full opacity, 5.59:1.
 */
function MetaLine({ kind, source }: { kind: ProcessKind; source: ProcessSource }): ReactNode {
  return (
    <span className="d-eyebrow flex min-w-0 items-center gap-1">
      <span data-testid="process-kind" className="shrink-0">
        {processKindLabel(kind)}
      </span>
      <MetaSeparator />
      <span data-testid="process-source" className="shrink-0">
        {processSourceLabel(source)}
      </span>
    </span>
  );
}

/**
 * The one separator glyph, drawn one way.
 *
 * The row used to draw `·` twice for the same job: here at `opacity-50` inside the meta line, and
 * again twelve lines later at `text-muted-foreground/50 text-[10px]`. Both landed near 1.7:1 because
 * the opacity multiplied with the role's own. It is `aria-hidden` decoration, so contrast is not a
 * hard requirement — but "the same glyph, two ways, both barely visible" is not a design.
 */
function MetaSeparator(): ReactNode {
  return (
    <span aria-hidden="true" className="text-muted-foreground/60 shrink-0">
      ·
    </span>
  );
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

  // The list's one clock. Only while a record is running: a settled list has nothing to tick, so
  // it keeps no timer at all (`tests/processes-panel.test.tsx` pins both halves).
  const anyRunning = processes.some(isRunning);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!anyRunning) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anyRunning]);

  if (unavailableReason !== undefined && unavailableReason !== null) {
    return (
      <div data-testid="processes-unavailable" className="flex flex-col items-center gap-1 px-3 py-6 text-center">
        <Info aria-hidden="true" className="text-muted-foreground/60 size-5" />
        <p className="text-[13px] font-medium">Processes are unavailable</p>
        <p className="text-muted-foreground max-w-[40ch] text-[12px] leading-relaxed">{unavailableReason}</p>
      </div>
    );
  }
  if (processes.length === 0) {
    return (
      <div data-testid="processes-empty" className="flex flex-col items-center gap-1 px-3 py-6 text-center">
        <Info aria-hidden="true" className="text-muted-foreground/60 size-5" />
        <p className="text-[13px] font-medium">No processes yet</p>
        <p className="text-muted-foreground max-w-[46ch] text-[12px] leading-relaxed">{EMPTY_EXPLANATION}</p>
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
    <ul data-testid="processes-list" aria-label="Workspace processes" className="flex flex-col gap-1">
      {processes.map((process) => {
        const kind = classifyCommand(process.command);
        const running = isRunning(process);
        const expanded = inspecting === process.id;
        const detailId = `process-detail-${process.id}`;
        const pendingStop = confirming === process.id;
        const isStopping = stopping === process.id;
        const confirmId = `process-stop-confirm-${process.id}`;
        const status = processStatusLabel(process.state, process.exitCode);
        // The full label, not a 40-char truncation: every button's accessible name is built from
        // this, and two commands sharing a 39-char prefix used to produce byte-identical labels on
        // three or four buttons each — indistinguishable to a screen-reader user.
        const subject = commandLabel(process.command);
        return (
          <li
            key={process.id}
            data-testid="process-row"
            data-process={process.id}
            data-status={process.state}
            data-kind={kind}
            className={cn(
              // `transition-colors` on the house curve rather than Tailwind's default 150ms
              // `ease` — `docs/design-language.md` allows no other timing for a hover.
              "rounded-lg border bg-card/40 px-2.5 py-2 transition-colors duration-200 ease-[var(--ease-out-expo)]",
              "hover:bg-accent/40 focus-within:bg-accent/40",
              // The row whose details are open keeps the accent wash, so the disclosure and the
              // panel it discloses read as one object.
              expanded && "bg-accent/50",
              // A confirm step is a mode, and the state is already carried by the red sentence and
              // the armed button. A destructive *card* tint is what the house style forbids, and it
              // bought no signal anyway: `bg-destructive/5` composited to ~1.05:1 and the 50% border
              // to ~2.2:1, under the 3:1 a boundary conveying state needs. The border alone, at full
              // strength, is the one colour that means "this ends something".
              pendingStop && "border-destructive",
            )}
          >
            <div className="flex items-start gap-2">
              {/*
                The status is rendered twice over on purpose: a dot for the glance and the word for
                everyone else. `StatusDot` is `role="img"` with the status as its accessible name, so
                a screen reader reads "Running" from the dot and then again from the word. Wrapping
                the dot in `aria-hidden` keeps the colour cue visual-only while the word beside it
                carries the meaning once — for a sighted screen-reader user and for anyone who cannot
                separate green from amber.
              */}
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex min-w-0 items-baseline gap-1.5">
                  <span aria-hidden="true" className="inline-flex shrink-0 self-center">
                    <StatusDot tone={stateTone(process.state)} label={status} />
                  </span>
                  {/*
                    The command is the row's title: the one line a person scans for. `title` keeps
                    the whole thing reachable when the cell truncates it.
                  */}
                  <p
                    data-testid="process-command"
                    title={process.command}
                    // A laptop truncates to one line and the tooltip carries the rest. A phone has
                    // no hover, so truncating there hides the row's own subject behind four icon
                    // buttons — measured at 390 px, `Shell 1 · shell in /workspace` came back
                    // `truncated: true`. Below `lg` the command wraps instead, and the row grows.
                    className="text-foreground min-w-0 flex-1 font-mono text-[12px] leading-5 break-words lg:truncate"
                  >
                    {commandLabel(process.command)}
                  </p>
                </div>
                {/*
                  `flex-wrap`, and `ml-0` below `lg` on the duration: this line holds four
                  shrink-0 items behind a 16px indent, and at 390px they do not fit. Without
                  wrapping, `MetaLine` shrank (it has no `shrink-0`) while its own children kept
                  theirs, so "Terminal" overflowed its box and painted over "Running" — measured
                  as a 45x16px intersection by `scripts/probe-row-overlap.mjs`. Wrapping moves the
                  overflow to a second line, and the row grows (it is `items-start`).
                */}
                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 pl-4">
                  <MetaLine kind={kind} source={process.source} />
                  <MetaSeparator />
                  <span
                    data-testid="process-status"
                    // `tabular-nums`: the word can carry an exit code (`Exited 0` / `Exited 1`), and a column
                    // of statuses should not shuffle horizontally between rows.
                    className={cn(
                      "shrink-0 text-[11px] leading-4 font-medium tabular-nums",
                      stateClasses(process.state),
                    )}
                  >
                    {status}
                  </span>
                  <span
                    data-testid="process-duration"
                    // `ml-auto` right-aligns the clock on a laptop; on a phone it has wrapped to
                    // its own line, where being pushed to the right edge only looks like a mistake.
                    className="text-muted-foreground ml-auto shrink-0 font-mono text-[11px] leading-4 tabular-nums max-lg:ml-0"
                  >
                    {elapsedFor(process, now)}
                  </span>
                </div>
              </div>
              {/*
                Four actions at a 2 px pitch (`gap-0.5`), with `-mr-1` pulling the last button's own
                padding back to the card's, so the icons sit optically on the edge instead of a
                thumb's width inside it. Measured before: four 32 px buttons at a 34 px pitch, flush
                to the row edge, which read as one cluster rather than four separate controls. A
                first attempt at this fix still had no gap at all — `span: 128` for 4 x 32 px on a
                1500 px window — so the gap is measured, not assumed.
              */}
              <div className="-mr-1 flex shrink-0 items-center gap-0.5">
                <IconButton
                  testId="process-details-toggle"
                  label={expanded ? `Hide details for ${subject}` : `Show details for ${subject}`}
                  hint={expanded ? "Hide details" : "Show details"}
                  tone="nav"
                  aria-expanded={expanded}
                  // Unconditional, like `ports-panel.tsx`: `aria-controls` may name an element
                  // that is not rendered yet, and dropping it when closed means the relationship
                  // disappears exactly when a screen-reader user needs to know it exists.
                  aria-controls={detailId}
                  className={cn(expanded && "bg-accent text-foreground")}
                  onClick={() => {
                    setInspecting((current) => (current === process.id ? null : process.id));
                    // Leaving the row leaves the confirm step too: a mode the user has navigated
                    // away from must not still be armed when they come back.
                    setConfirming(null);
                  }}
                >
                  <Info aria-hidden="true" />
                </IconButton>
                {onCopyCommand !== undefined ? (
                  <IconButton
                    testId="process-copy"
                    label={`Copy the command for ${subject}`}
                    hint="Copy command"
                    tone="muted"
                    onClick={() => onCopyCommand(process.command)}
                  >
                    <Copy aria-hidden="true" />
                  </IconButton>
                ) : null}
                {onOpenCwd !== undefined && process.cwd !== null ? (
                  <IconButton
                    testId="process-open-cwd"
                    label={`Open the working directory for ${subject}`}
                    hint={process.cwd}
                    tone="muted"
                    onClick={() => onOpenCwd(process.cwd as string)}
                  >
                    <FolderOpen aria-hidden="true" />
                  </IconButton>
                ) : null}
                {running && onStop !== undefined ? (
                  <IconButton
                    testId="process-stop"
                    // The name stays "Stop" through the confirm step, because the sentence below
                    // tells the user to "press Stop again" — naming it "Confirm stopping …" made
                    // the instruction point at a control that no longer existed (and the sentence
                    // is a `role="status"`, so the rename was announced twice). The confirmation is
                    // carried by `aria-describedby` instead.
                    label={`Stop ${subject}`}
                    hint={pendingStop ? "Press again to stop it" : "Stop this process"}
                    {...(pendingStop ? { "aria-describedby": confirmId } : {})}
                    // A confirm step is the one moment the control may shout; until then Stop is
                    // one of four equal actions and paints like the rest. `hover:text-destructive-
                    // foreground` is not optional: the tone's own `hover:text-destructive` does not
                    // conflict with `text-destructive-foreground` in twMerge (different variant
                    // groups), so without it the icon hovered into 1.19:1 on its own fill.
                    tone="stop"
                    className={cn(
                      pendingStop &&
                        "bg-destructive text-destructive-foreground hover:bg-destructive/90 hover:text-destructive-foreground",
                    )}
                    disabled={isStopping}
                    onClick={() => {
                      // Two steps, per §6.3: the first press asks, the second kills.
                      if (pendingStop) confirmStop(process);
                      else setConfirming(process.id);
                    }}
                  >
                    <CircleStop aria-hidden="true" />
                  </IconButton>
                ) : null}
              </div>
            </div>
            {pendingStop ? (
              // The confirm is spoken, not just coloured: the button's own tooltip cannot carry a
              // sentence, and a second press that ends a process deserves one.
              <p
                data-testid="process-stop-confirm"
                id={confirmId}
                role="status"
                className="text-destructive-text mt-1.5 pl-4 text-[11.5px] leading-relaxed"
              >
                Press Stop again to end <span className="font-mono">{subject}</span>. Its output so
                far is kept.
              </p>
            ) : null}
            {expanded ? (
              <div
                data-testid="process-detail"
                id={detailId}
                className="border-border/60 mt-2 border-t pt-2 pl-4 text-[11.5px] leading-relaxed"
              >
                {/*
                  A definition list, like the Ports panel's detail: label column, value column, so
                  two facts never run into one sentence.
                */}
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5">
                  <dt className="text-muted-foreground">Kind</dt>
                  <dd data-testid="process-detail-kind">
                    {processKindLabel(kind)} · {processSourceLabel(process.source)}
                  </dd>
                  <dt className="text-muted-foreground">State</dt>
                  <dd className={stateClasses(process.state)}>{status}</dd>
                  <dt className="text-muted-foreground">Elapsed</dt>
                  <dd className="font-mono tabular-nums">{elapsedFor(process, now)}</dd>
                  {process.cwd !== null ? (
                    <>
                      <dt className="text-muted-foreground">Directory</dt>
                      <dd className="break-all font-mono">{process.cwd}</dd>
                    </>
                  ) : null}
                  {process.pid !== null ? (
                    <>
                      <dt className="text-muted-foreground">PID</dt>
                      {/* §6.2's pid, when the backend reported one: a terminal session is a real
                          guest process, and "which one" is what makes the row answerable outside
                          the app. */}
                      <dd data-testid="process-pid" className="font-mono tabular-nums">
                        {process.pid}
                      </dd>
                    </>
                  ) : null}
                </dl>
                <p className="text-muted-foreground mt-1 text-[11px]">{PROCESS_DETAILS_UNAVAILABLE}</p>
                {process.truncated ? (
                  <p className="text-warning-text mt-1 text-[11px]">
                    Earlier output was dropped: only the tail of a long run is kept.
                  </p>
                ) : null}
                {process.error !== null ? (
                  <p className="text-destructive-text mt-1 text-[11px]">{process.error}</p>
                ) : null}
                <pre className="bg-muted/40 mt-1.5 max-h-40 overflow-auto rounded-md p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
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
