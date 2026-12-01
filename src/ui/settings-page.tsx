/**
 * The settings page: the one canonical settings experience (IA remediation §Settings).
 *
 * The provider and preview settings already existed as a popover body
 * (`settings-panel.tsx`); the redesign's job is a *unified experience*, so this page
 * keeps those exact bodies — the same components, the same testids, the same notes — and
 * organises the page into the four sections the remediation names:
 *
 * - **General**: theme, the default workspace layout.
 * - **AI**: the provider panel, unchanged.
 * - **Preview**: the preview fields, unchanged.
 * - **Advanced**: version, the honest list of what is *not* configurable, and the
 *   security note — the preview's localStorage/origin limitation is stated as still open,
 *   because this UI did not change the architecture behind it.
 *
 * What moved out: the machine's boot card and its facts. Machine health is not a
 * preference — it is a fact with its own destination (System Status, linked below), and a
 * copy of the environment card in Settings was one more place the answer lived.
 *
 * Sections are addressable: the workspace cog and the command palette link to
 * `?surface=settings&section=ai` and friends, and each section carries the matching DOM id
 * so a deep link can name its target. Nothing here is a dialog, so a screen reader's
 * heading list works as the page's own table of contents.
 */

import { Activity, Cpu, Layers, MonitorPlay, ShieldCheck, SlidersHorizontal, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/ui/components/button";
import { StatusDot, type StatusTone } from "@/ui/components/status-dot";
import type { EnvironmentSnapshot } from "@/env/status";
import { describeEnvironment } from "@/env/status";
import type { SupportReport } from "@/env/support";
import { SettingsPanel, PreviewSettingsFields, type PreviewFields } from "@/ui/settings-panel";
import type { LlmSettings } from "@/llm/settings";
import type { ThemeKind, WorkspacePresetKind } from "@/ui/preferences";
import type { SettingsSection } from "@/ui/surface";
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
  /** The section a deep link asked for; it gets the visible focus ring as an arrival cue.
   *  Null (the default) means the user navigated here normally, so nothing is highlighted. */
  section?: SettingsSection | null;
  /** Open the canonical System Status surface (the machine-facts destination). */
  onOpenSystemStatus?: () => void;
  version: string;
  /** Optional browser environment diagnostics. */
  environment?: EnvironmentSnapshot;
  support?: SupportReport;
  className?: string;
}

/** The DOM id each section carries, so `#section=…` deep links have a target to name. */
export const SETTINGS_SECTION_ID: Record<SettingsSection, string> = {
  general: "settings-section-general",
  ai: "settings-section-ai",
  preview: "settings-section-preview",
  advanced: "settings-section-advanced",
};

