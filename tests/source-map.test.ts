/**
 * `src/preview/source-map.ts` — turning `app.js:12:3456` into `src/App.tsx:31:7` (PRD 07 P6).
 *
 * ## Why these tests use a real generated map
 *
 * A hand-written source map fixture proves only that the parser agrees with the fixture's author. The
 * maps here are produced by **esbuild** from real TypeScript, so the generated positions and the mapping
 * between them are what a build actually emits. If esbuild's output shape ever changes, these fail —
 * which is the point.
 *
 * ## What is deliberately asserted as *not* happening
 *
 * Unresolvable is a first-class answer: a malformed map, a position the map does not cover, and a source
 * path that escapes the project all return null, and the caller keeps the generated location. Guessing
 * would send a person to the wrong line of the right file, and they would trust it.
 */

import { transform } from "esbuild";
import { describe, expect, it } from "vitest";

import {
  describeOriginal,
  normaliseSourcePath,
  parseConsoleSource,
  resolvePosition,
} from "../src/preview/source-map";

/**
 * Build a real bundle with a source map, so the positions under test are genuine.
 *
 * `minify: false` on purpose. Minification is *not* what these tests are about, and it actively
 * distorts them: esbuild folds a constant into the statement that uses it, so the literal `1234567`
 * written on line 2 of the source maps to the `return` on line 3. That is the map being correct, not
 * the resolver being wrong — and a test that asserted line 2 would be asserting that the bundler
 * did not optimise, which is not this module's business. Position fidelity is what is under test, so
 * the build is unoptimised and the mapping is 1:1.
 *
 * (For the record, since it matters for a real build: minified positions still resolve, they just
 * resolve to whichever source line the optimiser attributed the code to.)
 */
async function bundle(source: string): Promise<{ code: string; map: unknown }> {
  const result = await transform(source, {
    loader: "ts",
    sourcemap: true,
    sourcefile: "src/App.tsx",
  });
  const map = JSON.parse(result.map) as unknown;
  return { code: result.code, map };
}

/** Find the 1-based line and column of `needle` in some text, as a browser would report it. */
function positionOf(text: string, needle: string): { line: number; column: number } {
  const index = text.indexOf(needle);
  if (index < 0) throw new Error(`test fixture is wrong: ${needle} is not in the generated code`);
  const before = text.slice(0, index);
  const line = before.split("\n").length;
  const column = index - before.lastIndexOf("\n");
  return { line, column };
}

describe("parseConsoleSource", () => {
  it("reads file, line and column", () => {
    expect(parseConsoleSource("assets/app.js:12:3456")).toEqual({
      file: "assets/app.js",
      line: 12,
      column: 3456,
    });
  });

  it("accepts a missing column, because browsers differ", () => {
    expect(parseConsoleSource("app.js:12")).toEqual({ file: "app.js", line: 12, column: 1 });
  });

  it("does not mistake a port for a line number", () => {
    // The bug this guards: taking the first `:digits` group reads the port 5199 as a line.
    expect(parseConsoleSource("http://localhost:5199/app.js:12:3")).toEqual({
      file: "app.js",
      line: 12,
      column: 3,
    });
  });

  it("strips the preview's own serving prefix", () => {
    // The map's `sources` are relative to the map, so the `__preview__/<buildId>/` prefix is the app's
    // addressing, not part of the module's identity.
    expect(parseConsoleSource("/__preview__/b-17/assets/app.js:1:2")).toEqual({
      file: "assets/app.js",
      line: 1,
      column: 2,
    });
  });

  it("returns null rather than guessing for a source with no position", () => {
    // "Uncaught Error" carries no location; inventing line 1 would be a false statement about where.
    expect(parseConsoleSource("Uncaught Error: boom")).toBeNull();
    expect(parseConsoleSource("")).toBeNull();
    expect(parseConsoleSource(":12:3")).toBeNull();
  });
});

describe("normaliseSourcePath", () => {
  it("makes a path project-relative and forward-slashed", () => {
    expect(normaliseSourcePath("./src/App.tsx")).toBe("src/App.tsx");
    expect(normaliseSourcePath("src\\App.tsx")).toBe("src/App.tsx");
    expect(normaliseSourcePath("/src//App.tsx")).toBe("src/App.tsx");
  });

  it("resolves a parent segment instead of displaying it", () => {
    expect(normaliseSourcePath("src/components/../App.tsx")).toBe("src/App.tsx");
  });

  it("refuses a path that leaves the project", () => {
    // The build is the agent's output, so `sources` is not trustworthy. Printing "/etc/passwd" as the
    // source of an error would be a claim the app cannot support.
    expect(normaliseSourcePath("../outside.ts")).toBeNull();
    expect(normaliseSourcePath("../../etc/passwd")).toBeNull();
  });
});

