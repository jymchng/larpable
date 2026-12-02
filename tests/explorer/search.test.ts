import { describe, expect, it } from "vitest";

import { DEFAULT_SEARCH_PREFERENCES } from "@/ui/explorer/persistence";
import { buildSearchOptions, groupResults, MAX_QUERY_LENGTH, parseExtensions, SEARCH_MAX_RESULTS, validateQuery } from "@/ui/explorer/search";

describe("search helpers", () => {
  it("parses extension filters", () => {
    expect(parseExtensions(".ts, tsx;  .md *.TS  bad/ext")).toEqual(["ts", "tsx", "md"]);
    expect(parseExtensions("")).toEqual([]);
  });

  it("validates queries", () => {
    expect(validateQuery("x".repeat(MAX_QUERY_LENGTH + 1), { regex: false })).toMatch(/at most/);
    expect(validateQuery("(", { regex: true })).toMatch(/regular expression/);
    expect(validateQuery("(", { regex: false })).toBeNull();
    expect(validateQuery("a+b", { regex: true })).toBeNull();
  });

  it("builds options, omitting empty scope and extensions", () => {
    expect(buildSearchOptions(DEFAULT_SEARCH_PREFERENCES, "")).toEqual({
      mode: "name",
      caseSensitive: false,
      regex: false,
      maxResults: SEARCH_MAX_RESULTS,
    });
    const controller = new AbortController();
    const options = buildSearchOptions({ mode: "content", caseSensitive: true, regex: true, extensions: "ts" }, "src", controller.signal);
    expect(options).toMatchObject({ mode: "content", caseSensitive: true, regex: true, directory: "src", extensions: ["ts"] });
    expect(options.signal).toBe(controller.signal);
  });

  it("groups results by file in order", () => {
    const groups = groupResults([
      { path: "a", line: 1 },
      { path: "b", line: 2 },
      { path: "a", line: 3 },
    ]);
    expect(groups.map((group) => [group.path, group.items.length])).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
  });
});
