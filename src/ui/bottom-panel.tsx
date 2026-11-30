/**
 * The workspace bottom panel: Build output and Diagnostics (UI PRD §10).
 *
 * The PRD's bottom panel is the workspace's technical view. The terminal is deliberately
 * *not* relocated into it: the terminal already lives attached to the chat pane, tested
 * and working, and moving a live pty session between DOM parents would tear it down on
 * every layout change. So this panel carries the two views that had no dedicated home —
 * the build's own record (§10.3) and the environment's facts (§10.4) — while the terminal
 * keeps its existing integration (the deviation is documented in `docs/ui-redesign.md`).
 *
 * The build view shows only what the build manager's own record carries: command, output
 * directory, duration, id, and the failure sentence when there is one. Nothing is inferred
 * from logs, and no state is displayed that the manager did not report.
 */

import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import type { BuildResult } from "@/build/manager";
import { IconButton } from "@/ui/components/icon-button";
import type { BuildStatus } from "@/ui/build-state";
import { cn } from "@/lib/utils";

export type BottomPanelTab = "build" | "diagnostics";

export const BOTTOM_PANEL_TABS: readonly { kind: BottomPanelTab; label: string }[] = [
  { kind: "build", label: "Build" },
  { kind: "diagnostics", label: "Diagnostics" },
];

export interface BottomPanelProps {
  tab: BottomPanelTab;
  onTabChange: (tab: BottomPanelTab) => void;
  build: ReactNode;
  diagnostics: ReactNode;
  onCollapse?: () => void;
  className?: string;
}

export function BottomPanel({ tab, onTabChange, build, diagnostics, onCollapse, className }: BottomPanelProps): ReactNode {
  const active = BOTTOM_PANEL_TABS.find((entry) => entry.kind === tab) ?? BOTTOM_PANEL_TABS[0]!;

  return (
    <section
      data-testid="bottom-panel"
      aria-label="Build output and diagnostics"
      className={cn("border-t", className)}
    >
      <div className="flex items-center gap-0.5 border-b px-1 py-1">
        <div role="tablist" aria-label="Bottom panel views" className="flex min-w-0 flex-1 items-center gap-0.5">
          {BOTTOM_PANEL_TABS.map((entry) => {
            const selected = entry.kind === tab;
            return (
              <button
                key={entry.kind}
                type="button"
                role="tab"
                id={`bottom-tab-${entry.kind}`}
                aria-selected={selected}
                aria-controls={`bottom-panel-body-${entry.kind}`}
                data-testid={`bottom-tab-${entry.kind}`}
                onClick={() => onTabChange(entry.kind)}
                className={cn(
                  "min-h-7 rounded-md px-2 text-[11.5px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  selected
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {entry.label}
              </button>
            );
          })}
        </div>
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
        role="tabpanel"
        id={`bottom-panel-body-${active.kind}`}
        aria-labelledby={`bottom-tab-${active.kind}`}
        data-testid={`bottom-body-${active.kind}`}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto p-1.5"
      >
        {active.kind === "build" ? build : diagnostics}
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
}

export function BuildOutputView({ status, lastSuccessful, packageManager }: BuildOutputViewProps): ReactNode {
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

  return (
    <dl data-testid="build-output" className="space-y-1 px-1">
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
  );
}

/** "42 s" / "3.1 min" — the transcript's own convention, one owner of the wording. */
function formatDuration(durationMs: number): string {
  if (durationMs < 1000) return `${String(durationMs)} ms`;
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)} s`;
  return `${(durationMs / 60_000).toFixed(1)} min`;
}
