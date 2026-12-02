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

import { Activity, Check, Cpu, File, Layers, MonitorPlay, Search, ShieldCheck, SlidersHorizontal, Terminal, Wrench } from "lucide-react";
import type { ReactNode } from "react";

import { SettingsPanel, PreviewSettingsFields, type PreviewFields } from "@/ui/settings-panel";
import type { LlmSettings } from "@/llm/settings";
import type { ThemeKind, WorkspacePresetKind } from "@/ui/preferences";
import type { SettingsSection } from "@/ui/surface";
import { presetLabel, WORKSPACE_PRESETS } from "@/ui/workspace-presets";
import { cn } from "@/lib/utils";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";
import { SystemStatusPage, type SystemStatusProps } from "@/ui/system-status";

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
  /** All live machine diagnostic facts and operation callbacks. */
  diagnostics?: Omit<SystemStatusProps, "version" | "className">;
  version: string;
  toolOptions?: readonly { name: string; description: string }[];
  selectedTools?: readonly string[];
  onToolsChange?: (tools: string[]) => void;
  className?: string;
}

/** The DOM id each section carries, so `#section=…` deep links have a target to name. */
export const SETTINGS_SECTION_ID: Record<SettingsSection, string> = {
  general: "settings-section-general",
  ai: "settings-section-ai",
  preview: "settings-section-preview",
  diagnostics: "settings-section-diagnostics",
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
  diagnostics,
  version,
  toolOptions = [],
  selectedTools = [],
  onToolsChange,
  className,
}: SettingsPageProps): ReactNode {
  return (
    <div
      data-testid="settings-page"
      className={cn("min-h-0 flex-1 overflow-y-auto", className)}
      aria-label="Settings"
    >
      {/* Below `lg` the page lives in the settings sheet, whose own header already says
          "Settings": the display heading stays for assistive technology but is not painted a
          second time, and the sheet's padding is the page's (no extra inset or top gap). */}
      <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-8 max-lg:px-1 max-lg:pb-6 max-lg:pt-1">
        <h1 className="d-display text-foreground mb-1 text-[1.55rem] max-lg:sr-only">Settings</h1>
        <p className="text-muted-foreground mb-6 text-[12.5px] max-lg:mb-4">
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
              <span className="text-muted-foreground w-24 text-[11.5px] max-lg:text-xs">Theme</span>
              {(["dark", "light"] as const).map((candidate) => (
                <button
                  key={candidate}
                  type="button"
                  data-testid={`settings-theme-${candidate}`}
                  aria-pressed={theme === candidate}
                  onClick={() => onThemeChange(candidate)}
                  className={cn(
                    TOUCH_TARGET_BLOCK,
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
              <span className="text-muted-foreground w-24 text-[11.5px] max-lg:text-xs">Layout</span>
              {WORKSPACE_PRESETS.map((candidate) => (
                <button
                  key={candidate.kind}
                  type="button"
                  data-testid={`settings-preset-${candidate.kind}`}
                  aria-pressed={preset === candidate.kind}
                  title={candidate.description}
                  onClick={() => onPresetChange(candidate.kind)}
                  className={cn(
                    TOUCH_TARGET_BLOCK,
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
            <p className="text-muted-foreground text-[11.5px] max-lg:text-xs">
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
          <div data-testid="settings-harness-tools" className="mt-5 border-t border-border pt-4">
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-foreground flex items-center gap-2 text-sm font-semibold">
                  <Terminal aria-hidden="true" className="size-4 text-primary" /> Harness tools
                </h3>
                <p className="text-muted-foreground mt-1 text-xs">Choose which available tools the agent may use in this project session.</p>
              </div>
              {toolOptions.length > 0 && onToolsChange !== undefined ? (
                <span data-testid="settings-tools-count" className="text-muted-foreground rounded-full border border-border bg-muted/40 px-2.5 py-1 text-[11px] max-lg:text-xs font-medium">
                  {selectedTools.filter((name) => toolOptions.some((tool) => tool.name === name)).length} of {toolOptions.length} enabled
                </span>
              ) : null}
            </div>
            {toolOptions.length > 0 && onToolsChange !== undefined ? (
              <div className="space-y-4" aria-label="Available harness tools">
                {groupTools(toolOptions).map(({ category, tools }) => (
                  <section key={category} data-testid={`settings-tool-category-${category.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} aria-label={`${category} tools`}>
                    <h4 className="text-muted-foreground mb-2 flex items-center gap-2 text-[10px] max-lg:text-xs font-semibold tracking-[0.12em] uppercase">
                      <span>{category}</span><span className="h-px flex-1 bg-border" /><span className="font-normal tracking-normal normal-case">{tools.length}</span>
                    </h4>
                    <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {tools.map((tool, index) => {
                        const enabled = selectedTools.includes(tool.name);
                        const ToolIcon = /read|list|stat|metadata/i.test(tool.name) ? Search : /search|grep|find/i.test(tool.name) ? Search : /write|edit|file/i.test(tool.name) ? File : /terminal|bash|command|shell/i.test(tool.name) ? Terminal : Wrench;
                        const inputId = `settings-tool-${tool.name.replace(/[^a-zA-Z0-9_-]/g, "-")}-${index}`;
                        return (
                          <li key={tool.name}>
                            <label htmlFor={inputId} title={tool.description} className={cn(
                              "group flex min-h-[88px] cursor-pointer items-center gap-3 rounded-xl border p-3 shadow-sm max-lg:min-h-14 max-lg:gap-2.5 max-lg:rounded-lg max-lg:p-2.5 max-lg:shadow-none transition-all hover:-translate-y-px hover:shadow-md focus-within:ring-[3px] focus-within:ring-ring/50",
                              enabled ? "border-primary/35 bg-primary/[0.045]" : "border-border bg-background/30 hover:border-muted-foreground/30",
                            )}>
                              <span className={cn("flex size-10 shrink-0 max-lg:size-8 items-center justify-center rounded-xl ring-1 ring-inset", enabled ? "bg-primary/10 text-primary ring-primary/15" : "bg-muted/70 text-muted-foreground ring-border")}>
                                <ToolIcon aria-hidden="true" className="size-[18px]" />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="flex min-w-0 items-center gap-2"><span className="text-foreground block truncate font-mono text-xs font-semibold">{tool.name}</span><span className={cn("shrink-0 rounded-full px-1.5 py-0.5 text-[9px] max-lg:text-xs font-medium", enabled ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground")}>{enabled ? "Enabled" : "Disabled"}</span></span>
                                <span data-testid="settings-tool-description" className="text-muted-foreground mt-1 block whitespace-normal break-words text-[11px] max-lg:text-xs leading-snug sm:line-clamp-2">{tool.description}</span>
                              </span>
                              <span aria-hidden="true" className={cn("relative flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors", enabled ? "bg-primary" : "bg-muted-foreground/25")}>
                                <span className={cn("flex size-5 items-center justify-center rounded-full bg-background shadow-sm transition-transform", enabled && "translate-x-4")}>
                                  {enabled ? <Check className="size-3 text-primary" /> : null}
                                </span>
                              </span>
                              <input id={inputId} type="checkbox" role="switch" checked={enabled} aria-label={`${tool.name}: ${tool.description}`} className="sr-only" onChange={(event) => onToolsChange(event.target.checked ? [...selectedTools, tool.name] : selectedTools.filter((name) => name !== tool.name))} />
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            ) : <p data-testid="settings-tools-unavailable" className="text-muted-foreground flex items-center gap-2 rounded-xl border border-dashed border-border bg-muted/20 px-3 py-4 text-xs"><Wrench aria-hidden="true" className="size-4 shrink-0" /> Tools unavailable — start or connect a project session to manage harness tools.</p>}
          </div>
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

        {diagnostics !== undefined ? (
          <SettingsSection title="Diagnostics" icon={<Activity aria-hidden="true" />} testId="settings-section-diagnostics" sectionId="settings-section-diagnostics" highlighted={section === "diagnostics"}>
            <SystemStatusPage {...diagnostics} version={version} className="min-h-0 flex-none overflow-visible" />
          </SettingsSection>
        ) : null}

        <SettingsSection
          title="Advanced"
          icon={<Layers aria-hidden="true" />}
          testId="settings-section-advanced"
          sectionId={SETTINGS_SECTION_ID.advanced}
          highlighted={section === "advanced"}
        >
          <p className="text-muted-foreground text-[11.5px] max-lg:text-xs">
            Version <span className="font-mono">v{version}</span>. Everything else the app does —
            the workspace's path rules, the preview sandbox, the terminal — follows the
            architecture's own rules and is not a preference.
          </p>
          <p
            data-testid="settings-security-note"
            className="text-muted-foreground mt-2 flex items-start gap-1.5 text-[11.5px] max-lg:text-xs"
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

function groupTools(tools: readonly { name: string; description: string }[]): { category: string; tools: typeof tools[number][] }[] {
  const categories = new Map<string, typeof tools[number][]>();
  for (const tool of tools) {
    const category = /read|list|stat|metadata/i.test(tool.name) ? "Read & inspect" : /search|grep|find/i.test(tool.name) ? "Search" : /write|edit|delete|move|copy|rename|upload|download|file|directory/i.test(tool.name) ? "File operations" : /terminal|bash|command|shell/i.test(tool.name) ? "Terminal" : "Other tools";
    categories.set(category, [...(categories.get(category) ?? []), tool]);
  }
  return [...categories].map(([category, grouped]) => ({ category, tools: grouped }));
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
    <section id={sectionId} data-testid={testId} className="mb-6 scroll-mt-4 max-lg:mb-5">
      <h2 className="text-muted-foreground mb-2 flex items-center gap-1.5 text-[11px] max-lg:text-xs font-semibold tracking-[0.1em] uppercase">
        {icon}
        {title}
      </h2>
      <div
        className={cn(
          "bg-card rounded-xl border p-3",
          // Flat below `lg`: the sheet is already a card, and a card inside it (with the tool
          // cards inside that) cost a phone 24 px of width for three nested borders. The section
          // a deep link points at keeps its frame so the highlight still has an edge to draw.
          highlighted
            ? "border-primary/60 ring-primary/30 ring-2"
            : "max-lg:rounded-none max-lg:border-0 max-lg:bg-transparent max-lg:p-0",
        )}
      >
        {children}
      </div>
    </section>
  );
}
