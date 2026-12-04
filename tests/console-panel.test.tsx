/**
 * The Console panel's rendering (PRD 07 P6).
 *
 * ## Why this renders to static markup instead of firing a click
 *
 * This repository has no DOM event harness (no jsdom + testing-library; `tsx` suites use
 * `renderToStaticMarkup`). Rather than add a dependency for one panel, the click *decision* is tested
 * where it lives — `tests/console-panel-model.test.ts` covers `rowAction` exhaustively — and this file
 * proves the panel **renders the decision faithfully**: an openable row is enabled with a target, and an
 * unopenable one is disabled and inert.
 *
 * That split is deliberate and worth stating, because a rendering test that cannot click is weaker than
 * it looks. What it does establish is that the enabled/disabled state and the reason text come from
 * `rowAction`, so a row cannot look clickable while doing nothing.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ConsoleEntry } from "../src/preview/capture";
import { ConsolePanel } from "../src/ui/console-panel";
import { rowAction, toConsoleRows } from "../src/ui/console-panel-model";

function entry(overrides: Partial<ConsoleEntry> = {}): ConsoleEntry {
  return { level: "error", text: "boom", source: "assets/app.js:1:88123", at: 0, ...overrides };
}

const mapped = { file: "src/App.tsx", line: 31, column: 7, name: null };

const html = (entries: readonly ConsoleEntry[], resolve: () => typeof mapped | null): string =>
  renderToStaticMarkup(<ConsolePanel entries={entries} resolve={resolve} onOpen={() => {}} />);

describe("ConsolePanel renders what the model decided", () => {
  it("says so when the page logged nothing", () => {
    expect(html([], () => null)).toContain("logged nothing");
  });

  it("shows both the generated and the mapped location", () => {
    expect(html([entry()], () => mapped)).toContain("assets/app.js:1:88123");
    expect(html([entry()], () => mapped)).toContain("src/App.tsx:31:7");
  });

  it("shows the generated location even when unmapped, because it is the evidence", () => {
    const rendered = html([entry()], () => null);
    expect(rendered).toContain("assets/app.js:1:88123");
    expect(rendered).not.toContain("src/App.tsx");
  });

  it("disables the row when the map could not locate it", () => {
    // A clickable-looking row that does nothing is worse than a plain one, so the disabled attribute
    // comes from the same `rowAction` the click handler uses.
    const openable = html([entry()], () => mapped);
    const inert = html([entry()], () => null);
    expect(openable).not.toContain("disabled");
    expect(inert).toContain("disabled");
  });

  it("prints the level as a word, not only as a colour", () => {
    // Colour alone fails a colour-blind reader and a screenshot without colour.
    //
    // The assertion strips tags before matching, because the row carries `data-level="warn"` as an
    // attribute: a naive `toContain("warn")` passes even when the visible word is gone, which is exactly
    // the mutation this test exists to catch.
    const text = html([entry({ level: "warn" })], () => null).replace(/<[^>]*>/g, " ");
    expect(text).toContain("warn");
  });

  it("renders one row per entry, including duplicates", () => {
    const rendered = html([entry({ text: "same" }), entry({ text: "same" })], () => null);
    expect(rendered.match(/data-testid="console-row"/g)).toHaveLength(2);
  });

  it("counts the entries it was given", () => {
    expect(html([entry({ level: "error" }), entry({ level: "log" })], () => null)).toContain(
      "2 messages, 1 error",
    );
  });
});

describe("the click target a user would get", () => {
  it("is the mapped file and line, and nothing else", () => {
    // The assertion that matters for the feature, checked at the model so it is exact rather than a
    // string scrape of the markup.
    const [row] = toConsoleRows([entry()], () => mapped);
    expect(rowAction(row!)).toEqual({ kind: "open", path: "src/App.tsx", line: 31 });
  });

  it("does not exist for an unmapped row", () => {
    const [row] = toConsoleRows([entry()], () => null);
    expect(rowAction(row!).kind).toBe("none");
  });
});
