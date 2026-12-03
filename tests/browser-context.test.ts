/**
 * The preview as composer context (PRD 07 §9.3, §10).
 *
 * The security property is the one worth testing hardest: §10 says inspection must never expose
 * credentials or headers, and a URL's query string is where tokens actually end up. These tests pin
 * that the query and fragment are gone rather than "redacted", since redaction depends on guessing
 * which parameter names are dangerous.
 */

import { describe, expect, it } from "vitest";

import {
  BROWSER_CONTEXT_LIMITS,
  browserMentionAt,
  browserMentionSuggestion,
  describePageContext,
  isBrowserMention,
  safePageUrl,
  toPageContext,
  type BrowserPageContext,
} from "../src/composer/browser-context";

function page(overrides: Partial<BrowserPageContext> = {}): BrowserPageContext {
  return {
    url: "http://localhost:3000/settings",
    title: "Settings",
    outline: "main: Settings\nheading 2: Profile",
    controls: 4,
    viewport: { width: 1024, height: 768 },
    ...overrides,
  };
}

describe("safePageUrl", () => {
  it("drops the query string, which is where tokens live", () => {
    // Not "redacted": redaction implies the rest was checked and found clean, which is unknowable.
    expect(safePageUrl("http://localhost:3000/cb?code=abc123&state=x")).toBe("http://localhost:3000/cb");
  });

  it("drops the fragment, where implicit-flow tokens live", () => {
    expect(safePageUrl("http://localhost:3000/#access_token=secret")).toBe("http://localhost:3000/");
  });

  it("drops user:password credentials embedded in the URL", () => {
    expect(safePageUrl("http://user:pass@localhost:3000/x")).toBe("http://localhost:3000/x");
  });

  it("keeps the path, which is the part that identifies the page", () => {
    expect(safePageUrl("http://localhost:3000/a/b/c")).toBe("http://localhost:3000/a/b/c");
  });

  it("strips query and fragment from something that is not a parseable URL", () => {
    expect(safePageUrl("/settings?token=x#y")).toBe("/settings");
  });

  it("returns an empty string for whitespace, so a caller can treat it as 'no page'", () => {
    expect(safePageUrl("   ")).toBe("");
  });

  it("bounds a very long URL rather than pasting it whole", () => {
    const long = `http://localhost:3000/${"a".repeat(2000)}`;
    const safe = safePageUrl(long);
    expect(safe.length).toBeLessThanOrEqual(BROWSER_CONTEXT_LIMITS.urlChars);
    expect(safe.endsWith("…")).toBe(true);
  });
});

describe("toPageContext", () => {
  it("is null when there is no page", () => {
    expect(toPageContext(null)).toBeNull();
  });

  it("is null for about:blank, which is a frame without a document rather than a page", () => {
    expect(toPageContext(page({ url: "about:blank" }))).toBeNull();
  });

  it("bounds the outline instead of sending a sitemap", () => {
    const huge = "heading: x\n".repeat(5000);
    const context = toPageContext(page({ outline: huge }));
    expect(context?.outline.length).toBeLessThanOrEqual(BROWSER_CONTEXT_LIMITS.outlineChars);
  });

  it("bounds the title to a phrase", () => {
    const context = toPageContext(page({ title: "t".repeat(1000) }));
    expect(context?.title.length).toBeLessThanOrEqual(BROWSER_CONTEXT_LIMITS.titleChars);
  });

  it("collapses whitespace in the title so it cannot break the envelope's line structure", () => {
    const context = toPageContext(page({ title: "a\n\nb\t\tc" }));
    expect(context?.title).toBe("a b c");
  });

  it("has already removed the query by the time it is a context object", () => {
    const context = toPageContext(page({ url: "http://localhost:3000/x?token=abc" }));
    expect(context?.url).toBe("http://localhost:3000/x");
    expect(JSON.stringify(context)).not.toContain("abc");
  });
});

describe("describePageContext", () => {
  it("states the URL, title, viewport and control count", () => {
    const text = describePageContext(page());
    expect(text).toContain("http://localhost:3000/settings");
    expect(text).toContain("Title: Settings");
    expect(text).toContain("Viewport: 1024x768");
    expect(text).toContain("Interactive controls: 4");
    expect(text).toContain("Outline:");
  });

  it("says a page has no outline rather than leaving it blank", () => {
    // A blank section reads as "the tool failed"; the sentence is the honest answer.
    const text = describePageContext(page({ outline: "", controls: 0 }));
    expect(text).toContain("no headings, landmarks or controls");
  });

  it("omits the viewport line when the size is unknown, rather than printing 0x0", () => {
    const text = describePageContext(page({ viewport: null }));
    expect(text).not.toContain("Viewport:");
  });

  it("omits the control count when there are none, rather than saying 0", () => {
    expect(describePageContext(page({ controls: 0 }))).not.toContain("Interactive controls:");
  });
});

describe("the @browser mention", () => {
  it("is recognised at the caret", () => {
    expect(browserMentionAt("look at @brow", 14)?.word).toBe("brow");
  });

  it("is not recognised inside a word, so me@browser is not a mention", () => {
    // Same rule as `mentionAt`: an `@` counts at the start of the text or after whitespace.
    expect(browserMentionAt("me@browser", 10)).toBeNull();
  });

  it("accepts the three synonyms", () => {
    for (const word of ["browser", "page", "preview", "Browser"]) {
      expect(isBrowserMention(word)).toBe(true);
    }
  });

  it("refuses a package name that merely starts the same way", () => {
    // `@browserify` is a real package; offering the preview for it would be wrong.
    expect(isBrowserMention("browserify")).toBe(false);
  });

  it("offers one entry, because the synonyms are the same outcome", () => {
    const suggestion = browserMentionSuggestion();
    expect(suggestion.path).toBe("browser");
    expect(suggestion.kind).toBe("browser");
    expect(suggestion.note).toContain("preview");
  });
});
