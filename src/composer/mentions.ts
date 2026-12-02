/**
 * `@` file mentions (PRD 06 §5.6): the pure parts — finding the mention under the caret,
 * extracting every mention from a prompt, fuzzy ranking, a bounded recent-files list — and a
 * small debounced search driver that never scans the workspace on every keystroke.
 *
 * Nothing here renders. The Composer reads the token under the caret, asks the driver for
 * candidates (debounced, the previous request aborted), ranks them here, and inserts
 * `@path ` on selection. Mentions stay in the text, so the user's words are sent verbatim and
 * `resolveSubmission` turns each `@path` into a reference when the turn starts.
 */

import type { SearchOutcome, WorkspaceEntryKind, WorkspaceService } from "@/workspace/types";

/* ------------------------------------------------------------- the token */

/** The `@query` the caret is in, with where it starts and ends in the text. */
export interface MentionToken {
  /** Text after the `@`, up to the caret. */
  query: string;
  /** Index of the `@`. */
  start: number;
  /** Index just after the token (the caret). */
  end: number;
}

/**
 * The mention being typed at `caret`, or null. An `@` counts only at the start of the text or
 * after whitespace, so `me@example.com` is never a mention.
 */
export function mentionAt(text: string, caret: number): MentionToken | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([^\s@]*)$/.exec(before);
  if (match === null) return null;
  const query = match[2] ?? "";
  return { query, start: caret - query.length - 1, end: caret };
}

/** Replace the token with `@path ` and return the new text and caret. */
export function insertMention(text: string, token: MentionToken, path: string): { text: string; caret: number } {
  const after = text.slice(token.end).replace(/^\S*/, "");
  const inserted = `@${path}`;
  const spacer = after.startsWith(" ") || after.startsWith("\n") ? "" : " ";
  const next = `${text.slice(0, token.start)}${inserted}${spacer}${after}`;
  return { text: next, caret: token.start + inserted.length + 1 };
}

/** Characters that end a sentence rather than a path: `see @src/App.tsx.` mentions `src/App.tsx`. */
const TRAILING_PUNCTUATION = /[.,;:!?)\]}'"`]+$/;

/** Every `@path` in a prompt, in order, without duplicates. Directories keep their trailing `/`. */
export function extractMentions(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of text.matchAll(/(^|\s)@([^\s@]+)/g)) {
    const path = (match[2] ?? "").replace(TRAILING_PUNCTUATION, "").replace(/^\.\//, "");
    if (path.length === 0 || path === "/" || seen.has(path)) continue;
    seen.add(path);
    out.push(path);
  }
  return out;
}

/* ---------------------------------------------------------- fuzzy ranking */

export interface MentionCandidate {
  path: string;
  kind: WorkspaceEntryKind;
}

export interface RankedCandidate extends MentionCandidate {
  score: number;
  recent: boolean;
}

const baseName = (path: string): string => {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
};

/** Subsequence match: every character of `needle` appears in `haystack`, in order. Returns a gap penalty or -1. */
function subsequence(needle: string, haystack: string): number {
  let at = 0;
  let gaps = 0;
  let last = -1;
  for (const char of needle) {
    const found = haystack.indexOf(char, at);
    if (found === -1) return -1;
    if (last !== -1) gaps += found - last - 1;
    last = found;
    at = found + 1;
  }
  return gaps;
}

/**
 * How well `query` matches `path`, or null when it does not. Higher is better:
 * exact name > name prefix > name substring > path substring > fuzzy name > fuzzy path.
 */
export function fuzzyScore(query: string, path: string): number | null {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return 1;
  const full = path.toLowerCase();
  const name = baseName(full);
  if (name === needle || full === needle) return 1000;
  if (name.startsWith(needle)) return 800 - name.length;
  const inName = name.indexOf(needle);
  if (inName !== -1) return 600 - inName - name.length / 10;
  const inPath = full.indexOf(needle);
  if (inPath !== -1) return 400 - inPath / 10;
  const nameGaps = subsequence(needle, name);
  if (nameGaps !== -1) return 200 - nameGaps;
  const pathGaps = subsequence(needle, full);
  if (pathGaps !== -1) return 100 - Math.min(pathGaps, 99);
  return null;
}

/**
 * Rank candidates for `query`. Recent paths get a bonus (and are listed first for an empty
 * query); ties break on shorter path, then alphabetically. Bounded by `limit`.
 */
export function rankCandidates(
  query: string,
  candidates: readonly MentionCandidate[],
  recent: readonly string[] = [],
  limit = 20,
): RankedCandidate[] {
  const recentIndex = new Map(recent.map((path, index) => [path, index]));
  const seen = new Set<string>();
  const ranked: RankedCandidate[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.path)) continue;
    seen.add(candidate.path);
    const score = fuzzyScore(query, candidate.path);
    if (score === null) continue;
    const position = recentIndex.get(candidate.path);
    const isRecent = position !== undefined;
    ranked.push({ ...candidate, score: score + (isRecent ? 50 - Math.min(position, 49) : 0), recent: isRecent });
  }
  ranked.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return ranked.slice(0, limit);
}

