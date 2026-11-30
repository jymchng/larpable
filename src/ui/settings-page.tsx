/**
 * The settings page (UI PRD §13).
 *
 * The provider and preview settings already existed as a popover body
 * (`settings-panel.tsx`); the redesign's job is a *unified experience*, so this page
 * keeps those exact bodies — the same components, the same testids, the same notes — and
 * adds the categories the popover had no room for:
 *
 * - **General**: theme, the default workspace layout, the sidebar.
 * - **AI providers / Preview**: the existing panels, unchanged.
 * - **Environment**: the machine's boot card and its facts, moved from the debug popover
 *   into the one place a person configuring the app expects them.
 * - **Advanced**: version, the honest list of what is *not* configurable, and the
 *   security note §13.3 requires — the preview's localStorage/origin limitation is stated
 *   as still open, because this UI did not change the architecture behind it.
 *
 * Sections are native `<section>`s with headings, navigable as landmarks; nothing here is
 * a dialog, so a screen reader's heading list works as the page's own table of contents.
 */

import { Cpu, Layers, MonitorPlay, Server, ShieldCheck, SlidersHorizontal } from "lucide-react";
import type { ReactNode } from "react";

import type { SupportReport } from "@/env/support";
import type { EnvironmentSnapshot } from "@/env/status";
import { describeEnvironment } from "@/env/status";
import type { DistroSummary } from "@/env/distro";
import { SettingsPanel, PreviewSettingsFields, type PreviewFields } from "@/ui/settings-panel";
import type { LlmSettings } from "@/llm/settings";
import type { ThemeKind, WorkspacePresetKind } from "@/ui/preferences";
import { presetLabel, WORKSPACE_PRESETS } from "@/ui/workspace-presets";
import { cn } from "@/lib/utils";

export interface SettingsPageProps {
  settings: LlmSettings;
  onSettingsChange: (settings: LlmSettings) => void;
  /** The preview's two settings; absent when there is no machine to point at. */
  preview?: PreviewFields;
  theme: ThemeKind;
  onThemeChange: (theme: ThemeKind) => void;
  preset: WorkspacePresetKind;
  onPresetChange: (preset: WorkspacePresetKind) => void;
  /** The environment body (the boot card, compact) and its one-line summary. */
  environmentBody?: ReactNode;
  environmentSummary?: string | null;
  support?: SupportReport | null;
  distro?: DistroSummary | null;
  bootDurationMs?: number | null;
  version: string;
  className?: string;
}

