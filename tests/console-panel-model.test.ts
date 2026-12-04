/**
 * `src/ui/console-panel-model.ts` — the Console panel's decisions (PRD 07 P6 click-through).
 *
 * The rule that matters: a row opens a file only when a source map produced a real path. Everything else
 * shows the generated location and does nothing on click, because opening a guessed file at a guessed
 * line is a wrong answer presented as navigation.
 */

import { describe, expect, it } from "vitest";

import type { ConsoleEntry } from "../src/preview/capture";
import {
  describeConsoleSummary,
  describeRowLocation,
  rowAction,
  toConsoleRows,
  type ConsoleRow,
} from "../src/ui/console-panel-model";

function entry(overrides: Partial<ConsoleEntry> = {}): ConsoleEntry {
  return { level: "error", text: "boom", source: "assets/app.js:1:88123", at: 0, ...overrides };
}

const resolved = { file: "src/App.tsx", line: 31, column: 7, name: null };

describe("rows carry both locations, generated first", () => {
  it("shows the generated location and appends the mapped one", () => {
    const [row] = toConsoleRows([entry()], () => resolved);
    expect(describeRowLocation(row!)).toBe("assets/app.js:1:88123 → src/App.tsx:31:7");
  });

  it("shows only the generated location when the map could not resolve it", () => {
    // The evidence is still shown; only the inference is absent. Hiding the generated location would
    // remove the one fact that came from the page.
    const [row] = toConsoleRows([entry()], () => null);
    expect(describeRowLocation(row!)).toBe("assets/app.js:1:88123");
  });

  it("says nothing about location when the page gave none", () => {
    const [row] = toConsoleRows([entry({ source: null })], () => resolved);
    expect(describeRowLocation(row!)).toBeNull();
  });

  it("does not ask the resolver about an entry with no source", () => {
    // Asking would invite the resolver to answer for a position it was never given.
    const asked: string[] = [];
    toConsoleRows([entry({ source: null })], (source) => {
      asked.push(source);
      return resolved;
    });
    expect(asked).toEqual([]);
  });

  it("keeps duplicate lines as separate rows", () => {
    // Two identical logs are two events. A content-keyed list would collapse them and the user could no
    // longer count how many times something happened.
    const rows = toConsoleRows([entry({ text: "hi" }), entry({ text: "hi" })], () => null);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.index).not.toBe(rows[1]!.index);
  });
});

describe("clicking opens a file only on a real mapping", () => {
  const row = (source: ConsoleRow["source"], generated: string | null = "assets/app.js:1:1"): ConsoleRow => ({
    index: 0,
    level: "error",
    text: "x",
    generated,
    source,
  });

  it("opens the mapped file at the mapped line", () => {
    expect(rowAction(row(resolved))).toEqual({ kind: "open", path: "src/App.tsx", line: 31 });
  });

  it("does nothing when there is no mapping, and says why", () => {
    // The central refusal: `assets/app.js:1:88123` is a real place in the bundle and not a place a person
    // can work. Opening `src/index.tsx` as a best guess would be the plausible lie.
    const action = rowAction(row(null));
    expect(action.kind).toBe("none");
    if (action.kind === "none") expect(action.reason).toContain("guess");
  });

  it("distinguishes 'no mapping' from 'the page gave no location'", () => {
    const noLocation = rowAction(row(null, null));
    const noMapping = rowAction(row(null, "assets/app.js:1:1"));
    expect(noLocation.kind).toBe("none");
    if (noLocation.kind === "none" && noMapping.kind === "none") {
      expect(noLocation.reason).not.toBe(noMapping.reason);
      expect(noLocation.reason).toContain("did not say where");
    }
  });

  it("refuses an empty path from a map, rather than opening the workspace root", () => {
    const action = rowAction(row({ file: "", line: 1, column: 1, name: null }));
    expect(action.kind).toBe("none");
  });

  it("opens at line 1 when the mapping says line 1", () => {
    // A guard against a falsy-line bug: `line: 0` would mean "top of file" and lose the position.
    const action = rowAction(row({ file: "src/a.ts", line: 1, column: 1, name: null }));
    expect(action).toEqual({ kind: "open", path: "src/a.ts", line: 1 });
  });
});

describe("the summary counts the rows it was given", () => {
  it("says so when nothing was logged", () => {
    expect(describeConsoleSummary([])).toContain("logged nothing");
  });

  it("counts messages and errors", () => {
    const rows = toConsoleRows(
      [entry({ level: "error" }), entry({ level: "log" }), entry({ level: "error" })],
      () => null,
    );
    expect(describeConsoleSummary(rows)).toBe("3 messages, 2 errors");
  });

  it("states the mapped count only when something is mapped", () => {
    // "0 with source" would be noise on every build without maps; absence of the phrase means none,
    // and the count appears when maps are contributing, so a broken map is distinguishable from none.
    const none = toConsoleRows([entry(), entry()], () => null);
    expect(describeConsoleSummary(none)).not.toContain("with source");

    const some = toConsoleRows([entry(), entry()], () => resolved);
    expect(describeConsoleSummary(some)).toContain("2 with source");
  });

  it("uses a singular form for one message and one error", () => {
    const rows = toConsoleRows([entry()], () => null);
    expect(describeConsoleSummary(rows)).toBe("1 message, 1 error");
  });
});
