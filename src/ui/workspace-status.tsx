/**
 * The workspace's one status indicator: machine state while it is in motion, the app's
 * overall health once it has settled, and every state but the boot spinner opens System
 * Status.
 *
 * It replaces the old boot indicator, which answered only "is the machine up?" — a fact
 * the workspace repeated nowhere else, while the build, the preview and the Netlify check
 * each reported failures only in their own panes. The remediation's rule is one verdict
 * per app: while the machine is booting or failed this component prints exactly what the
 * boot indicator printed (same testids, same live-region roles, same retry control, so the
 * autoboot acceptance evidence stays valid); once it has settled it derives the compact
 * chip from `overallHealth` — the same pure function the System Status page's summary
 * reads — and clicking it navigates to System Status.
 *
 * The settled chip is the *compact* level of detail on purpose: the full list stays in
 * System Status, and nothing here duplicates it (IA remediation §Diagnostics).
 */

import { Loader2, RotateCcw, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { bootIndicator, type BootIndicatorInput } from "@/ui/autoboot";
import { StatusDot, type StatusTone } from "@/ui/components/status-dot";
import { IconButton } from "@/ui/components/icon-button";
import { overallHealth, type OverallHealth } from "@/ui/status-summary";
import { TOUCH_TARGET_HIT_AREA } from "@/ui/touch";
import { cn } from "@/lib/utils";

const HEALTH_TONE: Record<OverallHealth["kind"], StatusTone> = {
  ready: "green",
  starting: "amber",
  attention: "amber",
  failed: "red",
};

/**
 * The verdict's colour, exported for the surfaces that name the health elsewhere (the
 * Tools screen's System Status row): one map, so a chip and a row can never disagree.
 */
export function healthDotTone(kind: OverallHealth["kind"]): StatusTone {
  return HEALTH_TONE[kind];
}

export interface WorkspaceStatusIndicatorProps extends BootIndicatorInput {
  /** The overall verdict, derived once by the caller from the same state. */
  health: OverallHealth;
  /** Open the Settings diagnostics. */
  onOpenStatus: () => void;
  /** Retry the boot after a failure. The same action System Status offers. */
  onRetry: () => void;
}

export function WorkspaceStatusIndicator({
  health,
  onOpenStatus,
  onRetry,
  ...input
}: WorkspaceStatusIndicatorProps): ReactNode {
  const state = bootIndicator(input);

  // While the machine is in motion (or failed) the boot chrome speaks first: it is the
  // state a person is waiting on, and its testids are the autoboot acceptance's contract.
  if (state.kind === "starting") {
    return (
      <span
        role="status"
        data-testid="boot-spinner"
        data-state="starting"
        aria-label={state.label}
        title={state.detail}
        className="text-warning-text inline-flex shrink-0 items-center gap-1.5"
      >
        <Loader2 aria-hidden="true" className="size-3.5 animate-spin" data-testid="boot-spinner-icon" />
        <span aria-hidden="true" className="hidden text-[11px] font-medium sm:inline">
          Starting Linux…
        </span>
      </span>
    );
  }

  if (state.kind === "failed") {
    return (
      <span
        role="alert"
        data-testid="boot-failed"
        data-state="failed"
        className="text-destructive inline-flex min-w-0 shrink-0 items-center gap-1"
      >
        <TriangleAlert aria-hidden="true" className="size-3.5" />
        <span className="hidden text-[11px] font-medium sm:inline">{state.label}</span>
        <span className="sr-only">
          {state.label}: {state.detail}
        </span>
        <span
          className="text-muted-foreground hidden max-w-[14rem] truncate font-mono text-[11px] md:inline"
          title={state.detail}
        >
          {state.detail}
        </span>
        <IconButton
          testId="boot-retry"
          label="Retry starting Linux"
          hint={`Retry starting Linux — ${state.detail}`}
          tone="run"
          onClick={onRetry}
        >
          <RotateCcw aria-hidden="true" />
        </IconButton>
      </span>
    );
  }

  // Settled: the compact overall verdict. A blocked browser (no JSPI, no isolation)
  // derives failed health from the support report, so the chip never paints a green
  // "Ready" over a browser that cannot boot the machine at all.
  const detail =
    state.kind === "blocked"
      ? "This browser cannot boot the Linux environment. Open Settings diagnostics for the requirements."
      : health.detail;

  return (
    <button
      type="button"
      data-testid="workspace-status"
      data-state={health.kind}
      onClick={onOpenStatus}
      // A press opens the one page that explains the verdict; the tooltip and the
      // accessible name say so rather than implying the chip itself is the report.
      aria-label={`System status: ${health.label}. ${detail}`}
      title={`${health.label} — open System Status`}
      // The chip is a primary tap target on a phone — it is the one control that opens
      // Settings diagnostics from the workspace — so it carries the touch floor like every
      // other control: 36 px of ink below `lg` (the dot needs the horizontal padding to
      // reach the 44 px hit width when the label is hidden) and the same invisible
      // margin the icon buttons use. `scripts/mobile-acceptance.ts` measures it.
      className={cn(
        "inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-md px-1 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 hover:bg-muted/60",
        "max-lg:min-h-9 max-lg:px-3.5",
        TOUCH_TARGET_HIT_AREA,
      )}
    >
      <StatusDot testId="workspace-status-dot" tone={HEALTH_TONE[health.kind]} label={detail} />
      <span aria-hidden="true" className="hidden text-[11px] font-medium sm:inline">
        {health.label}
      </span>
    </button>
  );
}
