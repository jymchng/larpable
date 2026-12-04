/**
 * The preview's Console panel: what the page logged, and a way to open the source of an error
 * (PRD 07 P6, "navigate from browser errors to source files where source maps provide reliable locations").
 *
 * ## Why this is a UI module and not a panel inside the preview frame
 *
 * The frame is guest code's territory. Drawing a console inside it would mean injecting UI into a page
 * the agent is building, which the sandbox (`src/preview/sandbox.ts`) exists to prevent. So the panel
 * lives in app chrome and reads the same `CaptureBridge` the agent's tools read — one source of truth for
 * "what did the page log", shared by the user and the model.
 *
 * ## The two facts this panel refuses to invent
 *
 * 1. **A location it could not resolve stays the generated one.** Clicking an error opens a file only
 *    when the build's source map produced a real `src/...` path *and* that file is inside the workspace.
 *    `assets/index-4f2a.js:1:88123` is shown, and is not clickable — opening a file at a guessed line
 *    would be a wrong answer presented as navigation.
 * 2. **Errors are not counted twice.** The panel shows the entries it was given, and its summary counts
 *    those same entries. There is no separate "total" derived from anything else.
 *
 * ## Why entries are keyed by index, not by content
 *
 * Two identical `console.log("hi")` lines are two events, and a content-keyed list would collapse them
 * into one row the user cannot count. The index is the identity, which is why `key` is the position.
 */

import type { ConsoleEntry } from "@/preview/capture";
import type { OriginalPosition } from "@/preview/source-map";

/** One console line, with the source location if the build's map could supply one. */
export interface ConsoleRow {
  /** Position in the captured history. Stable for the life of this render, used as the React key. */
  index: number;
  level: ConsoleEntry["level"];
  text: string;
  /** What the page said, verbatim: `assets/app.js:1:88123`. Null when it said nothing. */
  generated: string | null;
  /**
   * The mapped source position, or null.
   *
   * Null covers three different situations that behave identically here — no map, a map with no mapping
   * for this position, and a source outside the workspace — because in all three the correct thing to
   * show is the generated location and to offer no navigation.
   */
  source: OriginalPosition | null;
}

/**
 * Build the rows the panel renders.
 *
 * Takes the entries and a resolver rather than doing the lookup itself: the map cache lives in
 * `console-map-registry.ts`, and a panel that fetched maps during render would be a panel that blocks.
 */
export function toConsoleRows(
  entries: readonly ConsoleEntry[],
  resolve: (generated: string) => OriginalPosition | null,
): readonly ConsoleRow[] {
  return entries.map((entry, index) => ({
    index,
    level: entry.level,
    text: entry.text,
    generated: entry.source,
    source: entry.source === null ? null : resolve(entry.source),
  }));
}

/**
 * The text a row shows for "where".
 *
 * The generated location is always shown, even when mapped, because it is the only part that is evidence
 * from the page. The mapped one is appended — the same ordering `describeConsole` uses for the model, so
 * a user and the agent are looking at the same claim.
 */
export function describeRowLocation(row: ConsoleRow): string | null {
  if (row.generated === null) return null;
  if (row.source === null) return row.generated;
  const where = `${row.source.file}:${String(row.source.line)}:${String(row.source.column)}`;
  return `${row.generated} → ${where}`;
}

/**
 * What clicking a row should do, if anything.
 *
 * A separate function from the click handler so the *decision* is testable without a DOM: the rule that
 * matters is that nothing is opened unless there is a resolved source with a usable path.
 */
export type ConsoleRowAction =
  | { kind: "open"; path: string; line: number }
  | { kind: "none"; reason: string };

export function rowAction(row: ConsoleRow): ConsoleRowAction {
  if (row.source === null) {
    return {
      kind: "none",
      reason:
        row.generated === null
          ? "The page did not say where this came from, so there is nothing to open."
          : "No source map located this in the project, so opening a file would be a guess.",
    };
  }
  if (row.source.file.length === 0) {
    return { kind: "none", reason: "The source map named an empty path." };
  }
  return { kind: "open", path: row.source.file, line: row.source.line };
}

/** A one-line summary: how many entries, and how many are errors. Counts the rows it was given. */
export function describeConsoleSummary(rows: readonly ConsoleRow[]): string {
  if (rows.length === 0) return "The page has logged nothing since it was opened.";
  const errors = rows.filter((row) => row.level === "error").length;
  const mapped = rows.filter((row) => row.source !== null).length;
  const parts = [
    `${String(rows.length)} message${rows.length === 1 ? "" : "s"}`,
    `${String(errors)} error${errors === 1 ? "" : "s"}`,
  ];
  // Mapped count is stated separately from the total, because "0 mapped" is normal for a build with no
  // source maps and a user should be able to tell that apart from "the maps are broken".
  if (mapped > 0) parts.push(`${String(mapped)} with source`);
  return parts.join(", ");
}
