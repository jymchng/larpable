/**
 * Workspace search (PRD 06 §6.9).
 *
 * - **Name / path** search filters a bounded recursive listing (the environment's own
 *   `listFiles`), skipping the default ignore list plus `options.ignore`. Matching is a plain
 *   substring test: a regular expression is never evaluated on the main thread.
 * - **Content** search runs in the guest, argv only: `rg --json` when installed, else
 *   `grep -rIn`, else a bounded scan through `readFile`. Every engine is bounded — result
 *   count, output bytes, wall-clock time, per-file size — and `complete: false` (with a `note`)
 *   says when a bound cut the search short. `signal` cancels with `CANCELLED`.
 *
 * Regular expressions are honoured only with `regex: true`, only by a guest engine, and only
 * for patterns up to {@link MAX_REGEX_LENGTH} characters; otherwise the query is a fixed string.
 */

import type { ExecutionEnvironment, ExecutionResult } from "@/env/execution";

import { throwIfAborted, toWorkspaceError, WorkspaceError } from "./errors";
import { runGuestCommand } from "./guest";
import { baseName, fromGuestPath, normalizePath, toGuestPath } from "./paths";
import { walkWorkspace } from "./reconcile";
import { DEFAULT_IGNORED, type SearchOptions, type SearchOutcome, type SearchResult } from "./types";

export const DEFAULT_MAX_RESULTS = 200;
export const MAX_RESULTS_CAP = 2_000;
export const MAX_QUERY_LENGTH = 1_000;
export const MAX_REGEX_LENGTH = 256;
export const MAX_PREVIEW_LENGTH = 200;

export interface SearchLimits {
  /** Guest engine budget. Default 15 s. */
  timeoutMs: number;
  /** Guest stdout cap. Default 1 MiB. */
  maxBufferBytes: number;
  /** Files larger than this are skipped by content search. Default 1 MiB. */
  maxFileBytes: number;
  /** Bytes the primitive fallback may read in total. Default 16 MiB. */
  maxScanBytes: number;
  /** Listing cap for name/path search and the fallback scan. Default 10 000. */
  maxNodes: number;
}

export const DEFAULT_SEARCH_LIMITS: SearchLimits = {
  timeoutMs: 15_000,
  maxBufferBytes: 1024 * 1024,
  maxFileBytes: 1024 * 1024,
  maxScanBytes: 16 * 1024 * 1024,
  maxNodes: 10_000,
};

interface Prepared {
  query: string;
  directory: string;
  ignore: string[];
  extensions: string[];
  caseSensitive: boolean;
  regex: boolean;
  max: number;
  notes: string[];
  signal: AbortSignal | undefined;
}

function prepare(query: string, options: SearchOptions): Prepared {
  if (query.length > MAX_QUERY_LENGTH) throw new WorkspaceError("TOO_LARGE", `Search queries are limited to ${String(MAX_QUERY_LENGTH)} characters.`);
  const extensions = (options.extensions ?? []).map((extension) => extension.replace(/^\./, ""));
  for (const extension of extensions) {
    if (!/^[A-Za-z0-9_+-]{1,32}$/.test(extension)) throw new WorkspaceError("INVALID_PATH", `${JSON.stringify(extension)} is not a valid file extension.`);
  }
  const ignore = [...DEFAULT_IGNORED, ...(options.ignore ?? [])].filter((pattern) => pattern !== "" && !pattern.includes("\0"));
  const notes: string[] = [];
  let regex = options.regex === true;
  if (regex && query.length > MAX_REGEX_LENGTH) {
    regex = false;
    notes.push(`Pattern longer than ${String(MAX_REGEX_LENGTH)} characters searched as plain text.`);
  }
  return {
    query,
    directory: normalizePath(options.directory ?? ""),
    ignore,
    extensions,
    caseSensitive: options.caseSensitive === true,
    regex,
    max: Math.max(1, Math.min(options.maxResults ?? DEFAULT_MAX_RESULTS, MAX_RESULTS_CAP)),
    notes,
    signal: options.signal,
  };
}

