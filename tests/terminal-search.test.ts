import { describe, expect, it } from "vitest";

import {
  countMatches,
  describeMatches,
  findFirstMatchLine,
  findResults,
  isSearchable,
  RESULT_TEXT_LIMIT,
} from "../src/ui/terminal-search";

const LINES = [
  "$ bun run build",
  "error: cannot find module 'left-pad'",
  "ERROR: one more, shouted",
  "  compiling…",
  "error: cannot find module 'right-pad'",
  "done in 1.2s",
];

describe("isSearchable", () => {
  it("refuses an empty or blank query", () => {
    // The failure this prevents is not cosmetic: passed to the addon, an empty query matches
    // everywhere, so the whole scrollback paints as a "match" and the log becomes unreadable.
    expect(isSearchable("")).toBe(false);
    expect(isSearchable("   ")).toBe(false);
    expect(isSearchable("\t")).toBe(false);
  });

  it("accepts a single character", () => {
    expect(isSearchable("e")).toBe(true);
  });
});

describe("countMatches", () => {
  it("counts case-insensitively by default", () => {
    // Both the lowercase `error` lines and the shouted `ERROR` line.
    expect(countMatches(LINES, "error")).toBe(3);
  });

  it("counts only exact case when asked", () => {
    expect(countMatches(LINES, "error", { caseSensitive: true })).toBe(2);
    expect(countMatches(LINES, "ERROR", { caseSensitive: true })).toBe(1);
  });

  it("counts every occurrence on one line, not just the first", () => {
    // A test suite printing FAIL twenty times on one row is twenty matches.
    expect(countMatches(["FAIL FAIL FAIL"], "fail")).toBe(3);
  });

  it("does not overlap a match with itself", () => {
    // "aaa" for "aa" is one match at 0 and then the remainder cannot match again at 1, because a
    // reader sees two characters once, not twice.
    expect(countMatches(["aaa"], "aa")).toBe(1);
    expect(countMatches(["aaaa"], "aa")).toBe(2);
  });

  it("is zero for a query that is not searchable", () => {
    expect(countMatches(LINES, "")).toBe(0);
    expect(countMatches(LINES, "  ")).toBe(0);
  });

  it("terminates on an empty needle instead of looping forever", () => {
    // Found by mutation: making `isSearchable` return `true` did not fail a test — it hung the whole
    // runner for the full timeout, because `indexOf("", n)` always answers `n` so the scan below
    // never advances. A synchronous hang is worse than a wrong number: it takes the tab with it and
    // a timeout reports no failing test to look at. This pins the inner guard that makes the
    // failure mode a wrong answer instead.
    //
    // `isSearchable` is bypassed deliberately here: the point is what happens when the outer rule is
    // wrong, which is exactly the state the mutation created.
    expect(countMatches(["abc"], "")).toBe(0);
    expect(countMatches(["abc"], "   ")).toBe(0);
    expect(countMatches([], "")).toBe(0);
  });

  it("is zero when nothing matches", () => {
    expect(countMatches(LINES, "warning")).toBe(0);
  });

  it("does not match across a line boundary", () => {
    // `line end` + `line start` would read as "endline" if the lines were joined.
    expect(countMatches(["end", "line"], "endline")).toBe(0);
  });

  it("is zero for a query longer than any line", () => {
    expect(countMatches(["short"], "much longer than the line")).toBe(0);
  });
});

describe("findFirstMatchLine", () => {
  it("returns the index of the first matching line", () => {
    expect(findFirstMatchLine(LINES, "compiling")).toBe(3);
  });

  it("respects case sensitivity", () => {
    expect(findFirstMatchLine(LINES, "error", { caseSensitive: true })).toBe(1);
    expect(findFirstMatchLine(LINES, "ERROR", { caseSensitive: true })).toBe(2);
  });

  it("is -1 when nothing matches, or the query is unsearchable", () => {
    expect(findFirstMatchLine(LINES, "warning")).toBe(-1);
    expect(findFirstMatchLine(LINES, "")).toBe(-1);
  });
});

describe("findResults", () => {
  it("returns one row per matching line, with its index", () => {
    const results = findResults(LINES, "cannot find module");
    expect(results.map((result) => result.line)).toEqual([1, 4]);
    expect(results[0]?.text).toContain("left-pad");
    expect(results[1]?.text).toContain("right-pad");
  });

  it("is bounded, so a broad query cannot render thousands of rows", () => {
    const many = Array.from({ length: 500 }, (_, index) => `error ${String(index)}`);
    expect(findResults(many, "error", { limit: 10 })).toHaveLength(10);
    // The default bound is finite too, not "all of them".
    expect(findResults(many, "error")).toHaveLength(50);
  });

  it("cuts a long line rather than handing a paragraph to the list", () => {
    const [result] = findResults([`error: ${"x".repeat(RESULT_TEXT_LIMIT * 2)}`], "error");
    expect(result?.text.length).toBe(RESULT_TEXT_LIMIT + 1); // the ellipsis
    expect(result?.text.endsWith("…")).toBe(true);
  });

  it("trims surrounding whitespace, which is what a reader wants to see", () => {
    expect(findResults(["    error here    "], "error")[0]?.text).toBe("error here");
  });

  it("is empty for an unsearchable query", () => {
    expect(findResults(LINES, "")).toEqual([]);
    expect(findResults(LINES, " ")).toEqual([]);
  });
});

describe("describeMatches", () => {
  it("says nothing when there is no query", () => {
    // Silence, not "0 matches": the bar has not been asked anything yet.
    expect(describeMatches(0, "")).toBe("");
    expect(describeMatches(0, "  ")).toBe("");
  });

  it("distinguishes none, one and many", () => {
    expect(describeMatches(0, "error")).toBe("No matches for “error”");
    expect(describeMatches(1, "error")).toBe("1 match");
    expect(describeMatches(3, "error")).toBe("3 matches");
  });

  it("trims the query it quotes", () => {
    expect(describeMatches(0, "  error  ")).toBe("No matches for “error”");
  });
});