export function SettingsPage({
  settings,
  onSettingsChange,
  preview,
  theme,
  onThemeChange,
  preset,
  onPresetChange,
  section = null,
  onOpenSystemStatus,
  version,
  environment,
  support,
  className,
}: SettingsPageProps): ReactNode {
  return (
    <div
      data-testid="settings-page"
      className={cn("min-h-0 flex-1 overflow-y-auto", className)}
      aria-label="Settings"
    >
      <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-8">
        <h1 className="d-display text-foreground mb-1 text-[1.55rem]">Settings</h1>
        <p className="text-muted-foreground mb-6 text-[12.5px]">
          Preferences are kept in this browser. Nothing here is sent anywhere except where a
          section says so in its own words.
        </p>

        <SettingsSection
          title="General"
          icon={<SlidersHorizontal aria-hidden="true" />}
          testId="settings-section-general"
          sectionId={SETTINGS_SECTION_ID.general}
          highlighted={section === "general"}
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
          title="AI"
          icon={<Cpu aria-hidden="true" />}
          testId="settings-section-provider"
          sectionId={SETTINGS_SECTION_ID.ai}
          highlighted={section === "ai"}
        >
          <SettingsPanel settings={settings} onChange={onSettingsChange} problem={null} />
        </SettingsSection>

        {preview !== undefined ? (
          <SettingsSection
            title="Preview"
            icon={<MonitorPlay aria-hidden="true" />}
            testId="settings-section-preview"
            sectionId={SETTINGS_SECTION_ID.preview}
            highlighted={section === "preview"}
          >
            <div className="border-t-0 pt-0">
              <PreviewSettingsFields preview={preview} />
            </div>
          </SettingsSection>
        ) : null}

        {environment !== undefined && support !== undefined ? (
          <SettingsSection title="Diagnostics" icon={<Activity aria-hidden="true" />} testId="settings-section-diagnostics" sectionId="settings-section-diagnostics" highlighted={false}>
            <div className="space-y-2">
              <dl data-testid="environment-verdict" className="font-mono text-[11px] leading-tight">
                <div data-testid="environment-sentence" className="flex min-w-0 gap-1.5"><dt className="text-muted-foreground w-[4.75rem] shrink-0">Environment</dt><dd className="text-foreground min-w-0 flex-1 break-words">{describeEnvironment(environment)}</dd></div>
                <div data-testid="support-verdict" data-ok={support.ok ? "true" : "false"} className="flex min-w-0 gap-1.5"><dt className="text-muted-foreground w-[4.75rem] shrink-0">Support</dt><dd className={cn("min-w-0 flex-1", support.ok ? "text-emerald-300" : "text-destructive")}>{support.ok ? "Kernel can boot" : "this browser cannot boot the kernel"}</dd></div>
              </dl>
              <div data-testid="requirements-summary" title={diagnosticRequirements(support)} className="flex min-w-0 items-center gap-1.5 text-[11.5px]">
                <StatusDot testId="requirements-status" tone={diagnosticTone(support)} label={`Requirements: ${diagnosticPassed(support)}/3 met`} />
                <span className="font-mono">{diagnosticPassed(support)}/3 met</span>
                {support.simulated && <span className="text-muted-foreground italic">(simulated probe)</span>}
              </div>
              {support.problems.length > 0 && <ul data-testid="requirement-problems" className="space-y-1">{support.problems.map((problem) => <li key={problem} className="text-muted-foreground flex gap-1.5 text-[11.5px]"><TriangleAlert aria-hidden="true" className="text-destructive mt-0.5 size-3 shrink-0" /><span>{problem}</span></li>)}</ul>}
              <div data-testid="debug-footer" className="text-muted-foreground flex items-center justify-end border-t pt-1 font-mono text-[10.5px]"><span data-testid="app-version">v{version}</span></div>
            </div>
          </SettingsSection>
        ) : null}

        <SettingsSection
          title="Advanced"
          icon={<Layers aria-hidden="true" />}
          testId="settings-section-advanced"
          sectionId={SETTINGS_SECTION_ID.advanced}
          highlighted={section === "advanced"}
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

        {/* Machine health is a fact, not a preference: the boot card and the status facts
            live on System Status, and this link is the bridge between the two destinations. */}
        {onOpenSystemStatus !== undefined ? (
          <section data-testid="settings-section-status" className="mb-6">
            <h2 className="text-muted-foreground mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.1em] uppercase">
              <Activity aria-hidden="true" />
              System status
            </h2>
            <div className="bg-card rounded-xl border p-3">
              <p className="text-muted-foreground text-[11.5px]">
                The machine's health, its boot controls and the full status facts live on the
                System Status page — a diagnostic destination, not a setting.
              </p>
              <Button
                variant="secondary"
                size="sm"
                className="mt-2"
                data-testid="settings-open-system-status"
                onClick={onOpenSystemStatus}
              >
                Open System Status
              </Button>
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

function SettingsSection({
  title,
  icon,
  testId,
  sectionId,
  highlighted,
  children,
}: {
  title: string;
  icon?: ReactNode;
  testId: string;
  sectionId: string;
  highlighted: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <section id={sectionId} data-testid={testId} className="mb-6 scroll-mt-4">
      <h2 className="text-muted-foreground mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.1em] uppercase">
        {icon}
        {title}
      </h2>
      <div
        className={cn(
          "bg-card rounded-xl border p-3",
          highlighted && "border-primary/60 ring-primary/30 ring-2",
        )}
      >
        {children}
      </div>
    </section>
  );
}

function diagnosticPassed(support: SupportReport): number {
  return [support.probe.jspi, support.probe.crossOriginIsolated, support.probe.sharedArrayBuffer].filter(Boolean).length;
}
function diagnosticTone(support: SupportReport): StatusTone {
  const passed = diagnosticPassed(support);
  return passed >= 3 ? "green" : passed > 0 ? "amber" : "red";
}
function diagnosticRequirements(support: SupportReport): string {
  const checks = [
    ["WebAssembly JSPI", support.probe.jspi, "available", "missing"],
    ["Cross-origin isolation", support.probe.crossOriginIsolated, "isolated", "not isolated"],
    ["SharedArrayBuffer", support.probe.sharedArrayBuffer, "available", "missing"],
  ] as const;
  return `Requirements: ${diagnosticPassed(support)}/3 met — ${checks.map(([name, ok, good, bad]) => `${name}: ${ok ? good : bad}`).join(" · ")}`;
}