/** Plain-text preview of one line: no control characters, bounded. */
export function previewOf(line: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = line.replace(/\r?\n$/, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/\t/g, " ").trim();
  return clean.length > MAX_PREVIEW_LENGTH ? `${clean.slice(0, MAX_PREVIEW_LENGTH - 1)}…` : clean;
}

function columnOf(line: string, prepared: Prepared): number | undefined {
  if (prepared.regex) return undefined;
  const haystack = prepared.caseSensitive ? line : line.toLowerCase();
  const needle = prepared.caseSensitive ? prepared.query : prepared.query.toLowerCase();
  const index = haystack.indexOf(needle);
  return index < 0 ? undefined : index + 1;
}

/** 1-based character column for a UTF-8 byte offset into `line`. */
function columnFromByteOffset(line: string, offset: number): number {
  let bytes = 0;
  let index = 0;
  for (const char of line) {
    if (bytes >= offset) break;
    const code = char.codePointAt(0) as number;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    index += char.length;
  }
  return index + 1;
}

function hasExtension(path: string, extensions: readonly string[]): boolean {
  return extensions.length === 0 || extensions.some((extension) => path.endsWith(`.${extension}`));
}

export async function searchWorkspace(environment: ExecutionEnvironment, query: string, options: SearchOptions = {}, limits: SearchLimits = DEFAULT_SEARCH_LIMITS): Promise<SearchOutcome> {
  const prepared = prepare(query, options);
  throwIfAborted(prepared.signal);
  const mode = options.mode ?? "name";
  if (query === "") return { results: [], complete: true, engine: mode === "content" ? "grep" : "listing" };
  if (mode !== "content") return await searchNames(environment, prepared, mode, limits);
  return await searchContent(environment, prepared, limits);
}

async function searchNames(environment: ExecutionEnvironment, prepared: Prepared, mode: "name" | "path", limits: SearchLimits): Promise<SearchOutcome> {
  if (prepared.regex) prepared.notes.push("Regular expressions apply to content search only; matched as plain text.");
  let walk;
  try {
    walk = await walkWorkspace(environment, { start: prepared.directory, ignore: prepared.ignore, maxNodes: limits.maxNodes, ...(prepared.signal === undefined ? {} : { signal: prepared.signal }) });
  } catch (error) {
    throw toWorkspaceError(error);
  }
  const needle = prepared.caseSensitive ? prepared.query : prepared.query.toLowerCase();
  const matches: SearchResult[] = [];
  for (const entry of walk.entries) {
    if (entry.kind === "directory" || !hasExtension(entry.path, prepared.extensions)) continue;
    const subject = mode === "name" ? baseName(entry.path) : entry.path;
    if ((prepared.caseSensitive ? subject : subject.toLowerCase()).includes(needle)) matches.push({ path: entry.path });
  }
  matches.sort((a, b) => a.path.localeCompare(b.path));
  const capped = matches.length > prepared.max;
  if (walk.truncated) prepared.notes.push(`Stopped after listing ${String(limits.maxNodes)} entries.`);
  if (walk.errors.length > 0) prepared.notes.push(`${String(walk.errors.length)} folder(s) could not be listed.`);
  if (capped) prepared.notes.push(`Showing the first ${String(prepared.max)} matches.`);
  return finish(matches.slice(0, prepared.max), !capped && !walk.truncated && walk.errors.length === 0, "listing", prepared.notes);
}

function finish(results: SearchResult[], complete: boolean, engine: SearchOutcome["engine"], notes: readonly string[]): SearchOutcome {
  const outcome: SearchOutcome = { results, complete, engine };
  if (notes.length > 0) outcome.note = notes.join(" ");
  return outcome;
}

