/**
 * The settings page: the one canonical settings experience (IA remediation §Settings).
 *
 * The provider and preview settings already existed as a popover body
 * (`settings-panel.tsx`); the redesign's job is a *unified experience*, so this page
 * keeps those exact bodies — the same components, the same testids, the same notes — and
 * organises the page into the sections the remediation names:
 *
 * - **General**: theme, the default workspace layout.
 * - **Editor**: the code editor's and the terminal's appearance — font size, theme, tab size,
 *   syntax highlighting, line numbers and the active-line band (`editor-preferences.ts`), plus the
 *   terminal's own text size (`terminal-preferences.ts`), which is the same kind of choice about
 *   the same kind of text. These are the settings a person actually changes, and they apply to the
 *   Explorer's editor everywhere, because a size chosen once should not have to be chosen again
 *   per project.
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
 *
 * Every section — and every tool category under Harness tools — is a disclosure: its heading
 * holds a button (`aria-expanded`/`aria-controls`) that folds the body away. All start
 * collapsed; what the user expanded is remembered in this browser
 * (`SETTINGS_EXPANDED_STORAGE_KEY`), and a section a deep link names is opened on arrival
 * regardless. Tools are listed by their
 * friendly names (`tool-names.ts`), with the raw wire id kept as secondary monospace text.
 */

import { Activity, Bot, Check, ChevronRight, Code, Cpu, File, Layers, MonitorPlay, RotateCcw, Search, ShieldCheck, SlidersHorizontal, Terminal, Wrench } from "lucide-react";
import { useState, type ReactNode } from "react";

import { SettingsPanel, PreviewSettingsFields, type PreviewFields } from "@/ui/settings-panel";
import { Input } from "@/ui/components/input";
import { DEFAULT_MAX_CONCURRENT, MAX_CONCURRENT_LIMIT, normaliseMaxConcurrent } from "@/agent/orchestration";
import type { LlmSettings } from "@/llm/settings";
import {
  EDITOR_FONT_SIZES,
  EDITOR_TAB_SIZES,
  type EditorPreferences,
  type EditorThemeKind,
} from "@/ui/editor-preferences";
import type { SubagentPreferences, ThemeKind, WorkspacePresetKind } from "@/ui/preferences";
import { useTerminalFontSize, setTerminalFontSize, TERMINAL_FONT_SIZES } from "@/ui/terminal-preferences";
import type { SettingsSection } from "@/ui/surface";
import { presetLabel, WORKSPACE_PRESETS } from "@/ui/workspace-presets";
import { cn } from "@/lib/utils";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";
import { toolDisplayName } from "@/ui/tool-names";
import { SystemStatusPage, type SystemStatusProps } from "@/ui/system-status";

