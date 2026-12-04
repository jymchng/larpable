// @vitest-environment jsdom
/**
 * The two things the `panes-row` refactor broke silently, and the guards that would have caught them.
 *
 * Both are the same failure shape: a rule or a branch was attached to a DOM shape that changed
 * underneath it. Nothing errored. No test failed. The CSS kept parsing and the covered behaviour
 * kept working, so the loss was invisible until someone measured:
 *
 *  1. `[data-inspector-open="true"] > [data-pane="agent"]` — a direct child of `main` — stopped
 *     matching when the panes moved one level down into `panes-row`. The agent's basis kept its
 *     flat 50 %, so at a 1024 px window with the inspector open the preview measured **28 px**
 *     instead of 184. That is the exact bug the rule was written, with a comment, to prevent.
 *  2. On a phone, `build` and `processes` are views whose every pane is hidden by the stage
 *     allow-list — the bottom region is their whole face — but the row wrapper still claimed
 *     `flex: 1 1 0%`, so at 390x844 the panel got 365 px of an 774 px stage and the top half of
 *     the screen was blank. The stylesheet's own comment said "a phone painting the process
 *     manager must not have the panes' row claim the whole stage"; it did anyway.
 *
 * jsdom has no layout, so these assert the *rules* — that a selector still names the element that
 * exists, and that the yielding rule exists at all — with the browser numbers recorded in
 * `docs/evidence/prd08-processes-panel.md`.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { targetNeedsBottomBand } from "../src/ui/dashboard";

const CSS = readFileSync(join(import.meta.dirname, "../src/ui/globals.css"), "utf8");

/** Strip comments so a selector quoted in prose cannot satisfy an assertion. */
const RULES = CSS.replace(/\/\*[\s\S]*?\*\//g, "");

/**
 * Does any `display: none` rule target the row *itself* for this tools-view?
 *
 * The distinction this has to make, and the reason it parses selector lists instead of running one
 * regex: the stage allow-list hides the *panes inside* the row (`> [data-testid="panes-row"] >
 * [data-pane]`), which is correct and must not count. Only a selector that ends at the row —
 * nothing after it — is the row yielding the stage.
 */
function hidesRowFor(view: string): boolean {
  const suffix = `[data-stage="tools"][data-tools-view="${view}"] > [data-testid="panes-row"]`;
  for (const match of RULES.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const [, selectors, body] = match;
    if (!/display:\s*none/.test(body)) continue;
    const endsAtRow = selectors
      .split(",")
      .map((selector) => selector.trim().replace(/\s+/g, " "))
      .some((selector) => selector === suffix);
    if (endsAtRow) return true;
  }
  return false;
}

describe("the inspector split rule", () => {
  it("names the panes-row level, not only the old direct child", () => {
    // The panes are children of `panes-row` now. A rule that only says `> [data-pane="agent"]`
    // matches nothing, silently. Measured in Chromium:
    //   old form alone -> 0 matches; with the row form -> 1 match; preview 28px -> 184px @1024.
    // Scope to one rule: its selector list *and* its declaration block, so a comma-separated
    // neighbour that happens to set something else cannot satisfy this.
    const rules = [...RULES.matchAll(/\[data-inspector-open="true"\][^{]*\{[^}]*\}/g)].map((m) => m[0]);
    expect(rules.length).toBeGreaterThan(0);
    const namesRowLevel = rules.some(
      (rule) =>
        rule.includes('> [data-testid="panes-row"] > [data-pane="agent"]') &&
        rule.includes("flex-basis: calc((100% - 19rem - 0.5rem)"),
    );
    expect(namesRowLevel).toBe(true);
  });

  it("still sets the basis the comment promises", () => {
    expect(RULES).toContain("calc((100% - 19rem - 0.5rem) * var(--agent-share, 0.5))");
  });
});

describe("the phone stage split", () => {
  it("makes the row yield the stage to views that render nothing into it", () => {
    // `build` and `processes` render only into the bottom region; `menu` renders only into
    // `[data-pane="tools-menu"]`, which is a *sibling* of the row, not a child. In all three every
    // pane inside the row is hidden, so the row is an empty half-screen. Measured at 390x844:
    // the launcher pane started at y=409 of 844 — every Tools row pushed into the bottom half.
    for (const view of ["build", "processes", "menu"] as const) {
      expect(
        hidesRowFor(view),
        `no rule hides the panes-row itself for tools-view="${view}"`,
      ).toBe(true);
    }
  });

  it("does not hide the row for the one view that does live in it", () => {
    // `inspector` renders into `[data-pane="inspector"]`, which IS inside the row, so hiding the
    // row would hide the tool. This guard is the negative case for the rule above.
    for (const view of ["inspector"] as const) {
      expect(hidesRowFor(view), `tools-view="${view}" hides the panes-row, which lives in it`).toBe(false);
    }
  });
});

describe("jumping to a target that lives in the bottom band", () => {
  it("opens the band for Processes, not only for Build", () => {
    // This branch lived inline in `App.tsx` with no coverage: dropping `target === "processes"`
    // left 44 tests green, and on a laptop that line decides whether clicking the sidebar's
    // Processes row shows the panel or shows nothing change at all.
    expect(targetNeedsBottomBand("processes", false)).toEqual({ needsBand: true, shouldOpen: true });
    expect(targetNeedsBottomBand("build", false)).toEqual({ needsBand: true, shouldOpen: true });
  });

  it("leaves targets that do not live in the band alone", () => {
    // Files and Changes open the inspector; Agent, Preview and Terminal are stages.
    for (const target of ["agent", "preview", "files", "terminal", "tools", "changes"]) {
      expect(targetNeedsBottomBand(target, false), target).toEqual({ needsBand: false, shouldOpen: false });
    }
  });

  it("does not rewrite the preference when the band is already open", () => {
    expect(targetNeedsBottomBand("processes", true)).toEqual({ needsBand: true, shouldOpen: false });
    expect(targetNeedsBottomBand("build", true)).toEqual({ needsBand: true, shouldOpen: false });
  });
});

describe("the Tools launcher's vertical position", () => {
  it("renders in the top half of the stage, not the bottom", () => {
    // The launcher pane is a sibling of the row, so the row must yield for `menu` too — otherwise
    // the pane is pushed into the bottom half: measured y=409 of an 844px screen, which reads as
    // "all the accordions are bottom aligned". This asserts the rule; the geometry is in
    // `scripts/probe-tools-menu-align.mjs`.
    expect(hidesRowFor("menu")).toBe(true);
  });
});