async function searchContent(environment: ExecutionEnvironment, prepared: Prepared, limits: SearchLimits): Promise<SearchOutcome> {
  const scope = toGuestPath(environment.workspacePath, prepared.directory);
  const commandOptions = { timeoutMs: limits.timeoutMs, maxBufferBytes: limits.maxBufferBytes, ...(prepared.signal === undefined ? {} : { signal: prepared.signal }) };

  const rgArgs = [
    "--json",
    "--no-config",
    "--hidden",
    "--no-messages",
    prepared.caseSensitive ? "--case-sensitive" : "--ignore-case",
    ...(prepared.regex ? [] : ["--fixed-strings"]),
    "--max-count",
    String(prepared.max),
    "--max-filesize",
    String(limits.maxFileBytes),
    ...prepared.ignore.flatMap((pattern) => ["--glob", `!${pattern}`]),
    ...prepared.extensions.flatMap((extension) => ["--glob", `*.${extension}`]),
    "--regexp",
    prepared.query,
    "--",
    scope,
  ];
  const rg = await runGuestCommand(environment, "rg", rgArgs, commandOptions);
  if (rg.kind !== "missing") {
    const outcome = interpret(rg, "rg", environment, prepared);
    if (outcome !== null) return outcome;
  }

  const grepArgs = [
    "-r",
    "-I",
    "-n",
    "-s",
    ...(prepared.caseSensitive ? [] : ["-i"]),
    prepared.regex ? "-E" : "-F",
    "-m",
    String(prepared.max),
    ...prepared.ignore.flatMap((pattern) => [`--exclude-dir=${pattern}`, `--exclude=${pattern}`]),
    ...prepared.extensions.map((extension) => `--include=*.${extension}`),
    "-e",
    prepared.query,
    "--",
    scope,
  ];
  const grep = await runGuestCommand(environment, "grep", grepArgs, commandOptions);
  if (grep.kind !== "missing") {
    const outcome = interpret(grep, "grep", environment, prepared);
    if (outcome !== null) return outcome;
  }

  return await scanWithPrimitives(environment, prepared, limits);
}

/**
 * Turn an engine run into an outcome, or null to try the next engine (it failed without
 * producing anything usable).
 */
function interpret(outcome: { kind: "ran"; result: ExecutionResult } | { kind: "timeout"; result: ExecutionResult | null }, engine: "rg" | "grep", environment: ExecutionEnvironment, prepared: Prepared): SearchOutcome | null {
  const result = outcome.result;
  const stdout = result?.stdout ?? "";
  const lines = stdout.split("\n");
  // The last piece is "" after a final newline, or a line the buffer cap cut in half.
  lines.pop();
  const parsed = engine === "rg" ? parseRg(lines, environment, prepared) : parseGrep(lines, environment, prepared);

  if (outcome.kind === "ran") {
    const exit = outcome.result.exitCode;
    // 0: matches; 1: none. 2 (or a signal) with nothing parsed is a failure of this engine.
    if (exit !== 0 && exit !== 1 && parsed.length === 0) {
      if (prepared.regex && exit === 2) {
        throw new WorkspaceError("IO_ERROR", `The search pattern was rejected: ${outcome.result.stderr.trim() || "invalid expression"}`);
      }
      return null;
    }
  }

  const notes = [...prepared.notes];
  let complete = true;
  if (outcome.kind === "timeout") {
    complete = false;
    notes.push("The search timed out; results are partial.");
  } else if (outcome.result.truncated) {
    complete = false;
    notes.push("The search produced too much output; results are partial.");
  } else if (outcome.result.exitCode !== 0 && outcome.result.exitCode !== 1) {
    complete = false;
    notes.push("Some files could not be searched.");
  }
  if (parsed.length > prepared.max) {
    complete = false;
    notes.push(`Showing the first ${String(prepared.max)} matches.`);
  } else if (parsed.some((match) => match.capped)) {
    complete = false;
    notes.push(`Some files have more than ${String(prepared.max)} matches.`);
  }
  return finish(
    parsed.slice(0, prepared.max).map(({ capped: _capped, ...match }) => match),
    complete,
    engine,
    notes,
  );
}

type ParsedMatch = SearchResult & { capped?: boolean };

