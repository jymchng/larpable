/**
 * The Tools screen: the launcher the fourth bottom-bar slot opens.
 *
 * Tools is where the workspace's secondary capabilities live — the ones a session needs
 * in bursts rather than continuously. v0.3 made this stage "inspector + build panel,
 * stacked", which worked but answered "where is everything?" with a wall; a phone user
 * opening Tools wants to *choose* something, and a list of named choices is faster to
 * scan than two panels to scroll past.
 *
 * So the stage has two views, and the menu is the front one:
 *
 * - **menu** — this launcher. Each row names a tool, says in one line what it is, and
 *   carries the one fact that makes the choice easy (the change count, the build's own
 *   verdict).
 * - **inspector / build** — the row's destination. These are the *same mounted panes*
 *   the desktop uses (the inspector column, the bottom panel), shown by the stylesheet
 *   for the stage's duration — no re-mount, no lost scroll position, no second home for
 *   the facts — plus a one-row back bar, because a launcher that swallows its own exit
 *   is a trap.
 *
 * Terminal is a row that navigates to the terminal stage rather than rendering the
 * terminal here: the element cannot move between DOM parents (a live pty tears down),
 * and a launcher row is honest about being a door.
 *
 * The Tools menu lists the workspace's secondary capabilities — Terminal, Changes and
 * Build output. Machine diagnostics live in Settings.
 */

import { Boxes, ChevronLeft, Hammer, ListChecks, Network, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";

import { TOUCH_TARGET_BLOCK } from "@/ui/touch";
import { cn } from "@/lib/utils";

/** What a row's trailing fact can say. The words are the facts' own, not invented ones. */
export interface ToolsMenuProps {
  /** Number of file changes the run has produced (the Changes row's count). */
  changeCount: number;
  /**
   * The build's verdict word, from the build status the caller derives — shown as the
   * Build output row's trailing readout. Null before the first build.
   */
  buildLabel: string | null;
  onTerminal: () => void;
  onChanges: () => void;
  onBuild: () => void;
  /** Ports (PRD 07 §4.5): opens the Preview stage's Ports panel. Absent hides the row. */
  onPorts?: () => void;
  /**
   * Processes (PRD 08 §6): opens the process manager. Absent hides the row.
   *
   * `runningCount` is the trailing fact, and only while it is worth saying: a run that has started
   * nothing (or finished everything) shows the row without a count rather than "0 running".
   */
  onProcesses?: () => void;
  runningCount?: number;
  className?: string;
}

export function ToolsMenu({
  changeCount,
  buildLabel,
  onTerminal,
  onChanges,
  onBuild,
  onPorts,
  onProcesses,
  runningCount,
  className,
}: ToolsMenuProps): ReactNode {
  return (
    <div
      data-testid="tools-menu"
      className={cn("mx-auto flex w-full max-w-md min-h-0 flex-1 flex-col gap-1 px-2 py-2", className)}
    >
      <h2 className="d-eyebrow px-1 pb-0.5">Tools</h2>
      <ToolRow
        testId="tools-terminal"
        icon={SquareTerminal}
        label="Terminal"
        detail="A shell inside the Linux guest"
        onClick={onTerminal}
      />
      <ToolRow
        testId="tools-changes"
        icon={ListChecks}
        label="Changes"
        detail="Files the agent created, edited or deleted"
        trailing={
          changeCount > 0 ? (
            <span data-testid="tools-change-count" className="font-mono text-[11px] text-muted-foreground">
              {String(changeCount)}
            </span>
          ) : null
        }
        onClick={onChanges}
      />
      <ToolRow
        testId="tools-build"
        icon={Hammer}
        label="Build output"
        detail="Status, history and the log of the last build"
        trailing={
          buildLabel !== null ? (
            <span data-testid="tools-build-label" className="font-mono text-[11px] text-muted-foreground">
              {buildLabel}
            </span>
          ) : null
        }
        onClick={onBuild}
      />
      {onPorts !== undefined ? (
        <ToolRow
          testId="tools-ports"
          icon={Network}
          label="Ports"
          detail="Servers listening in the workspace — open one in the browser"
          onClick={onPorts}
        />
      ) : null}
      {onProcesses !== undefined ? (
        <ToolRow
          testId="tools-processes"
          icon={Boxes}
          label="Processes"
          detail="Commands running in the guest, and what they printed"
          trailing={
            runningCount !== undefined && runningCount > 0 ? (
              <span data-testid="tools-processes-count" className="font-mono text-[11px] text-muted-foreground">
                {String(runningCount)}
              </span>
            ) : null
          }
          onClick={onProcesses}
        />
      ) : null}
    </div>
  );
}

function ToolRow({
  icon: Icon,
  label,
  detail,
  trailing,
  onClick,
  testId,
}: {
  icon: typeof SquareTerminal;
  label: string;
  detail: string;
  trailing?: ReactNode;
  onClick: () => void;
  testId: string;
}): ReactNode {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={cn(
        TOUCH_TARGET_BLOCK,
        "group flex min-h-14 w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 hover:bg-accent/60",
      )}
    >
      <Icon aria-hidden="true" className="text-muted-foreground group-hover:text-primary size-4.5 shrink-0 transition-colors" />
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px] font-medium leading-tight">{label}</span>
        <span className="text-muted-foreground block truncate text-[11.5px] leading-tight">{detail}</span>
      </span>
      {trailing}
    </button>
  );
}

/**
 * The back bar the inspector/build views show on the Tools stage: one row, one verb.
 * Desktop never sees it — it is rendered inside the stage's views, which the stylesheet
 * only reveals below the laptop breakpoint.
 */
export function ToolsBackBar({ onBack }: { onBack: () => void }): ReactNode {
  return (
    <div className="hidden items-center border-b px-1 py-0.5 max-lg:flex">
      <button
        type="button"
        data-testid="tools-back"
        onClick={onBack}
        className={cn(
          TOUCH_TARGET_BLOCK,
          "text-muted-foreground flex min-h-9 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 hover:bg-accent/60 hover:text-foreground",
        )}
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        Tools
      </button>
    </div>
  );
}
