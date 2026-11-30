/**
 * The app's surfaces, and how a link names one.
 *
 * The redesign reorganises the app into three primary surfaces (UI PRD §3): the landing
 * page (the Lovable-style creation experience), the project workspace (chat + preview +
 * inspector) and the settings page. The workspace keeps every pane mounted — the same
 * trick the phone's stage switcher uses (`src/ui/stage.ts`) — so switching surfaces can
 * never drop a streaming reply, a build in flight or the conversation, which §7.8 makes a
 * requirement rather than a hope.
 *
 * What is deliberately *not* here: the hiding itself. The shell (`app-shell.tsx`) renders
 * all three surfaces and the CSS decides which one is on screen, keyed on a `data-surface`
 * attribute, exactly as the mobile stage does with `data-stage`.
 */

/** The three surfaces, in the order the sidebar lists them. */
export type SurfaceKind = "landing" | "workspace" | "settings";

export const SURFACES: readonly SurfaceKind[] = ["landing", "workspace", "settings"];

/** The short word each surface is known by in the navigation. */
export const SURFACE_LABEL: Record<SurfaceKind, string> = {
  landing: "Home",
  workspace: "Workspace",
  settings: "Settings",
};

/** What navigating there does, for `aria-label` and for the collapsed sidebar's tooltips. */
export const SURFACE_HINT: Record<SurfaceKind, string> = {
  landing: "Describe a website and create a project",
  workspace: "Build with the agent and preview the site",
  settings: "Configure providers, preview and appearance",
};

/** The surface a fresh page opens on. Creation is the entry point, not the tools. */
export const DEFAULT_SURFACE: SurfaceKind = "landing";

/** A value from a DOM attribute or a URL: is it one of ours? */
export function isSurface(value: unknown): value is SurfaceKind {
  return value === "landing" || value === "workspace" || value === "settings";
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