function parseRg(lines: readonly string[], environment: ExecutionEnvironment, prepared: Prepared): ParsedMatch[] {
  const results: ParsedMatch[] = [];
  const perFile = new Map<string, number>();
  for (const line of lines) {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    const record = message as { type?: string; data?: { path?: { text?: string }; lines?: { text?: string }; line_number?: number; submatches?: { start?: number }[] } };
    if (record.type !== "match" || record.data === undefined) continue;
    const guest = record.data.path?.text;
    const text = record.data.lines?.text;
    if (typeof guest !== "string" || typeof text !== "string") continue;
    const path = fromGuestPath(environment.workspacePath, guest);
    if (path === null || path === "") continue;
    const match: ParsedMatch = { path, preview: previewOf(text) };
    if (typeof record.data.line_number === "number") match.line = record.data.line_number;
    const start = record.data.submatches?.[0]?.start;
    if (typeof start === "number") match.column = columnFromByteOffset(text, start);
    const count = (perFile.get(path) ?? 0) + 1;
    perFile.set(path, count);
    if (count >= prepared.max) match.capped = true;
    results.push(match);
  }
  return results;
}

const GREP_LINE = /^(\/.*?):(\d+):(.*)$/;

function parseGrep(lines: readonly string[], environment: ExecutionEnvironment, prepared: Prepared): ParsedMatch[] {
  const results: ParsedMatch[] = [];
  const perFile = new Map<string, number>();
  for (const line of lines) {
    const found = GREP_LINE.exec(line);
    if (found === null) continue;
    const path = fromGuestPath(environment.workspacePath, found[1] as string);
    if (path === null || path === "") continue;
    const text = found[3] as string;
    const match: ParsedMatch = { path, line: Number(found[2]), preview: previewOf(text) };
    const column = columnOf(text, prepared);
    if (column !== undefined) match.column = column;
    const count = (perFile.get(path) ?? 0) + 1;
    perFile.set(path, count);
    if (count >= prepared.max) match.capped = true;
    results.push(match);
  }
  return results;
}

/** The last resort: walk, read, and match line by line, within byte and node budgets. */
async function scanWithPrimitives(environment: ExecutionEnvironment, prepared: Prepared, limits: SearchLimits): Promise<SearchOutcome> {
  const notes = [...prepared.notes, "Searched without rg or grep."];
  if (prepared.regex) {
    prepared.regex = false;
    notes.push("Regular expressions need rg or grep in the machine; matched as plain text.");
  }
  let walk;
  try {
    walk = await walkWorkspace(environment, { start: prepared.directory, ignore: prepared.ignore, maxNodes: limits.maxNodes, ...(prepared.signal === undefined ? {} : { signal: prepared.signal }) });
  } catch (error) {
    throw toWorkspaceError(error);
  }
  let complete = !walk.truncated && walk.errors.length === 0;
  if (walk.truncated) notes.push(`Stopped after listing ${String(limits.maxNodes)} entries.`);
  const results: SearchResult[] = [];
  let budget = limits.maxScanBytes;
  const decoder = new TextDecoder();
  const files = walk.entries.filter((entry) => entry.kind === "file" && hasExtension(entry.path, prepared.extensions)).sort((a, b) => a.path.localeCompare(b.path));

  outer: for (const file of files) {
    throwIfAborted(prepared.signal);
    if (file.size > limits.maxFileBytes) continue;
    if (file.size > budget) {
      complete = false;
      notes.push("Stopped after reading the scan budget.");
      break;
    }
    let bytes: Uint8Array;
    try {
      bytes = await environment.readFile(toGuestPath(environment.workspacePath, file.path));
    } catch {
      complete = false;
      continue;
    }
    budget -= bytes.byteLength;
    if (bytes.subarray(0, 8192).includes(0)) continue;
    const lines = decoder.decode(bytes).split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const text = lines[index] as string;
      const column = columnOf(text, prepared);
      if (column === undefined) continue;
      if (results.length >= prepared.max) {
        complete = false;
        notes.push(`Showing the first ${String(prepared.max)} matches.`);
        break outer;
      }
      results.push({ path: file.path, line: index + 1, column, preview: previewOf(text) });
    }
  }
  throwIfAborted(prepared.signal);
  return finish(results, complete, "listing", notes);
}
