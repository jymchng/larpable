/**
 * System Status: the one canonical destination for "is everything working?".
 *
 * The arrangement this replaces had the answer in four places — the debug popover, the
 * inspector's Environment tab, the inspector's Diagnostics tab and the bottom panel's
 * Diagnostics tab — each rendering the same `StatusFacts` list, and the Settings page
 * adding machine facts that are not settings. The remediation (IA §Diagnostics, §System
 * Status) gives the answer one owner:
 *
 * - **Status facts** are rendered once, here, from `status-bar.ts`'s derivation — the
 *   same pure function every other consumer reads, so no copy can drift.
 * - **Environment operations** (boot, self-test, shutdown, retry) live here, in the
 *   `EnvironmentPanel` body they already own. This page is their only home; the debug
 *   popover and the Settings page no longer render them.
 * - **Browser requirements** live here: the verdict, the count, and the probe's own
 *   problem list when something is missing.
 * - **The Linux image** line lives here, next to the machine it describes.
 *
 * The workspace keeps only a compact indicator (the header chip) that navigates here;
 * the debug popover keeps a summary and a link. Nothing else repeats the list.
 *
 * Sections are native `<details>` elements: collapsible without script, keyboard-operable
 * for free, and honest about being summaries rather than dialogs.
 */

import { ChevronDown, Cog } from "lucide-react";
import type { ReactNode } from "react";

import { statusLabel, type EnvironmentSnapshot } from "@/env/status";
import type { DistroSummary } from "@/env/distro";
import type { SelfTestResult } from "@/env/self-test";
import type { HandsetFacts } from "@/ui/mobile";
import type { SupportReport } from "@/env/support";
import { Badge } from "@/ui/components/badge";
import { Button } from "@/ui/components/button";
import { EnvironmentPanel } from "@/ui/environment-panel";
import { StatusFacts } from "@/ui/status-bar-view";
import type { StatusInput } from "@/ui/status-bar";
import { overallHealth, type OverallHealth } from "@/ui/status-summary";
import { cn } from "@/lib/utils";

const HEALTH_VARIANT = {
  ready: "success",
  starting: "warning",
  attention: "warning",
  failed: "destructive",
} as const;

export interface SystemStatusProps {
  /** The overall verdict, derived once by the caller from the same state this page shows. */
  health: OverallHealth;
  /** The environment sentence ("Linux: Ready | Distro: …"), the summary's second line. */
  environmentSummary: string;
  support: SupportReport;
  environment: EnvironmentSnapshot;
  distro: DistroSummary;
  /** The canonical status facts list — the only place it renders. */
  statusInput: StatusInput;
  /** The machine's operations, passed straight to the environment body. */
  stage: string | null;
  busy: boolean;
  selfTest: SelfTestResult | null;
  selfTestBusy: boolean;
  bootDurationMs: number | null;
  error: string | null;
  handset?: HandsetFacts;
  onBoot: () => void;
  onSelfTest: () => void;
  onShutdown: () => void;
  /** Deep link into Settings, for the "configure" half of a diagnostic answer. */
  onOpenSettings: () => void;
  version: string;
  className?: string;
}

