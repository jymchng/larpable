/**
 * Collapsing a run of tool calls into one line (Composer transcript).
 *
 * The agent often fires several tools back to back — read, read, write, run — and a row per
 * call buries the conversation. `groupChatEntries` folds every run of *consecutive* tool
 * entries (nothing the user or the assistant said between them) into one group, and
 * `summarizeToolGroup` turns a group into a sentence: "Read 3 files, wrote 1 file, ran 1
 * command". Pure data in, data out, so the wording is unit-tested without a renderer.
 */

import type { ConnectorToolInfo } from "@/connectors/core/service";
import type { ChatEntry, ChatToolEntry } from "@/ui/chat";

/** One transcript row: an entry as it is, or a run of two or more tool calls. */
export type ChatTranscriptItem =
  | { kind: "entry"; id: string; entry: ChatEntry }
  | { kind: "tool-group"; id: string; entries: readonly ChatToolEntry[] };

/**
 * Fold runs of consecutive tool entries into groups.
 *
 * A lone tool call stays an ordinary entry (it renders exactly as before); two or more become
 * one `tool-group`, keyed by the first call's id so the group's identity — and whether the user
 * expanded it — survives the run growing while it streams.
 */
export function groupChatEntries(entries: readonly ChatEntry[]): ChatTranscriptItem[] {
  const items: ChatTranscriptItem[] = [];
  let run: ChatToolEntry[] = [];
  const flush = (): void => {
    if (run.length === 1) {
      const only = run[0] as ChatToolEntry;
      items.push({ kind: "entry", id: only.id, entry: only });
    } else if (run.length > 1) {
      items.push({ kind: "tool-group", id: (run[0] as ChatToolEntry).id, entries: run });
    }
    run = [];
  };
  for (const entry of entries) {
    if (entry.kind === "tool") {
      run.push(entry);
      continue;
    }
    flush();
    items.push({ kind: "entry", id: entry.id, entry });
  }
  flush();
  return items;
}

type ToolResolver = ((toolName: string) => ConnectorToolInfo | null) | undefined;

/**
 * How one kind of call is counted. `noun` phrases read "Read 3 files"; `times` phrases read
 * "Searched 2 times" (the count is of calls, not of things).
 */
interface Phrase {
  past: string;
  present: string;
  noun?: readonly [singular: string, plural: string];
}

const PHRASES: Readonly<Record<string, Phrase>> = {
  read: { past: "read", present: "reading", noun: ["file", "files"] },
  list: { past: "listed", present: "listing", noun: ["folder", "folders"] },
  search: { past: "searched", present: "searching" },
  write: { past: "wrote", present: "writing", noun: ["file", "files"] },
  edit: { past: "edited", present: "editing", noun: ["file", "files"] },
  mkdir: { past: "created", present: "creating", noun: ["folder", "folders"] },
  delete: { past: "deleted", present: "deleting", noun: ["file", "files"] },
  command: { past: "ran", present: "running", noun: ["command", "commands"] },
  process: { past: "checked", present: "checking", noun: ["process", "processes"] },
  stop: { past: "stopped", present: "stopping", noun: ["process", "processes"] },
  install: { past: "installed dependencies", present: "installing dependencies" },
  scaffold: { past: "scaffolded the project", present: "scaffolding the project" },
  build: { past: "built the project", present: "building the project" },
  netlify: { past: "configured Netlify", present: "configuring Netlify" },
  publish: { past: "published the preview", present: "publishing the preview" },
  status: { past: "checked status", present: "checking status" },
  other: { past: "used", present: "using", noun: ["tool", "tools"] },
};

/** The agent's own tools (`src/agent/tools`), by what they do to the user's project. */
const TOOL_CATEGORIES: Readonly<Record<string, keyof typeof PHRASES>> = {
  read_file: "read",
  list_files: "list",
  search_files: "search",
  write_file: "write",
  edit_file: "edit",
  create_directory: "mkdir",
  delete_file: "delete",
  execute_command: "command",
  get_process_output: "process",
  list_processes: "process",
  terminate_process: "stop",
  install_dependencies: "install",
  scaffold_project: "scaffold",
  build_project: "build",
  ensure_netlify_config: "netlify",
  publish_preview: "publish",
  preview_status: "status",
  project_status: "status",
};

/** The category a tool name falls into, for names the agent does not define by heuristic. */
function categoryOf(name: string): keyof typeof PHRASES {
  const known = TOOL_CATEGORIES[name];
  if (known !== undefined) return known;
  const lower = name.toLowerCase();
  if (/(^|_)(bash|shell|exec|command|run)(_|$)/.test(lower)) return "command";
  return "other";
}

function countPhrase(phrase: Phrase, count: number, running: boolean): string {
  const verb = running ? phrase.present : phrase.past;
  if (phrase.noun !== undefined) return `${verb} ${String(count)} ${count === 1 ? phrase.noun[0] : phrase.noun[1]}`;
  if (count === 1) return verb;
  return `${verb} ${String(count)} times`;
}

function capitalize(text: string): string {
  return text.length === 0 ? text : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export interface ToolGroupSummary {
  /** "Read 3 files, wrote 1 file, ran 1 command" — tense follows each category's own state. */
  text: string;
  /** Any call still running. */
  running: boolean;
  /** Calls that failed. */
  failed: number;
  total: number;
}

/**
 * The one line a run of tool calls reads as.
 *
 * Categories appear in the order the agent first used them. A category with a call still in
 * flight reads in the present tense ("reading 2 files"), and the whole line ends in an
 * ellipsis while anything runs. Failures are counted at the end ("1 failed"), so a group that
 * hides a failed call still says so without being expanded.
 */
export function summarizeToolGroup(entries: readonly ChatToolEntry[], resolveTool?: ToolResolver): ToolGroupSummary {
  const buckets = new Map<string, { label: (count: number, running: boolean) => string; count: number; running: boolean }>();
  let failed = 0;
  let running = false;
  for (const entry of entries) {
    if (entry.status === "failed") failed += 1;
    if (entry.status === "running") running = true;
    const connector = resolveTool?.(entry.name) ?? null;
    const key = connector !== null ? `connector:${connector.connectorId}` : categoryOf(entry.name);
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      const label =
        connector !== null
          ? (count: number, active: boolean) =>
              `${active ? "using" : "used"} ${connector.connectorName}${count === 1 ? "" : ` ${String(count)} times`}`
          : (count: number, active: boolean) => countPhrase(PHRASES[key] as Phrase, count, active);
      bucket = { label, count: 0, running: false };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (entry.status === "running") bucket.running = true;
  }
  const parts = [...buckets.values()].map((bucket) => bucket.label(bucket.count, bucket.running));
  if (failed > 0) parts.push(`${String(failed)} failed`);
  const text = `${capitalize(parts.join(", "))}${running ? "…" : ""}`;
  return { text, running, failed, total: entries.length };
}
