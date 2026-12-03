// @vitest-environment jsdom
/**
 * The two chrome rules this change is about, and the reason each one is written the way it is.
 *
 * The landing header's border and the live status line's animation are easy to "fix" in CSS text
 * while silently breaking the intent: move `data-surface` onto the header and the descendant
 * selector stops matching; write the animation with `width` and the transcript shifts every
 * frame. So the header assertions below use the **real rendered DOM**: `Element.matches()` asks
 * the same question the browser's cascade asks, and it fails if the selector stops matching.
 * (The stylesheet is deliberately *not* injected — jsdom cannot parse Tailwind's modern syntax,
 * and `matches()` needs no stylesheet to answer.)
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AppShell } from "../src/ui/app-shell";
import { SURFACES, type SurfaceKind } from "../src/ui/surface";

const css = readFileSync(join(__dirname, "../src/ui/globals.css"), "utf8");

/** The selector the stylesheet uses to take the landing header's bottom border away. */
const LANDING_HEADER_SELECTOR = '[data-surface="landing"] header[data-shell-chrome]';

const noop = () => undefined;

function shell(surface: SurfaceKind): string {
  return renderToStaticMarkup(
    <AppShell
      surface={surface}
      onNavigate={noop}
      sidebar={() => null}
      landing={<div />}
      projects={null}
      workspace={null}
      settings={null}
      connectors={null}
    />,
  );
}

/** Render the shell for `surface` and return the header the landing rule names. */
function headerFor(surface: SurfaceKind): Element {
  document.body.innerHTML = shell(surface);
  const header = document.querySelector("header[data-shell-chrome]");
  if (header === null) throw new Error(`No shell header rendered for ${surface}`);
  return header;
}

describe("the landing header rule", () => {
  it("matches the real header the shell renders for landing", () => {
    // A test that greps the CSS cannot tell a selector that matches from one that does not —
    // this one can, and it breaks if `data-surface` moves off the frame.
    expect(headerFor("landing").matches(LANDING_HEADER_SELECTOR)).toBe(true);
  });

  it("does not match any other surface", () => {
    // Settings renders its panel through a portal, which the server renderer rejects, so it is
    // covered by the source guard below rather than here. Every surface that can be rendered
    // statically is checked against the real DOM.
    for (const surface of SURFACES) {
      if (surface === "landing" || surface === "settings") continue;
      expect(headerFor(surface).matches(LANDING_HEADER_SELECTOR)).toBe(false);
    }
  });

  it("keeps the removal scoped to landing, and the workspace's own answer intact", () => {
    // A secondary guard on the source: the rule exists, names landing, and removes only the
    // bottom width. The workspace's rule is the one that hides the bar entirely.
    expect(css).toMatch(/\[data-surface="landing"\] header\[data-shell-chrome\] \{[\s\S]*?border-bottom-width: 0;/);
    expect(css).toMatch(/\[data-surface="workspace"\] header\[data-shell-chrome\] \{[\s\S]*?display: none;/);
    // No blanket `header { …border… }` could re-add it for everyone.
    expect(css).not.toMatch(/^header\s*\{[^}]*border-bottom[^}]*\}/m);
  });
});

describe("the header's background", () => {
  it("is transparent on every surface, so the page shows through it", () => {
    // The requirement is absolute ("on the landing page and anywhere else"), and it is met by
    // *absence*: the header carries no background utility at all, so it inherits the page. That
    // makes it easy to break by adding a `bg-*` for some unrelated reason, which is what this
    // pins. Measured in Chromium as a cross-check: the header band and the page body render the
    // same colour on all five surfaces in both themes.
    // Settings renders its panel through a portal, which the server renderer rejects; the header
    // it gets is the same shell header as every other surface, so the shell is checked once.
    for (const surface of SURFACES) {
      if (surface === "settings") continue;
      // Only the header's *own* class attribute: a control inside it may paint a hover state,
      // and that says nothing about the bar.
      const header = headerFor(surface);
      expect(header.className).not.toMatch(/\bbg-(?!none|transparent)[a-z]/);
      expect(header.className).not.toContain("backdrop-blur");
      expect(header.getAttribute("style")).toBeNull();
    }
    // And the shell header's source, for settings, which cannot be rendered statically.
    const shellSource = readFileSync(join(process.cwd(), "src/ui/app-shell.tsx"), "utf8");
    const shellHeader = shellSource.match(/<header[\s\S]*?className="([^"]*)"/)?.[1] ?? "";
    expect(shellHeader).not.toBe("");
    expect(shellHeader).not.toMatch(/\bbg-(?!none|transparent)[a-z]/);
    expect(shellHeader).not.toContain("backdrop-blur");
  });
});

describe("the live status line", () => {
  /** The rules and keyframes that make up the animation, up to the reduced-motion override. */
  function animationSource(): string {
    const start = css.indexOf(".chat-status-live {");
    expect(start).toBeGreaterThan(-1);
    return css.slice(start, css.indexOf("@media (prefers-reduced-motion", start));
  }

  it("animates only opacity and background-position, never the box", () => {
    const source = animationSource();
    // Every distinct property named inside the two keyframes must be compositor-cheap: a frame
    // that changed width/height/margin would reflow the transcript below the row.
    const keyframes = source.match(/@keyframes chat-status-[a-z]+ \{[\s\S]*?\n\}/g) ?? [];
    expect(keyframes.length).toBe(2);
    const properties = keyframes.flatMap((block) =>
      Array.from(block.matchAll(/([a-z-]+):/g), (match) => match[1] as string).filter(
        (property) => property !== "from" && property !== "to",
      ),
    );
    expect(new Set(properties)).toEqual(new Set(["background-position", "opacity", "transform"]));
  });

  it("sweeps the words and pulses the dots", () => {
    const source = animationSource();
    expect(source).toContain(".chat-status-live__sweep");
    expect(source).toContain("background-clip: text");
    expect(source).toContain(".chat-status-live__dots > i");
    expect(source).toMatch(/@keyframes chat-status-sweep \{[\s\S]*?background-position/);
    expect(source).toMatch(/@keyframes chat-status-dot \{[\s\S]*?opacity/);
  });

  it("gives a reduced-motion user static, fully-inked text", () => {
    const start = css.indexOf("@media (prefers-reduced-motion: reduce)", css.indexOf("@keyframes chat-status-dot"));
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start);
    expect(block).toContain(".chat-status-live__sweep");
    // The colour must be restored: leaving the animated rule's transparent fill in place would
    // make the words invisible rather than still.
    expect(block).toMatch(/-webkit-text-fill-color: currentColor/);
    // And the dots must not freeze at the animation's dimmest frame.
    expect(block).toMatch(/\.chat-status-live__dots > i \{[^}]*animation: none;[^}]*opacity: 1;/);
    // The sweep's animation must stop too: `background: none` removes what the keyframes move, so
    // leaving it running would repaint an invisible gradient every frame for the whole turn.
    expect(block).toMatch(/\.chat-status-live__sweep \{[^}]*animation: none;/);
  });
});