export function SystemStatusPage({
  health,
  environmentSummary,
  support,
  environment,
  distro,
  statusInput,
  stage,
  busy,
  selfTest,
  selfTestBusy,
  bootDurationMs,
  error,
  handset,
  onBoot,
  onSelfTest,
  onShutdown,
  onOpenSettings,
  version,
  className,
}: SystemStatusProps): ReactNode {
  const passed = [
    support.probe.jspi,
    support.probe.crossOriginIsolated,
    support.probe.sharedArrayBuffer,
  ].filter(Boolean).length;

  return (
    <div
      data-testid="system-status-page"
      aria-label="System status"
      className={cn("min-h-0 flex-1 overflow-y-auto", className)}
    >
      <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-8">
        <h1 className="d-display text-foreground mb-1 text-[1.55rem]">System Status</h1>
        <p className="text-muted-foreground mb-6 text-[12.5px]">
          One page for the machine, the build, the preview and the browser they run in.
        </p>

        {/* The overall verdict: the same derivation the workspace's compact chip reads.
            Never calculated from a timer — every input here is a controller's own state. */}
        <section
          data-testid="status-summary"
          aria-label="Overall status"
          className="bg-card mb-4 rounded-xl border p-3"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge data-testid="status-summary-badge" variant={HEALTH_VARIANT[health.kind]}>
              {health.label}
            </Badge>
            <span className="text-[12.5px] font-medium">{health.detail}</span>
          </div>
          <p
            data-testid="status-summary-environment"
            className="text-muted-foreground mt-2 font-mono text-[11px] break-words"
          >
            {environmentSummary}
          </p>
        </section>

        {/* The canonical facts list. One render in the whole app. */}
        <StatusSection
          title="Status facts"
          testId="status-section-facts"
          defaultOpen
        >
          <StatusFacts input={statusInput} className="text-[12px]" />
        </StatusSection>

        <StatusSection title="Browser" testId="status-section-browser">
          <p data-testid="status-browser-verdict" className="text-[12.5px]">
            {support.ok
              ? `Kernel can boot: all three requirements are met (${String(passed)}/3).`
              : "This browser cannot boot the kernel."}
            {support.simulated ? " (simulated probe)" : ""}
          </p>
          {support.problems.length > 0 ? (
            <ul data-testid="status-browser-problems" className="text-muted-foreground mt-1.5 space-y-1 text-[11.5px]">
              {support.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          ) : null}
        </StatusSection>

        <StatusSection title="Linux environment" testId="status-section-environment">
          <div className="flex flex-wrap items-center gap-1">
            <Badge data-testid="status-machine-state" variant="outline" className="font-mono text-[10px]">
              {statusLabel(environment.status)}
            </Badge>
            {environment.distro !== null ? (
              <Badge data-testid="status-machine-distro" variant="outline" className="font-mono text-[10px]">
                {environment.distro}
              </Badge>
            ) : null}
            {bootDurationMs !== null ? (
              <Badge variant="outline" className="font-mono text-[10px]">
                booted in {(bootDurationMs / 1000).toFixed(1)} s
              </Badge>
            ) : null}
          </div>
          <p data-testid="status-image-line" className="text-muted-foreground mt-1.5 text-[11.5px]">
            Linux image: <span className="font-mono">{distro.head}</span> — {distro.detail}
          </p>
          {/* The machine's operations — boot, self-test, shutdown, retry — have exactly one
              home, and it is here. The compact body drops the card's framing but keeps every
              control, badge, boot stage, error and self-test report. */}
          <div className="mt-2">
            <EnvironmentPanel
              support={support}
              snapshot={environment}
              stage={stage}
              busy={busy}
              selfTest={selfTest}
              selfTestBusy={selfTestBusy}
              bootDurationMs={bootDurationMs}
              error={error}
              handset={handset}
              compact
              onBoot={onBoot}
              onSelfTest={onSelfTest}
              onShutdown={onShutdown}
            />
          </div>
        </StatusSection>

        <div className="text-muted-foreground mt-6 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
          <Button
            variant="ghost"
            size="sm"
            data-testid="status-open-settings"
            onClick={onOpenSettings}
            className="text-[12px]"
          >
            <Cog aria-hidden="true" className="size-3.5" />
            Configure providers and preview in Settings
          </Button>
          <span data-testid="status-version" className="font-mono">
            v{version}
          </span>
        </div>
      </div>
    </div>
  );
}

/** A collapsible section: one native `<details>`, so the disclosure needs no script. */
function StatusSection({
  title,
  testId,
  defaultOpen = false,
  children,
}: {
  title: string;
  testId: string;
  defaultOpen?: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <details data-testid={testId} open={defaultOpen} className="bg-card mb-2.5 rounded-xl border">
      <summary className="flex cursor-pointer select-none items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-[12px] font-semibold uppercase tracking-[0.1em] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown aria-hidden="true" className="text-muted-foreground size-3.5" />
      </summary>
      <div className="border-t px-3 pb-3 pt-2.5">{children}</div>
    </details>
  );
}