export function SettingsPage({
  settings,
  onSettingsChange,
  preview,
  theme,
  onThemeChange,
  preset,
  onPresetChange,
  environmentBody,
  environmentSummary = null,
  support = null,
  distro = null,
  bootDurationMs = null,
  version,
  className,
}: SettingsPageProps): ReactNode {
  return (
    <div
      data-testid="settings-page"
      className={cn("min-h-0 flex-1 overflow-y-auto", className)}
      aria-label="Settings"
    >
      <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-8">
        <h1 className="mb-1 text-xl font-semibold tracking-tight">Settings</h1>
        <p className="text-muted-foreground mb-6 text-[12.5px]">
          Preferences are kept in this browser. Nothing here is sent anywhere except where a
          section says so in its own words.
        </p>

        <SettingsSection
          title="General"
          icon={<SlidersHorizontal aria-hidden="true" />}
          testId="settings-section-general"
        >
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground w-24 text-[11.5px]">Theme</span>
              {(["dark", "light"] as const).map((candidate) => (
                <button
                  key={candidate}
                  type="button"
                  data-testid={`settings-theme-${candidate}`}
                  aria-pressed={theme === candidate}
                  onClick={() => onThemeChange(candidate)}
                  className={cn(
                    "min-h-8 rounded-md border px-3 text-[12px] font-medium capitalize outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                    theme === candidate
                      ? "border-primary bg-primary/10 text-foreground"
                      : "text-muted-foreground border-border hover:bg-muted/60",
                  )}
                >
                  {candidate}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground w-24 text-[11.5px]">Layout</span>
              {WORKSPACE_PRESETS.map((candidate) => (
                <button
                  key={candidate.kind}
                  type="button"
                  data-testid={`settings-preset-${candidate.kind}`}
                  aria-pressed={preset === candidate.kind}
                  title={candidate.description}
                  onClick={() => onPresetChange(candidate.kind)}
                  className={cn(
                    "min-h-8 rounded-md border px-3 text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                    preset === candidate.kind
                      ? "border-primary bg-primary/10 text-foreground"
                      : "text-muted-foreground border-border hover:bg-muted/60",
                  )}
                >
                  {presetLabel(candidate.kind)}
                </button>
              ))}
            </div>
            <p className="text-muted-foreground text-[11.5px]">
              The layout applies to the workspace: {presetLabel(preset)} —{" "}
              {WORKSPACE_PRESETS.find((candidate) => candidate.kind === preset)?.description}
            </p>
          </div>
        </SettingsSection>

        <SettingsSection
          title="AI provider"
          icon={<Cpu aria-hidden="true" />}
          testId="settings-section-provider"
        >
          <SettingsPanel settings={settings} onChange={onSettingsChange} problem={null} />
        </SettingsSection>

        {preview !== undefined ? (
          <SettingsSection
            title="Preview"
            icon={<MonitorPlay aria-hidden="true" />}
            testId="settings-section-preview"
          >
            <div className="border-t-0 pt-0">
              <PreviewSettingsFields preview={preview} />
            </div>
          </SettingsSection>
        ) : null}

        <SettingsSection
          title="Environment"
          icon={<Server aria-hidden="true" />}
          testId="settings-section-environment"
        >
          {environmentSummary !== null ? (
            <p data-testid="settings-environment-summary" className="mb-2 font-mono text-[11.5px]">
              {environmentSummary}
            </p>
          ) : null}
          {support !== null ? (
            <p data-testid="settings-support-line" className="text-muted-foreground mb-2 text-[11.5px]">
              {support.ok
                ? "This browser can boot the kernel: all three requirements are met."
                : "This browser is missing at least one requirement — the details are on the workspace's diagnostics view."}
            </p>
          ) : null}
          {distro !== null ? (
            <p className="text-muted-foreground mb-2 text-[11.5px]">
              Linux image: <span className="font-mono">{distro.head}</span> — {distro.detail}
            </p>
          ) : null}
          {bootDurationMs !== null ? (
            <p className="text-muted-foreground mb-2 text-[11.5px]">
              Last boot took <span className="font-mono">{(bootDurationMs / 1000).toFixed(1)} s</span>.
            </p>
          ) : null}
          {environmentBody !== undefined ? environmentBody : (
            <p className="text-muted-foreground text-[11.5px]">
              The machine is not running, so there is nothing to configure or show here yet.
            </p>
          )}
        </SettingsSection>

        <SettingsSection
          title="Advanced"
          icon={<Layers aria-hidden="true" />}
          testId="settings-section-advanced"
        >
          <p className="text-muted-foreground text-[11.5px]">
            Version <span className="font-mono">v{version}</span>. Everything else the app does —
            the workspace's path rules, the preview sandbox, the terminal — follows the
            architecture's own rules and is not a preference.
          </p>
          <p
            data-testid="settings-security-note"
            className="text-muted-foreground mt-2 flex items-start gap-1.5 text-[11.5px]"
          >
            <ShieldCheck aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span>
              Known limitation, still open: the preview shares this page's origin, so data the
              preview stores in localStorage is readable here. Do not put secrets in a site you
              preview inside Larpable. See <span className="font-mono">docs/security.md</span>.
            </span>
          </p>
        </SettingsSection>
      </div>
    </div>
  );
}

function SettingsSection({
  title,
  icon,
  testId,
  children,
}: {
  title: string;
  icon?: ReactNode;
  testId: string;
  children: ReactNode;
}): ReactNode {
  return (
    <section data-testid={testId} className="mb-6">
      <h2 className="text-muted-foreground mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.1em] uppercase">
        {icon}
        {title}
      </h2>
      <div className="bg-card rounded-xl border p-3">{children}</div>
    </section>
  );
}
