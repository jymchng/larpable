/**
 * Search within terminal output (PRD 08 §5.1).
 *
 * The behaviour worth pinning is not "find a string" — xterm's search addon does that. It is the
 * three things a user notices when they are wrong:
 *
 * - **What an empty query means.** Clearing the field means "stop highlighting", not "find the
 *   empty string", which in xterm matches everywhere and paints the whole scrollback.
 * - **Case sensitivity is a choice, not a guess.** A user searching `ENOENT` in a build log means
 *   the uppercase text; one searching `error` usually means any case. So the toggle is explicit
 *   and the default is insensitive.
 * - **A result count that is honest.** xterm reports match positions only for the viewport and can
 *   say "no result", never "7 of 40" without reading the whole buffer. This module counts the
 *   buffer itself so the UI can show a number that is true rather than an approximation.
 *
 * The counting rules are here, as pure functions, because they are the part that is easy to get
 * subtly wrong: overlapping matches, matches split by a line boundary, and a query longer than
 * any single line.
 */

export interface SearchOptions {
  /** Match case exactly. Default false: most searches are for a word, not its capitalisation. */
  caseSensitive?: boolean;
}

/** The lowest query length that is worth searching for; one character matches nearly every line. */
export const MIN_SEARCH_LENGTH = 1;

/**
 * Whether `query` should run at all.
 *
 * An empty or whitespace-only query does not: it would either match nothing (useless) or, passed
 * straight to the addon, match everywhere (actively harmful — the terminal goes solid yellow and
 * the user cannot read their own log).
 */
export function isSearchable(query: string): boolean {
  return query.trim().length >= MIN_SEARCH_LENGTH;
}

/**
 * How many times `query` occurs in `lines`.
 *
 * Counts every occurrence, in order, including several on one line — a test suite that prints
 * `FAIL` twenty times on one row is twenty matches, and reporting one would understate the work
 * left. Case folding is done once per call rather than per line.
 *
 * Deliberately *not* exhaustive over a line: matches are counted left to right, and a match that
 * would overlap the previous one is skipped, because that is how a reader sees them.
 */
export function countMatches(lines: readonly string[], query: string, options: SearchOptions = {}): number {
  if (!isSearchable(query)) return 0;
  const needle = options.caseSensitive === true ? query : query.toLowerCase();
  // Defence in depth, and unreachable while `isSearchable` above is correct: an empty needle makes
  // the `while` below loop forever (`indexOf("", n)` always answers `n`), and a synchronous hang
  // takes the whole tab with it — worse than any wrong number. Found by mutation: forcing
  // `isSearchable` to `true` did not fail a test, it hung the runner for the full timeout with no
  // output. The guard costs one comparison and turns that future edit into a wrong-but-finite answer.
  if (needle.length === 0) return 0;
  let total = 0;
  for (const line of lines) {
    const haystack = options.caseSensitive === true ? line : line.toLowerCase();
    let at = haystack.indexOf(needle);
    while (at !== -1) {
      total += 1;
      at = haystack.indexOf(needle, at + needle.length);
    }
  }
  return total;
}

/**
 * The first line containing `query`, or -1.
 *
 * Used to decide whether a search is worth reporting as a failure: "no matches" is a fact the
 * user needs immediately, and getting it from the same pass that counted is one less thing to
 * disagree. With `caseSensitive` off, the comparison folds.
 */
export function findFirstMatchLine(
  lines: readonly string[],
  query: string,
  options: SearchOptions = {},
): number {
  if (!isSearchable(query)) return -1;
  const needle = options.caseSensitive === true ? query : query.toLowerCase();
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const haystack = options.caseSensitive === true ? line : line.toLowerCase();
    if (haystack.includes(needle)) return index;
  }
  return -1;
}

/** One line of a search result set, for the "jump to this match" list a phone needs. */
export interface SearchResult {
  /** Index into the lines that were searched. */
  line: number;
  /** The line's text, trimmed and cut, for display. */
  text: string;
}

/** The longest snippet a result shows; the pane is narrow and the match may be far right. */
export const RESULT_TEXT_LIMIT = 120;

/**
 * Every line that contains `query`, for a result list.
 *
 * Bounded by `limit` because the caller renders these: a search for `.` in a compiler log matches
 * every line, and handing thousands of rows to a list is how a phone tab dies.
 */
export function findResults(
  lines: readonly string[],
  query: string,
  options: SearchOptions & { limit?: number } = {},
): SearchResult[] {
  const { limit = 50 } = options;
  if (!isSearchable(query)) return [];
  const needle = options.caseSensitive === true ? query : query.toLowerCase();
  const results: SearchResult[] = [];
  for (let index = 0; index < lines.length && results.length < limit; index += 1) {
    const line = lines[index] ?? "";
    const haystack = options.caseSensitive === true ? line : line.toLowerCase();
    if (!haystack.includes(needle)) continue;
    const text = line.trim();
    results.push({
      line: index,
      text: text.length > RESULT_TEXT_LIMIT ? `${text.slice(0, RESULT_TEXT_LIMIT)}…` : text,
    });
  }
  return results;
}

/** A short, true sentence for the search bar. Never claims more than was counted. */
export function describeMatches(count: number, query: string): string {
  if (!isSearchable(query)) return "";
  if (count === 0) return `No matches for “${query.trim()}”`;
  return count === 1 ? "1 match" : `${String(count)} matches`;
}
