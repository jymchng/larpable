/**
 * The app's surfaces, and how a link names one.
 *
 * The information-architecture remediation (docs/ui-information-architecture.md) reorganises
 * the app around five principal destinations — Home, Projects, Templates, Workspace and
 * Settings. Templates is a view of Home (the landing page scrolled to the gallery),
 * so it is not its own surface here. Connectors (PRD 05) joined later: the user's MCP
 * servers, their connections and the connector activity log.
 *
 * The workspace keeps every surface mounted — the same trick the phone's stage switcher
 * uses (`src/ui/stage.ts`) — so switching surfaces can never drop a streaming reply, a
 * build in flight, the terminal or the conversation.
 *
 * What is deliberately *not* here: the hiding itself. The shell (`app-shell.tsx`) renders
 * all the surfaces and the CSS decides which one is on screen, keyed on a `data-surface`
 * attribute, exactly as the mobile stage does with `data-stage`.
 */

/** The surfaces, in the order the sidebar lists them. */
export type SurfaceKind = "landing" | "projects" | "workspace" | "connectors" | "settings";

export const SURFACES: readonly SurfaceKind[] = [
  "landing",
  "projects",
  "workspace",
  "connectors",
  "settings",
];

/** The short word each surface is known by in the navigation. */
export const SURFACE_LABEL: Record<SurfaceKind, string> = {
  landing: "Home",
  projects: "Projects",
  workspace: "Workspace",
  connectors: "Connectors",
  settings: "Settings",
};

/** What navigating there does, for `aria-label` and for the collapsed sidebar's tooltips. */
export const SURFACE_HINT: Record<SurfaceKind, string> = {
  landing: "Describe a website and create a project",
  projects: "Find, open, rename or delete a project",
  workspace: "Build with the agent and preview the site",
  connectors: "Connect apps and MCP servers to the agent",
  settings: "Configure providers, preview and appearance",
};

/** The surface a fresh page opens on. Creation is the entry point, not the tools. */
export const DEFAULT_SURFACE: SurfaceKind = "landing";

/** A value from a DOM attribute or a URL: is it one of ours? */
export function isSurface(value: unknown): value is SurfaceKind {
  return (
    value === "landing" ||
    value === "projects" ||
    value === "workspace" ||
    value === "connectors" ||
    value === "settings"
  );
}

/**
 * The surface a `?surface=` link asks for, or the default.
 *
 * Anything unrecognised is the default rather than an error: a URL is user input, and a
 * mistyped query string should open the app, not a blank page. The workspace's own
 * `?pane=` deep link (`src/ui/stage.ts`) keeps working underneath this one.
 */
export function surfaceFromSearch(search: string): SurfaceKind {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const value = params.get("surface");
  return isSurface(value) ? value : DEFAULT_SURFACE;
}

/*
 * Settings sections.
 *
 * The workspace cog no longer opens its own copy of the settings forms (that was the
 * duplication the remediation removed): it navigates to Settings and names the section the
 * user is asking about. The section is URL-addressable — `?surface=settings&section=ai` —
 * so the navigation is a real deep link, shareable and restorable, not a hidden state.
 */

/**
 * The canonical Settings sections, in page order: the appearance and workspace defaults
 * (General), the workspace code editor (Editor), the model and its tools (AI), delegation to
 * subagents (Agents, PRD 09 §15), the preview fields, the machine's own facts (Diagnostics) and
 * the version/security notes (Advanced).
 */
export type SettingsSection =
  | "general"
  | "editor"
  | "ai"
  | "agents"
  | "preview"
  | "diagnostics"
  | "advanced";

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  "general",
  "editor",
  "ai",
  "agents",
  "preview",
  "diagnostics",
  "advanced"];

/** The section Settings opens on when a link names none. */
export const DEFAULT_SETTINGS_SECTION: SettingsSection = "general";

/**
 * Does this look like a Settings section? Derived from `SETTINGS_SECTIONS` rather than written
 * out again: a hand-maintained disjunction is one more place to remember when a section is
 * added, and the failure is silent (the new section simply never becomes linkable).
 */
export function isSettingsSection(value: unknown): value is SettingsSection {
  return typeof value === "string" && (SETTINGS_SECTIONS as readonly string[]).includes(value);
}

/**
 * The section a `?section=` link asks for, or the default. Unknown values fall back
 * rather than error, for the same reason `surfaceFromSearch` does.
 */
export function settingsSectionFromSearch(search: string): SettingsSection {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const value = params.get("section");
  return isSettingsSection(value) ? value : DEFAULT_SETTINGS_SECTION;
}