describe("resolvePosition, through a real esbuild map", () => {
  it("maps a generated position back to the file and line that were written", async () => {
    const source = ["export function App() {", "  const marker = 1234567;", "  return marker;", "}", ""].join("\n");
    const { code, map } = await bundle(source);
    const at = positionOf(code, "1234567");

    const original = resolvePosition(map, { file: "assets/app.js", ...at });

    expect(original).not.toBeNull();
    expect(original?.file).toBe("src/App.tsx");
    // The literal is on line 2 of the source. This is the whole point: a minified column becomes a
    // line a person can open.
    expect(original?.line).toBe(2);
  });

  it("carries the identifier name when the map has one, and none when it does not", async () => {
    // `transform` does not mangle identifiers, so esbuild's `names` comes back empty here. Rather than
    // assert a name the tool does not emit, this asserts the honest pair: a map WITHOUT names yields
    // `null` (so the caller prints a bare location rather than inventing an identifier), and a map WITH
    // one yields it. The hand-built mapping below is a single segment with a name, which is precisely
    // the shape a mangling bundler emits.
    const source = "export function distinctiveFunctionName() { return 42; }\n";
    const { code, map } = await bundle(source);
    const withoutName = resolvePosition(map, { file: "app.js", ...positionOf(code, "42") });
    expect(withoutName).not.toBeNull();
    expect(withoutName?.name).toBeNull();
    expect(describeOriginal(withoutName)).toBe(`src/App.tsx:${String(withoutName?.line)}:${String(withoutName?.column)}`);

    // Version 3, one source, one segment with all five fields: `AAAAA` = gen col 0, source 0, line 0,
    // orig col 0, name 0. Four fields (`AAAA`) encodes no name at all — verified against the consumer,
    // which returns `name: null` for it, so a four-field fixture would have tested nothing.
    const named = {
      version: 3,
      sources: ["src/App.tsx"],
      names: ["render"],
      mappings: "AAAAA",
    };
    const withName = resolvePosition(named, { file: "app.js", line: 1, column: 1 });
    expect(withName?.name).toBe("render");
    expect(describeOriginal(withName)).toBe("src/App.tsx:1:1 (render)");
  });

  it("resolves the two different lines of a real file to two different lines", async () => {
    // A resolver that returned a constant would pass a single-position test. Two positions on
    // different source lines is the cheapest way to prove it is actually reading the map.
    const source = ["const first = 111;", "const second = 222;", "console.log(first, second);", ""].join("\n");
    const { code, map } = await bundle(source);
    const one = resolvePosition(map, { file: "app.js", ...positionOf(code, "111") });
    const two = resolvePosition(map, { file: "app.js", ...positionOf(code, "222") });
    expect(one?.line).toBe(1);
    expect(two?.line).toBe(2);
  });

  it("reads the column as 1-based, so the mapping is not shifted by one", async () => {
    // A console reports 1-based columns; a source map is 0-based. Passing the 1-based value straight in
    // lands one column to the right, and on an unminified file that is the *next* mapping — the next
    // statement — which is a plausible-looking but wrong line. This fixture puts two mappings one
    // column apart so the shift is observable, which a single-mapping test could never detect.
    const map = {
      version: 3,
      sources: ["src/App.tsx"],
      names: [],
      // Two segments on generated line 1: gen col 0 -> source line 0, gen col 1 -> source line 2.
      // Verified against the consumer (which returns source line 1 for the first segment and line 3 for
      // the second, 1-based), because my first guess at the VLQ letters encoded nothing.)
      mappings: "AAAA,CAEA",
    };
    // Gen column 0 → the first mapping; a console would report it as column 1.
    expect(resolvePosition(map, { file: "app.js", line: 1, column: 1 })?.line).toBe(1);
    // Gen column 1 → the second mapping; a console would report it as column 2.
    expect(resolvePosition(map, { file: "app.js", line: 1, column: 2 })?.line).toBe(3);
  });

  it("returns null for a position the map does not cover", async () => {
    const { map } = await bundle("export const a = 1;\n");
    // Line 9999 is past the end of a one-line bundle.
    expect(resolvePosition(map, { file: "app.js", line: 9999, column: 1 })).toBeNull();
  });

  it("returns null for a malformed map instead of throwing", async () => {
    // A broken map is a build problem. The console must keep working, with the generated location.
    expect(resolvePosition({ not: "a map" }, { file: "app.js", line: 1, column: 1 })).toBeNull();
    expect(resolvePosition(null, { file: "app.js", line: 1, column: 1 })).toBeNull();
    expect(resolvePosition("nonsense", { file: "app.js", line: 1, column: 1 })).toBeNull();
  });

  it("refuses a map whose sources escape the project", () => {
    // Hand-built on purpose: a real bundler will not emit this, and the case exists precisely because
    // the map can come from the agent's own build.
    const map = {
      version: 3,
      sources: ["../../etc/passwd"],
      names: [],
      mappings: "AAAA",
    };
    expect(resolvePosition(map, { file: "app.js", line: 1, column: 1 })).toBeNull();
  });
});

describe("describeOriginal", () => {
  it("is null for no mapping, so the caller can keep the generated location", () => {
    expect(describeOriginal(null)).toBeNull();
  });

  it("reads as file:line:column, with the name when there is one", () => {
    expect(describeOriginal({ file: "src/App.tsx", line: 31, column: 7, name: null })).toBe("src/App.tsx:31:7");
    expect(describeOriginal({ file: "src/App.tsx", line: 31, column: 7, name: "render" })).toBe(
      "src/App.tsx:31:7 (render)",
    );
  });
});
