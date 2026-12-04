/**
 * Turn a generated position (`app.js:12:3456`) into the source position it came from
 * (`src/App.tsx:31:7`), using the build's own source map (PRD 07 P6).
 *
 * ## What this is not
 *
 * It is not a bundler and it does not synthesise a map. If the build produced no `.map`, or the map
 * does not cover the position, or the map is malformed, the answer is **null** and the caller keeps
 * showing the generated location. A guessed mapping is worse than no mapping: it would send a person
 * to the wrong line of the right file and they would trust it.
 *
 * ## Why the preview's positions are the interesting ones
 *
 * `browser_console` already reports "where it came from, when the page said so" — but a page in a
 * production build says `assets/index-4f2a.js:1:88123`, which is where the *bundler* put the code and
 * tells a person nothing. The source map is the only honest bridge from that to the file they wrote.
 *
 * ## Why resolution is best-effort in a specific way
 *
 * The console's `source` is page-authored and untrusted (see `capture.ts`). This module therefore never
 * *trusts* it: the caller supplies an already-parsed position from a map **it** chose to load, and the
 * resulting path is normalised and refused if it escapes the project. A page saying it came from
 * `../../../etc/passwd` must not make the app print that.
 */

import { SourceMapConsumer } from "source-map-js";

/** A position inside a generated file, 1-based line and column as browsers report them. */
export interface GeneratedPosition {
  /** The generated file, as the console reported it: `assets/index-4f2a.js`. */
  file: string;
  line: number;
  column: number;
}

/** A position in the source the generated code came from. */
export interface OriginalPosition {
  /** Project-relative, forward-slashed: `src/App.tsx`. */
  file: string;
  line: number;
  column: number;
  /** The identifier at that position, when the map names it. Useful in a stack or a console line. */
  name: string | null;
}

/**
 * Parse the `file:line:column` (or `file:line`) string a browser puts next to a console message.
 *
 * Returns null for anything that is not that shape. Browsers are inconsistent here: V8 writes
 * `http://host/app.js:12:3456`, Firefox may omit the column, and some messages carry no location at all
 * ("Uncaught Error"). Rather than guess, an unparseable source stays unparseable and the caller shows
 * the string as-is.
 */
export function parseConsoleSource(source: string): GeneratedPosition | null {
  // Take the LAST `:<line>:<col>` or `:<line>` group so a URL with a port
  // (`http://localhost:3000/app.js:12:3`) is not mistaken for a position at 3000.
  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(source.trim());
  if (match === null) return null;
  const [, rawFile, rawLine, rawColumn] = match;
  if (rawFile === undefined || rawFile.length === 0) return null;
  const line = Number(rawLine);
  // Columns are 0-based in a source map and 1-based in a console; callers pass what the browser said
  // (1-based) and `resolvePosition` subtracts. A line of 0 means the parse grabbed the port.
  if (!Number.isFinite(line) || line < 1) return null;
  const column = rawColumn === undefined ? 1 : Number(rawColumn);
  if (!Number.isFinite(column) || column < 1) return null;
  return { file: stripOrigin(rawFile), line, column };
}

/** `http://127.0.0.1:5199/__preview__/b-1/assets/app.js` → `assets/app.js`. */
function stripOrigin(file: string): string {
  const withoutOrigin = file.replace(/^[a-z]+:\/\/[^/]+/i, "");
  const withoutQuery = withoutOrigin.split("?")[0] ?? withoutOrigin;
  // The preview serves under `__preview__/<buildId>/`; the map's `sources` are relative to the map,
  // which lives beside the file, so the prefix is not part of the module's identity.
  return withoutQuery.replace(/^\/+/, "").replace(/^__preview__\/[^/]+\//, "");
}

/**
 * Make a map's `sources` entry safe to show: project-relative, forward-slashed, never escaping.
 *
 * A source map's `sources` are attacker-influenced in the preview's case (the build is the agent's
 * output). `../` is resolved rather than displayed, and a path that leaves the project is refused,
 * because printing `/etc/passwd` as "the source of this error" would be a claim the app cannot support.
 */
export function normaliseSourcePath(source: string): string | null {
  const slashed = source.replace(/\\/g, "/").replace(/^\.\//, "");
  const parts: string[] = [];
  for (const segment of slashed.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      // Leaving the project is not a location we can honestly point at.
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.length === 0 ? null : parts.join("/");
}

/**
 * Resolve one generated position through one map.
 *
 * `map` is the parsed JSON of a `.map` file. Returns null when the map is unusable, when it has no
 * mapping for the position, or when the original path escapes the project — in every case the caller
 * must fall back to the generated location rather than invent a source.
 */
export function resolvePosition(
  map: unknown,
  position: GeneratedPosition,
): OriginalPosition | null {
  if (map === null || typeof map !== "object") return null;
  let consumer: SourceMapConsumer;
  try {
    consumer = new SourceMapConsumer(map as ConstructorParameters<typeof SourceMapConsumer>[0]);
  } catch {
    // A malformed map is a build problem, not a reason to fail the console. No mapping, no claim.
    return null;
  }

  // A source map is 0-based in both axes; a console position is 1-based. Feeding the 1-based column
  // straight in lands a column to the right, which for a minified file can be a different statement.
  const found = consumer.originalPositionFor({
    line: position.line,
    column: Math.max(0, position.column - 1),
  });

  if (found.source === null || found.line === null) return null;
  const file = normaliseSourcePath(found.source);
  if (file === null) return null;
  return {
    file,
    line: found.line,
    // `originalPositionFor` reports a 0-based column; the rest of this app shows 1-based columns
    // because that is what an editor's status bar shows.
    column: (found.column ?? 0) + 1,
    name: found.name ?? null,
  };
}

/** One line for the UI or a tool result: `src/App.tsx:31:7 (render)`, or null when unresolved. */
export function describeOriginal(original: OriginalPosition | null): string | null {
  if (original === null) return null;
  const where = `${original.file}:${String(original.line)}:${String(original.column)}`;
  return original.name === null ? where : `${where} (${original.name})`;
}