export interface SettingsPageProps {
  settings: LlmSettings;
  onSettingsChange: (settings: LlmSettings) => void;
  /** The preview's two settings; absent when there is no machine to point at. */
  preview?: PreviewFields;
  /** The workspace code editor's appearance; absent when no editor is on screen to change. */
  editor?: EditorFields;
  /** Delegation to subagents (PRD 09 §7, §15); absent when the host cannot persist. */
  agents?: AgentFields;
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

/**
 * The Editor section's body: the workspace editor's stored appearance and the one writer.
 *
 * `onChange` takes a *patch* rather than a whole record so the page never has to know the
 * current values to change one of them, and so a control cannot accidentally reset a field it
 * does not draw. `onReset` is optional: a host that cannot persist may still offer the controls.
 */
export interface EditorFields {
  preferences: EditorPreferences;
  onChange: (patch: Partial<EditorPreferences>) => void;
  onReset?: () => void;
}

/**
 * The Agents section's body: PRD 09 §15's two switches that are real settings.
 *
 * The third of §15's list — worktree isolation — is deliberately *not* here: §8.1 says every
 * subagent gets its own worktree and §15's last line says "do not expose unsafe settings that
 * allow subagents to share a working tree", so it is not a preference at all. Automatic merge is
 * likewise absent because §11.2 forbids merging on completion alone and there is no merge to
 * switch on yet.
 */
export interface AgentFields {
  preferences: SubagentPreferences;
  /** A patch, for the same reason as `EditorFields`: a control must not reset what it does not draw. */
  onChange: (patch: Partial<SubagentPreferences>) => void;
}

/** The DOM id each section carries, so `#section=…` deep links have a target to name. */
export const SETTINGS_SECTION_ID: Record<SettingsSection, string> = {
  general: "settings-section-general",
  editor: "settings-section-editor",
  ai: "settings-section-ai",
  agents: "settings-section-agents",
  preview: "settings-section-preview",
  diagnostics: "settings-section-diagnostics",
  advanced: "settings-section-advanced",
};

export function SettingsPage({
  settings,
  onSettingsChange,
  preview,
  editor,
  agents,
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
  const disclosure = useSectionDisclosure(section);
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
          disclosure={disclosure}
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
          title="Editor"
          icon={<Code aria-hidden="true" />}
          testId="settings-section-editor"
          sectionId={SETTINGS_SECTION_ID.editor}
          highlighted={section === "editor"}
          disclosure={disclosure}
        >
          <EditorSettingsFields editor={editor} appTheme={theme} />
          <TerminalTextSizeRow />
        </SettingsSection>

        <SettingsSection
          title="AI"
          icon={<Cpu aria-hidden="true" />}
          testId="settings-section-provider"
          sectionId={SETTINGS_SECTION_ID.ai}
          highlighted={section === "ai"}
          disclosure={disclosure}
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
                {groupTools(toolOptions).map(({ category, tools }) => {
                  const slug = category.toLowerCase().replace(/[^a-z0-9]+/g, "-");
                  const key = `tools:${slug}`;
                  const expanded = disclosure.isExpanded(key);
                  const bodyId = `settings-tool-category-${slug}-body`;
                  return (
                  <section key={category} data-testid={`settings-tool-category-${slug}`} aria-label={`${category} tools`}>
                    <h4 className="text-muted-foreground mb-2 text-[10px] max-lg:text-xs font-semibold tracking-[0.12em] uppercase">
                      <button
                        type="button"
                        data-testid="settings-tool-category-toggle"
                        data-section={key}
                        aria-expanded={expanded}
                        aria-controls={bodyId}
                        onClick={() => disclosure.toggle(key)}
                        className={cn(DISCLOSURE_BUTTON, "min-h-6 tracking-[inherit] uppercase")}
                      >
                        <DisclosureChevron expanded={expanded} />
                        <span>{category}</span><span aria-hidden="true" className="h-px flex-1 bg-border" /><span className="font-normal tracking-normal normal-case">{tools.length}</span>
                      </button>
                    </h4>
                    <div id={bodyId} hidden={!expanded}>
                    <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {tools.map((tool, index) => {
                        const enabled = selectedTools.includes(tool.name);
                        const label = toolDisplayName(tool.name);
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
                                <span className="flex min-w-0 items-center gap-2"><span data-testid="settings-tool-name" className="text-foreground block truncate text-[13px] font-semibold leading-tight">{label}</span><span className={cn("shrink-0 rounded-full px-1.5 py-0.5 text-[9px] max-lg:text-xs font-medium", enabled ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground")}>{enabled ? "Enabled" : "Disabled"}</span></span>
                                {/* The wire id stays readable for power users (and is what a
                                    stored selection holds), but it is the footnote, not the name. */}
                                <span data-testid="settings-tool-id" className="text-muted-foreground mt-0.5 block truncate font-mono text-[10.5px] max-lg:text-xs">{tool.name}</span>
                                <span data-testid="settings-tool-description" className="text-muted-foreground mt-1 block whitespace-normal break-words text-[11px] max-lg:text-xs leading-snug sm:line-clamp-2">{tool.description}</span>
                              </span>
                              <span aria-hidden="true" className={cn("relative flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors", enabled ? "bg-primary" : "bg-muted-foreground/25")}>
                                <span className={cn("flex size-5 items-center justify-center rounded-full bg-background shadow-sm transition-transform", enabled && "translate-x-4")}>
                                  {enabled ? <Check className="size-3 text-primary" /> : null}
                                </span>
                              </span>
                              <input id={inputId} type="checkbox" role="switch" checked={enabled} aria-label={`${label}: ${tool.description}`} className="sr-only" onChange={(event) => onToolsChange(event.target.checked ? [...selectedTools, tool.name] : selectedTools.filter((name) => name !== tool.name))} />
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                    </div>
                  </section>
                  );
                })}
              </div>
            ) : <p data-testid="settings-tools-unavailable" className="text-muted-foreground flex items-center gap-2 rounded-xl border border-dashed border-border bg-muted/20 px-3 py-4 text-xs"><Wrench aria-hidden="true" className="size-4 shrink-0" /> Tools unavailable — start or connect a project session to manage harness tools.</p>}
          </div>
        </SettingsSection>

        <SettingsSection
          title="Agents"
          icon={<Bot aria-hidden="true" />}
          testId="settings-section-agents"
          sectionId={SETTINGS_SECTION_ID.agents}
          highlighted={section === "agents"}
          disclosure={disclosure}
        >
          <DelegationFields agents={agents} />
        </SettingsSection>

        {preview !== undefined ? (
          <SettingsSection
            title="Preview"
            icon={<MonitorPlay aria-hidden="true" />}
            testId="settings-section-preview"
            sectionId={SETTINGS_SECTION_ID.preview}
            highlighted={section === "preview"}
            disclosure={disclosure}
          >
            <div className="border-t-0 pt-0">
              <PreviewSettingsFields preview={preview} />
            </div>
          </SettingsSection>
        ) : null}

        {diagnostics !== undefined ? (
          <SettingsSection title="Diagnostics" icon={<Activity aria-hidden="true" />} testId="settings-section-diagnostics" sectionId="settings-section-diagnostics" highlighted={section === "diagnostics"} disclosure={disclosure}>
            <SystemStatusPage {...diagnostics} version={version} className="min-h-0 flex-none overflow-visible" />
          </SettingsSection>
        ) : null}

        <SettingsSection
          title="Advanced"
          icon={<Layers aria-hidden="true" />}
          testId="settings-section-advanced"
          sectionId={SETTINGS_SECTION_ID.advanced}
          highlighted={section === "advanced"}
          disclosure={disclosure}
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

/** One option in a `SegmentedRow`. */
interface SegmentedOption<T extends string | number> {
  /** Stable React key. */
  key: string;
  /** The value this option selects. */
  value: T;
  /** The visible text. */
  text: string;
  /** A hover title, for options whose meaning is not obvious from the text. */
  title?: string;
  /** A longer explanation, attached as the button's description rather than only a title. */
  hint?: string;
  /** For numeric options: announced as "… pixels" so a screen reader hears the unit. */
  pixelLabel?: number;
}

/**
 * One labelled row of pressed-state buttons — the font-size, theme and tab-size controls.
 *
 * The three rows are the same control with different data: a group label, a `role="group"` with
 * an accessible name, and a button per option whose `aria-pressed` says whether it is current.
 * They were written out three times before this, which is three places for the pressed styling,
 * the focus ring or the `aria-pressed` wiring to drift apart; the General section's rows are the
 * same shape and can move here too.
 */
function SegmentedRow<T extends string | number>({
  label,
  ariaLabel,
  testId,
  options,
  selected,
  onSelect,
  narrow = false,
}: {
  label: string;
  ariaLabel: string;
  testId: string;
  options: readonly SegmentedOption<T>[];
  selected: T;
  onSelect: (value: T) => void;
  /** Square buttons sized for one or two digits, rather than padded for a word. */
  narrow?: boolean;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-muted-foreground w-24 text-[11.5px] max-lg:text-xs">{label}</span>
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label={ariaLabel}>
        {options.map((option) => {
          const active = selected === option.value;
          return (
            <button
              key={option.key}
              type="button"
              data-testid={testId}
              data-value={String(option.value)}
              data-size={narrow ? String(option.value) : undefined}
              aria-pressed={active}
              aria-label={option.pixelLabel === undefined ? undefined : `${String(option.pixelLabel)} pixels`}
              // A hint is a description, not decoration: a `title` alone is unreachable on touch
              // and only appears on hover with a pointer, so it is attached as one as well.
              aria-describedby={option.hint === undefined ? undefined : `${testId}-hint-${option.key}`}
              title={option.title ?? option.hint}
              onClick={() => onSelect(option.value)}
              className={cn(
                TOUCH_TARGET_BLOCK,
                "min-h-8 rounded-md border text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                narrow ? "min-w-8 px-2 tabular-nums" : "px-3",
                active
                  ? "border-primary bg-primary/10 text-foreground"
                  : "text-muted-foreground border-border hover:bg-muted/60",
              )}
            >
              {option.text}
              {option.hint === undefined ? null : (
                <span id={`${testId}-hint-${option.key}`} className="sr-only">
                  {option.hint}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The Editor section's body: the workspace editor's appearance, with a live sample.
 *
 * Every control is a pressed state on a segmented button or a switch, so the current value is
 * readable at a glance and by a screen reader (`aria-pressed`) without a value label beside it.
 * The sample line is drawn in the chosen size and *the editor's own monospace face*, because
 * "12 px" means nothing on its own — the point of the preference is how code reads, and the
 * only honest preview of that is some code. It is drawn in the chosen theme too, for the same
 * reason: a preview that stayed light under "Dark" would be describing a different editor.
 *
 * `editor` being absent is a real state, not a defensive branch: `SettingsPage` renders in
 * tests and in hosts with no workspace, and a control that writes nowhere would be a lie. The
 * section then says so in one sentence instead of drawing dead buttons.
 */
function EditorSettingsFields({
  editor,
  appTheme,
}: {
  editor: EditorFields | undefined;
  appTheme: ThemeKind;
}): ReactNode {
  // "Follow app" resolves against the app theme, so the sample is dark exactly when the editor
  // it describes would be. Computed before the guard below because a host with no editor draws no
  // sample at all.
  const chosenTheme = editor?.preferences.theme ?? "auto";
  const sampleIsDark = chosenTheme === "auto" ? appTheme === "dark" : chosenTheme === "dark";

  if (editor === undefined) {
    return (
      <p data-testid="settings-editor-unavailable" className="text-muted-foreground flex items-center gap-2 rounded-xl border border-dashed border-border bg-muted/20 px-3 py-4 text-xs">
        <Code aria-hidden="true" className="size-4 shrink-0" />
        Editor settings are unavailable in this session — open a project to change the code
        editor's appearance.
      </p>
    );
  }
  const { preferences, onChange, onReset } = editor;
  return (
    <div className="space-y-2.5">
      <SegmentedRow
        label="Font size"
        ariaLabel="Editor font size"
        testId="settings-editor-font-size"
        options={EDITOR_FONT_SIZES.map((size) => ({ key: String(size), value: size, text: String(size), pixelLabel: size }))}
        selected={preferences.fontSize}
        onSelect={(fontSize) => onChange({ fontSize })}
        narrow
      />
      <SegmentedRow
        label="Theme"
        ariaLabel="Editor theme"
        testId="settings-editor-theme"
        options={EDITOR_THEME_OPTIONS.map((option) => ({ key: option.value, value: option.value, text: option.label, hint: option.hint }))}
        selected={preferences.theme}
        onSelect={(theme) => onChange({ theme })}
      />
      <SegmentedRow
        label="Tab size"
        ariaLabel="Editor tab size"
        testId="settings-editor-tab-size"
        options={EDITOR_TAB_SIZES.map((size) => ({ key: String(size), value: size, text: String(size) }))}
        selected={preferences.tabSize}
        onSelect={(tabSize) => onChange({ tabSize })}
        narrow
      />

      <div className="space-y-1.5 pt-0.5">
        {EDITOR_SWITCHES.map((option) => {
          const on = preferences[option.key];
          return (
            <label
              key={option.key}
              htmlFor={`settings-editor-switch-${option.key}`}
              className="border-border hover:border-muted-foreground/30 focus-within:ring-ring/50 flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 outline-none focus-within:ring-[3px] max-lg:min-h-11"
            >
              <span className="min-w-0 flex-1">
                <span className="text-foreground block text-[12.5px] font-medium">{option.label}</span>
                <span className="text-muted-foreground block text-[11px] max-lg:text-xs leading-snug">{option.hint}</span>
              </span>
              <span aria-hidden="true" className={cn("relative flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors", on ? "bg-primary" : "bg-muted-foreground/25")}>
                <span className={cn("flex size-5 items-center justify-center rounded-full bg-background shadow-sm transition-transform", on && "translate-x-4")}>
                  {on ? <Check className="size-3 text-primary" /> : null}
                </span>
              </span>
              <input
                id={`settings-editor-switch-${option.key}`}
                data-testid={option.testId}
                type="checkbox"
                role="switch"
                checked={on}
                aria-label={`${option.label}: ${option.hint}`}
                className="sr-only"
                onChange={(event) => onChange({ [option.key]: event.target.checked })}
              />
            </label>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
        <p className="text-muted-foreground min-w-0 text-[11.5px] max-lg:text-xs">
          Applies to the workspace code editor. Phones keep the 16 px field size that stops
          iOS zooming into it.
        </p>
        {onReset !== undefined ? (
          <button
            type="button"
            data-testid="settings-editor-reset"
            onClick={onReset}
            className={cn(
              TOUCH_TARGET_BLOCK,
              "text-muted-foreground hover:text-foreground border-border hover:bg-muted/60 inline-flex min-h-8 items-center gap-1.5 rounded-md border px-2.5 text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
            )}
          >
            <RotateCcw aria-hidden="true" className="size-3.5" />
            Reset to defaults
          </button>
        ) : null}
      </div>

      {/* The sample is the point: a size in a pill says nothing about how code reads. `role="img"`
          because `aria-label` is only allowed on elements that accept a name, and this `<pre>` is
          a picture of the result rather than something to read out. It also obeys the same phone
          rule as the real editor, so the note above it is not contradicted by the sample. */}
      <pre
        data-testid="settings-editor-font-sample"
        role="img"
        aria-label="Sample code at the chosen size and theme"
        style={{ fontSize: `${String(preferences.fontSize)}px`, tabSize: preferences.tabSize }}
        className={cn(
          "overflow-x-auto rounded-lg border px-2.5 py-2 font-mono leading-relaxed max-lg:text-base pointer-coarse:text-base",
          // The sample has to agree with the control above it: choosing Dark while the app is
          // light, and then previewing the result on a light panel, argues with itself. These are
          // the same two colours the real editor's `lightEditorTheme` and `oneDark` paint.
          sampleIsDark ? "border-border bg-[#282c34] text-[#abb2bf]" : "border-border bg-muted/30 text-foreground",
        )}
      >{`const greeting = "hello";\nconsole.log(greeting);`}</pre>
    </div>
  );
}

/**
 * PRD 09 §15's Agents controls: the delegation switch and the concurrency limit.
 *
 * The number field is a *draft* plus a committed value, the same shape `preview-settings.ts` uses
 * for the preview port, because a clamped-on-every-keystroke field cannot be typed in: "12" passes
 * through "1", and clamping that to the current limit would re-render the field with a lower number
 * under the cursor. So the draft holds exactly what was typed and only blur or Enter commits it —
 * through `normaliseMaxConcurrent`, which is the one rule the gate itself uses (1..12), so the field
 * cannot store a value the scheduler would refuse. A draft that normalises to the value already in
 * force is left alone rather than committed, which keeps a stray focus change from bumping a
 * remembered preference.
 *
 * `agents` absent is a real state — `SettingsPage` renders in tests and in hosts that cannot persist
 * — and it says so in one sentence instead of drawing a control that writes nowhere.
 */
function DelegationFields({ agents }: { agents: AgentFields | undefined }): ReactNode {
  if (agents === undefined) {
    return (
      <p data-testid="settings-agents-unavailable" className="text-muted-foreground flex items-center gap-2 rounded-xl border border-dashed border-border bg-muted/20 px-3 py-4 text-xs">
        <Bot aria-hidden="true" className="size-4 shrink-0" />
        Delegation settings are unavailable in this session.
      </p>
    );
  }
  return <DelegationControls agents={agents} />;
}

function DelegationControls({ agents }: { agents: AgentFields }): ReactNode {
  const { preferences, onChange } = agents;
  const [draft, setDraft] = useState(String(preferences.maxConcurrent));
  const [shown, setShown] = useState(preferences.maxConcurrent);
  // A value changed elsewhere (a reset, a second tab's load) wins over the draft.
  if (preferences.maxConcurrent !== shown) {
    setShown(preferences.maxConcurrent);
    setDraft(String(preferences.maxConcurrent));
  }

  /** Commit the draft, normalised. Empty input is not a number the user meant, so it reverts. */
  const commit = () => {
    if (draft.trim().length === 0) {
      setDraft(String(preferences.maxConcurrent));
      return;
    }
    // `Number`, not the raw string: `normaliseMaxConcurrent("3")` treats a string as absent and
    // returns the default, which would make typing 3 silently store 3 only by coincidence of the
    // default being 3. Converting here means the gate's rule sees a number and clamps it as one.
    const normalised = normaliseMaxConcurrent(Number(draft));
    setDraft(String(normalised));
    if (normalised !== preferences.maxConcurrent) onChange({ maxConcurrent: normalised });
  };

  const on = preferences.enabled;
  return (
    <div className="space-y-2.5">
      <label
        htmlFor="settings-agents-enabled"
        className="border-border hover:border-muted-foreground/30 focus-within:ring-ring/50 flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 outline-none focus-within:ring-[3px] max-lg:min-h-11"
      >
        <span className="min-w-0 flex-1">
          <span className="text-foreground block text-[12.5px] font-medium">Enable subagents</span>
          <span className="text-muted-foreground block text-[11px] max-lg:text-xs leading-snug">
            Off means the agent is never offered the delegation tools at all.
          </span>
        </span>
        <span aria-hidden="true" className={cn("relative flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors", on ? "bg-primary" : "bg-muted-foreground/25")}>
          <span className={cn("flex size-5 items-center justify-center rounded-full bg-background shadow-sm transition-transform", on && "translate-x-4")}>
            {on ? <Check className="size-3 text-primary" /> : null}
          </span>
        </span>
        <input
          id="settings-agents-enabled"
          data-testid="settings-agents-enabled"
          type="checkbox"
          role="switch"
          checked={on}
          aria-label="Enable subagents"
          className="sr-only"
          onChange={(event) => onChange({ enabled: event.target.checked })}
        />
      </label>

      <div className="flex flex-wrap items-center gap-1.5">
        <label htmlFor="settings-agents-max" className="text-muted-foreground w-24 text-[11.5px] max-lg:text-xs">
          Max concurrent
        </label>
        <Input
          id="settings-agents-max"
          data-testid="settings-agents-max"
          aria-label={`Maximum concurrent subagents, 1 to ${String(MAX_CONCURRENT_LIMIT)}`}
          inputMode="numeric"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
          }}
          spellCheck={false}
          className="w-16 text-center font-mono text-[12px] tabular-nums"
        />
        <span className="text-muted-foreground text-[11.5px] max-lg:text-xs">
          1–{MAX_CONCURRENT_LIMIT}, default {DEFAULT_MAX_CONCURRENT}. Applies to work started from
          now on; running subagents are never cancelled to meet a lower limit.
        </span>
      </div>
    </div>
  );
}

/**
 * The terminal's text size, in the Editor section because it is the same kind of preference:
 * how big monospaced text draws. It has no `editor`-style prop and no fallback note, because
 * unlike the code editor there is always a terminal — the pane is part of the workspace whether
 * or not a shell is open in it, and the value it changes is in `terminal-preferences.ts`, which
 * both this page and the pane subscribe to.
 *
 * The same five sizes, in the same order, are the terminal header's `A−` / `A+` steppers; this
 * row is where they are all visible at once, so a user who wants 16 px does not have to press a
 * button four times to learn it exists.
 */
function TerminalTextSizeRow(): ReactNode {
  const fontSize = useTerminalFontSize();
  return (
    <div className="border-border mt-3 border-t pt-2.5">
      <SegmentedRow
        label="Terminal size"
        ariaLabel="Terminal font size"
        testId="settings-terminal-font-size"
        options={TERMINAL_FONT_SIZES.map((size) => ({
          key: String(size),
          value: size,
          text: String(size),
          pixelLabel: size,
        }))}
        selected={fontSize}
        onSelect={(size) => setTerminalFontSize(size)}
        narrow
      />
      <p className="text-muted-foreground mt-1.5 text-[11.5px] max-lg:text-xs">
        How large the terminal's own shell draws. It applies to running shells straight away, and
        the pane's <span className="font-mono">A−</span>/<span className="font-mono">A+</span>{" "}
        buttons step through the same values.
      </p>
    </div>
  );
}

const EDITOR_THEME_OPTIONS: readonly { value: EditorThemeKind; label: string; hint: string }[] = [
  { value: "auto", label: "Follow app", hint: "Use the same light or dark theme as the rest of the app" },
  { value: "light", label: "Light", hint: "Always a light editor, whatever the app theme is" },
  { value: "dark", label: "Dark", hint: "Always a dark editor, whatever the app theme is" },
];

const EDITOR_SWITCHES: readonly {
  key: "syntaxHighlighting" | "lineNumbers" | "highlightActiveLine";
  label: string;
  hint: string;
  testId: string;
}[] = [
  {
    key: "syntaxHighlighting",
    label: "Syntax highlighting",
    hint: "Colour code by language. Off shows the file as plain text.",
    testId: "settings-editor-syntax",
  },
  {
    key: "lineNumbers",
    label: "Line numbers",
    hint: "The gutter down the left of the editor.",
    testId: "settings-editor-line-numbers",
  },
  {
    key: "highlightActiveLine",
    label: "Highlight the active line",
    hint: "A faint band behind the line the cursor is on.",
    testId: "settings-editor-active-line",
  },
];

function groupTools(tools: readonly { name: string; description: string }[]): { category: string; tools: typeof tools[number][] }[] {
  const categories = new Map<string, typeof tools[number][]>();
  for (const tool of tools) {
    const category = /read|list|stat|metadata/i.test(tool.name) ? "Read & inspect" : /search|grep|find/i.test(tool.name) ? "Search" : /write|edit|delete|move|copy|rename|upload|download|file|directory/i.test(tool.name) ? "File operations" : /terminal|bash|command|shell/i.test(tool.name) ? "Terminal" : "Other tools";
    categories.set(category, [...(categories.get(category) ?? []), tool]);
  }
  return [...categories].map(([category, grouped]) => ({ category, tools: grouped }));
}

/**
 * Expanded sections, remembered in this browser.
 *
 * Every section (and every tool category inside Harness tools) is a disclosure that starts
 * collapsed. Which ones the user opened is a preference about the app, not a fact about a
 * project, so it is one small localStorage record of its own — validated on read like
 * `preferences.ts` and `explorer/persistence.ts`: anything malformed is "nothing expanded",
 * and storage that throws (privacy mode, a sandboxed frame) just means nothing is remembered.
 *
 * The record lists *expanded* keys under a new key; the retired
 * `larpable.settings-collapsed.v1` record (which listed collapsed keys when sections started
 * open) is ignored and removed, so old data never inverts meaning.
 */
export const SETTINGS_EXPANDED_STORAGE_KEY = "larpable.settings-expanded.v1";

/** The retired record of collapsed keys, deleted on first load. */
export const LEGACY_SETTINGS_COLLAPSED_STORAGE_KEY = "larpable.settings-collapsed.v1";

/** At most this many keys are kept: there are a handful of sections and categories. */
const MAX_EXPANDED_KEYS = 64;

type DisclosureStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function disclosureStorage(): DisclosureStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Stored JSON → the expanded keys. Only an array of short, non-empty strings is accepted. */
export function parseExpandedSections(raw: string | null): string[] {
  if (raw === null) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    const keys = data.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 128);
    return [...new Set(keys)].slice(0, MAX_EXPANDED_KEYS);
  } catch {
    return [];
  }
}

export function loadExpandedSections(storage: DisclosureStorage | null = disclosureStorage()): string[] {
  if (storage === null) return [];
  try {
    storage.removeItem(LEGACY_SETTINGS_COLLAPSED_STORAGE_KEY);
  } catch {
    // Nothing to clean up, or storage refuses: the old record is ignored either way.
  }
  try {
    return parseExpandedSections(storage.getItem(SETTINGS_EXPANDED_STORAGE_KEY));
  } catch {
    return [];
  }
}

function saveExpandedSections(keys: readonly string[], storage: DisclosureStorage | null = disclosureStorage()): void {
  if (storage === null) return;
  try {
    storage.setItem(SETTINGS_EXPANDED_STORAGE_KEY, JSON.stringify(keys.slice(0, MAX_EXPANDED_KEYS)));
  } catch {
    // Quota or disabled storage: the toggle still works for this visit.
  }
}

interface SectionDisclosure {
  isExpanded: (key: string) => boolean;
  toggle: (key: string) => void;
}

/**
 * The page's disclosure state. Everything starts collapsed except what the user opened before.
 * A section a deep link names is opened on arrival even if it is stored as collapsed — the
 * link's whole point is to show that section — without rewriting the stored preference; once
 * the user toggles it, their choice wins again.
 */
function useSectionDisclosure(section: SettingsSection | null): SectionDisclosure {
  const [expandedKeys, setExpandedKeys] = useState<readonly string[]>(() => loadExpandedSections());
  const [forcedOpen, setForcedOpen] = useState<string | null>(section === null ? null : SETTINGS_SECTION_ID[section]);
  const [arrivedAt, setArrivedAt] = useState(section);
  if (section !== arrivedAt) {
    // A new deep link while mounted (the palette, the cog): open its target too.
    setArrivedAt(section);
    setForcedOpen(section === null ? null : SETTINGS_SECTION_ID[section]);
  }
  const isExpanded = (key: string) => key === forcedOpen || expandedKeys.includes(key);
  return {
    isExpanded,
    toggle: (key) => {
      const expand = !isExpanded(key);
      if (key === forcedOpen) setForcedOpen(null);
      const rest = expandedKeys.filter((item) => item !== key);
      const next = expand ? [...rest, key] : rest;
      setExpandedKeys(next);
      saveExpandedSections(next);
    },
  };
}

/**
 * A disclosure heading's button: the whole row is the target, 44 px of hit area on a phone.
 *
 * The negative margin plus the extra width make the row full-bleed inside a section, which
 * relies on the section's body having padding to bleed *into*. Below `lg` that body is
 * `max-lg:p-0` (a phone should not pay three nested borders for width), so there was nothing to
 * absorb it: the row sat 4 px past the page on both sides and made the Settings sheet a
 * horizontal scroller — `scrollWidth 374` against `clientWidth 370`, which a sideways gesture
 * moved. Cancelling the bleed where there is no padding removes it at the source rather than
 * hiding it.
 */
const DISCLOSURE_BUTTON = cn(
  TOUCH_TARGET_BLOCK,
  "-mx-1 flex w-[calc(100%+0.5rem)] max-lg:mx-0 max-lg:w-full items-center gap-1.5 rounded-md px-1 text-left outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none",
);

function DisclosureChevron({ expanded }: { expanded: boolean }): ReactNode {
  return (
    <ChevronRight
      aria-hidden="true"
      className={cn("size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none", expanded && "rotate-90")}
    />
  );
}

function SettingsSection({
  title,
  icon,
  testId,
  sectionId,
  highlighted,
  disclosure,
  children,
}: {
  title: string;
  icon?: ReactNode;
  testId: string;
  sectionId: string;
  highlighted: boolean;
  disclosure: SectionDisclosure;
  children: ReactNode;
}): ReactNode {
  const expanded = disclosure.isExpanded(sectionId);
  const bodyId = `${sectionId}-body`;
  return (
    <section id={sectionId} data-testid={testId} data-expanded={expanded ? "true" : "false"} className="mb-6 scroll-mt-4 max-lg:mb-5">
      <h2 className={cn("text-muted-foreground text-[11px] max-lg:text-xs font-semibold tracking-[0.1em] uppercase", expanded && "mb-2")}>
        <button
          type="button"
          data-testid="settings-section-toggle"
          data-section={sectionId}
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => disclosure.toggle(sectionId)}
          className={cn(DISCLOSURE_BUTTON, "min-h-7 tracking-[inherit] uppercase")}
        >
          <DisclosureChevron expanded={expanded} />
          {icon}
          {title}
        </button>
      </h2>
      <div
        id={bodyId}
        hidden={!expanded}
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