/* ------------------------------------------------------------ recent files */

export const RECENT_LIMIT = 20;

export function recentKey(projectKey: string): string {
  return `larpable.composer.recent.${projectKey}`;
}

/** A minimal storage surface (localStorage in the app, a Map in tests). */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function browserStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Read a JSON value, falling back on anything unreadable. */
export function readJson<T>(storage: KeyValueStorage | null, key: string, fallback: T): T {
  if (storage === null) return fallback;
  try {
    const raw = storage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

/** Write a JSON value; a full or unavailable storage is not an error the user can act on. */
export function writeJson(storage: KeyValueStorage | null, key: string, value: unknown): void {
  if (storage === null) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    /* quota or privacy mode: the UI keeps working from memory */
  }
}

/** Recently used workspace paths for a project, newest first. Only paths are stored. */
export function loadRecent(projectKey: string, storage: KeyValueStorage | null = browserStorage()): string[] {
  const value = readJson<unknown>(storage, recentKey(projectKey), []);
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, RECENT_LIMIT) : [];
}

/** Move `path` to the front of the list (bounded) and persist it. Returns the new list. */
export function rememberRecent(
  projectKey: string,
  path: string,
  storage: KeyValueStorage | null = browserStorage(),
  limit = RECENT_LIMIT,
): string[] {
  const next = [path, ...loadRecent(projectKey, storage).filter((item) => item !== path)].slice(0, limit);
  writeJson(storage, recentKey(projectKey), next);
  return next;
}

/* ------------------------------------------------------ the search driver */

export type MentionSearchState =
  | { status: "idle" }
  | { status: "unavailable"; message: string }
  | { status: "loading"; query: string }
  | { status: "ready"; query: string; candidates: MentionCandidate[]; complete: boolean; directory: string | null }
  | { status: "error"; query: string; message: string };

export interface MentionSearch {
  /** Ask for candidates for `query` (debounced; the previous request is aborted). */
  query(query: string): void;
  /** Abort anything pending and stop reporting. */
  dispose(): void;
}

export const MENTION_DEBOUNCE_MS = 150;
const MAX_CANDIDATES = 50;

/**
 * Debounced, cancellable candidate search over the workspace service.
 *
 * - An empty query lists the workspace root (one `list`, no recursion).
 * - A query ending in `/` lists that directory: directories are navigable.
 * - Anything else is one bounded `search` (`name` mode, `path` mode when it contains `/`).
 *
 * Each new query aborts the request before it, and results for a stale query are dropped, so
 * a fast typist never sees results for something they already typed past.
 */
export function createMentionSearch(
  service: WorkspaceService | null,
  onState: (state: MentionSearchState) => void,
  options: { debounceMs?: number; maxResults?: number } = {},
): MentionSearch {
  const debounceMs = options.debounceMs ?? MENTION_DEBOUNCE_MS;
  const maxResults = options.maxResults ?? MAX_CANDIDATES;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  let disposed = false;
  let generation = 0;

  const cancel = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    controller?.abort();
    controller = null;
  };

  const run = async (query: string, ticket: number): Promise<void> => {
    if (service === null || !service.available()) {
      onState({ status: "unavailable", message: "Workspace files are not available until the machine is running." });
      return;
    }
    const own = new AbortController();
    controller = own;
    const report = (state: MentionSearchState): void => {
      if (!disposed && ticket === generation && !own.signal.aborted) onState(state);
    };
    try {
      if (query === "" || query.endsWith("/")) {
        const directory = query.replace(/\/+$/, "");
        const entries = await service.list(directory, { signal: own.signal });
        report({
          status: "ready",
          query,
          directory,
          complete: entries.length <= maxResults,
          candidates: entries.slice(0, maxResults).map((entry) => ({ path: entry.path, kind: entry.kind })),
        });
        return;
      }
      const outcome: SearchOutcome = await service.search(query, {
        mode: query.includes("/") ? "path" : "name",
        maxResults,
        signal: own.signal,
      });
      report({
        status: "ready",
        query,
        directory: null,
        complete: outcome.complete,
        candidates: outcome.results.map((result) => ({ path: result.path, kind: "file" as const })),
      });
    } catch (error) {
      if (own.signal.aborted) return;
      const code = (error as { code?: string } | null)?.code;
      if (code === "UNAVAILABLE") {
        report({ status: "unavailable", message: "Workspace files are not available until the machine is running." });
        return;
      }
      report({ status: "error", query, message: error instanceof Error ? error.message : String(error) });
    }
  };

  return {
    query(query) {
      if (disposed) return;
      cancel();
      generation += 1;
      const ticket = generation;
      onState({ status: "loading", query });
      timer = setTimeout(() => {
        timer = null;
        void run(query, ticket);
      }, debounceMs);
    },
    dispose() {
      disposed = true;
      cancel();
    },
  };
}
