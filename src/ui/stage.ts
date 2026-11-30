/**
 * Which pane a phone shows, and how a link can name it.
 *
 * On a laptop the window is wide enough for the workspace's columns to be visible at once:
 * the agent (with its terminal) on the left, the preview on the right, the inspector beside
 * them. A phone is not a narrow laptop. Two 400-px-tall panes stacked in a 844-px window
 * gives the transcript four lines and the preview a crop of a website; both are unusable.
 *
 * So below the laptop breakpoint the workspace shows *one primary surface at a time* and
 * navigates between them from a bottom bar. The v0.4 vocabulary has five stages, because
 * the phone's audit found two capabilities the three-stage version buried:
 *
 * - **`files`** — the file tree was reachable only inside "Tools", which made the single
 *   most-visited reference surface a two-tap destination with the wrong neighbours. It is
 *   now a primary destination of its own (bottom bar, third slot).
 * - **`terminal`** — the terminal shared the agent pane with the conversation at a 50/50
 *   split, which on a phone made both halves too small to work in. It is now its own
 *   focused stage. The element does **not** move in the DOM: it stays inside the agent
 *   pane (moving a live pty between parents tears the session down) and the stylesheet
 *   shows only the terminal region for the stage's duration.
 *
 * `tools` remains the home of the secondary surfaces — changes, build output, and the way
 * to System Status — reached from the bottom bar's fourth slot.
 *
 * What is deliberately *not* here: the hiding itself. That is one media query in
 * `globals.css` keyed on `data-stage`, so the rule is the browser's and it applies before
 * hydration, cannot get out of step with a React render, and degrades to the stacked
 * layout the markup describes, which is usable rather than blank. The stage is still
 * React state, because a press has to change it; the *consequence* is CSS.
 */

export type PaneStage = "agent" | "preview" | "files" | "terminal" | "tools";

/**
 * The stages, in the order the workspace's navigation presents them: the bottom bar
 * carries the four primary destinations, and `terminal` — a full primary surface in its
 * own right — is reached from the Tools menu and the drawer, where it sits with the other
 * secondary tools it shares a character with.
 */
export const PANE_STAGES: readonly PaneStage[] = ["agent", "preview", "files", "terminal", "tools"];

/** The bottom bar's four slots: the destinations a thumb switches between all session. */
export const WORKSPACE_NAV_STAGES: readonly PaneStage[] = ["agent", "preview", "files", "tools"];

/** The laptop breakpoint in CSS pixels: Tailwind's `lg` (64rem at a 16 px root). */
export const STAGE_BREAKPOINT_PX = 1024;

/** The word under the icon. Short enough for a 360 px screen, and the pane's own name. */
export const STAGE_LABEL: Record<PaneStage, string> = {
  agent: "Agent",
  preview: "Preview",
  files: "Files",
  terminal: "Terminal",
  tools: "Tools",
};

/** What the control does, for the `aria-label` that a screen reader announces. */
export const STAGE_HINT: Record<PaneStage, string> = {
  agent: "Show the agent conversation",
  preview: "Show the preview of the built site",
  files: "Show the project file explorer",
  terminal: "Show the terminal",
  tools: "Show changes, build output and other tools",
};

/** The stage a fresh page opens on. The conversation is the entry point, not the result. */
export const DEFAULT_STAGE: PaneStage = "agent";

/** A value from a DOM attribute or a URL: is it one of ours? */
export function isPaneStage(value: unknown): value is PaneStage {
  return (
    value === "agent" ||
    value === "preview" ||
    value === "files" ||
    value === "terminal" ||
    value === "tools"
  );
}

/**
 * The stage a `?pane=` link asks for, or the default.
 *
 * Anything unrecognised is the default rather than an error: a URL is user input, and a
 * mistyped query string should show the app, not a blank pane.
 */
export function stageFromSearch(search: string): PaneStage {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const value = params.get("pane");
  return isPaneStage(value) ? value : DEFAULT_STAGE;
}

/**
 * Whether `pane` is the one the stage is showing.
 *
 * Only the mobile layout reads this; on a laptop every pane is visible whatever the stage
 * says, which is why this is not used to skip rendering the other ones. Keeping all panes
 * mounted is what lets a streaming reply keep arriving while the user looks at the preview.
 */
export function stageShows(stage: PaneStage, pane: PaneStage): boolean {
  return stage === pane;
}

/**
 * Whether a viewport of this width is narrow enough to need the stage navigation.
 *
 * Used by the mobile-support notes, not by the layout: the layout is a media query, so it
 * follows the real window even when this module is never called.
 */
export function needsStageSwitch(width: number): boolean {
  return width < STAGE_BREAKPOINT_PX;
}
