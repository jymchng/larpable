// @vitest-environment jsdom
/**
 * The chrome rules that only exist to answer requests about what should *not* be drawn:
 *
 * 1. The landing page's header carries no rule under it ("remove the line before the sidebar
 *    toggle and Larpable header"), while the other surfaces keep theirs — they are ordinary
 *    list pages whose content starts right at that edge.
 * 2. The live chat status line has no rule under it either, and its words animate while a run
 *    is active and stand still when it is not.
 *
 * Both live in `globals.css`, so these assertions read the stylesheet the way
 * `mobile-chrome.test.tsx` does: the same file the browser receives. The runtime half — which
 * class the chat panel actually emits — is asserted in `chat-panel.test.tsx`.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "../src/ui/globals.css"), "utf8");

describe("the header rule", () => {
  it("is removed on the landing page only", () => {
    // The rule that does it, scoped to the landing surface.
    expect(css).toMatch(/\[data-surface="landing"\] header\[data-shell-chrome\] \{\s*border-bottom-width: 0;\s*\}/);
    // The workspace keeps its own answer (the whole bar steps aside there).
    expect(css).toMatch(/\[data-surface="workspace"\] header\[data-shell-chrome\] \{\s*display: none;\s*\}/);
    // And the other surfaces are not touched by a blanket rule: the only selector that removes
    // the rule names the landing surface.
    const removals = css.match(/^[^\n{}]*\{[^}]*border-bottom-width: 0;[^}]*\}/gm) ?? [];
    expect(removals.filter((rule) => rule.includes("header[data-shell-chrome]"))).toHaveLength(1);
    expect(removals.find((rule) => rule.includes("header[data-shell-chrome]"))).toContain(
      '[data-surface="landing"]',
    );
  });
});

describe("the live status line", () => {
  it("animates the words and the dots without moving the layout", () => {
    expect(css).toContain(".chat-status-live__sweep");
    expect(css).toContain("@keyframes chat-status-sweep");
    expect(css).toContain(".chat-status-live__dots > i");
    expect(css).toContain("@keyframes chat-status-dot");
    // The sweep travels over the glyphs themselves, so no box behind the text can be mistaken
    // for a progress bar.
    expect(css).toMatch(/\.chat-status-live__sweep \{[\s\S]*?background-clip: text;/);
    // Only opacity/background-position/transform animate: a status row that changed its size
    // would shift the transcript under the reader's eyes.
    for (const name of ["chat-status-sweep", "chat-status-dot"]) {
      const start = css.indexOf(`@keyframes ${name} {`);
      const end = css.indexOf("\n}", start);
      const block = css.slice(start, end);
      expect(block, name).not.toContain("width");
      expect(block, name).not.toContain("height");
    }
  });

  it("stands still for a user who asked for less motion", () => {
    const start = css.indexOf("@media (prefers-reduced-motion: reduce)", css.indexOf("@keyframes chat-status-dot"));
    const block = css.slice(start, start + 500);
    expect(block).toContain(".chat-status-live__sweep");
    expect(block).toContain("background: none;");
    expect(block).toContain("-webkit-text-fill-color: currentColor;");
    // The animation is what carries the dim state, so stopping it must restore full ink rather
    // than freeze the dots at the animation's dimmest frame.
    expect(block).toMatch(/\.chat-status-live__dots > i \{[\s\S]*?animation: none;[\s\S]*?opacity: 1;/);
  });
});
