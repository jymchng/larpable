/**
 * Search request building and validation (PRD 06 §6.9). The service runs the search guest-side
 * and bounds it; this module turns the panel's preferences into `SearchOptions` and refuses a
 * query that cannot be run (an invalid or oversized regular expression) before it is sent.
 */

import type { SearchOptions } from "@/workspace/types";
import type { SearchPreferences } from "@/ui/explorer/persistence";

export const SEARCH_DEBOUNCE_MS = 250;
export const SEARCH_MAX_RESULTS = 200;
export const MAX_QUERY_LENGTH = 200;

/** `".ts, tsx;  .md"` → `["ts", "tsx", "md"]` (lower-case, no dots, no blanks, no duplicates). */
export function parseExtensions(input: string): string[] {
  const list = input
    .split(/[\s,;]+/)
    .map((part) => part.trim().replace(/^\*?\./, "").toLowerCase())
    .filter((part) => /^[a-z0-9_+-]{1,16}$/.test(part));
  return [...new Set(list)];
}

/** Why a query cannot be sent, or null. */
export function validateQuery(query: string, preferences: Pick<SearchPreferences, "regex">): string | null {
  if (query.length > MAX_QUERY_LENGTH) return `Search for at most ${String(MAX_QUERY_LENGTH)} characters.`;
  if (preferences.regex) {
    try {
      new RegExp(query);
    } catch {
      return "That is not a valid regular expression.";
    }
  }
  return null;
}

export function buildSearchOptions(preferences: SearchPreferences, scope: string, signal?: AbortSignal): SearchOptions {
  const extensions = parseExtensions(preferences.extensions);
  return {
    mode: preferences.mode,
    caseSensitive: preferences.caseSensitive,
    regex: preferences.regex,
    maxResults: SEARCH_MAX_RESULTS,
    ...(scope === "" ? {} : { directory: scope }),
    ...(extensions.length === 0 ? {} : { extensions }),
    ...(signal === undefined ? {} : { signal }),
  };
}

/** Group content results by file, keeping the service's order. */
export function groupResults<T extends { path: string }>(results: readonly T[]): { path: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const result of results) {
    const list = groups.get(result.path);
    if (list === undefined) groups.set(result.path, [result]);
    else list.push(result);
  }
  return [...groups].map(([path, items]) => ({ path, items }));
}
