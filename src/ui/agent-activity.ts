/**
 * The agent activity timeline, derived from the transcript (UI PRD §7.3).
 *
 * The PRD's requirement is that a person can see *what the agent is doing* without
 * interpreting raw tool output — "✓ Analyzed your requirements ● Building the homepage ○
 * Generating responsive layouts" — while §17.2's honesty rules still apply: the entries
 * must reflect actual agent events, never invented ones.
 *
 * So the timeline is a *view* of the transcript the chat pane already renders, computed
 * here as a pure function: consecutive tool calls of the same kind fold into one line
 * ("Updated 3 files"), the line's state is the calls' own states (a failed call in the
 * group fails the line), and "active" means a call is running right now. Nothing else
 * feeds it — no assistant text is parsed for claims, and no state is guessed for a call
 * the loop has not reported.
 */

import type { ChatEntry, ChatState, ChatToolEntry } from "@/ui/chat";
import { describeBrowserActivity, summarizeBrowserActivity } from "@/ui/browser-activity";

/** The timeline's categories. Each maps to one icon in the pane. */
export type ActivityKind =
  | "read"
  | "write"
  | "command"
  | "scaffold"
  | "build"
  | "netlify"
  | "preview"
  | "browser"
  | "connector"
  | "other";

/**
 * What a connector tool name refers to — the shape of `ConnectorService.describeTool`'s answer
 * this module needs. Passed in rather than imported, so the timeline stays a pure function of
 * the transcript plus whatever the caller knows about tool names.
 */
export interface ActivityToolInfo {
  connectorId: string;
  connectorName: string;
  title: string;
  icon?: string;
}

export type ActivityToolResolver = (toolName: string) => ActivityToolInfo | null;

export interface ActivityItem {
  /** Stable id: the first tool call's id, so React keys survive re-derivation. */
  id: string;
  kind: ActivityKind;
  /** The human line: "Updated 3 files", "Installed packages", "Building the site". */
  phrase: string;
  /** The group's own state: any running call is active, any failed call failed. */
  state: "done" | "active" | "failed";
  /** How many tool calls the group folds. */
  count: number;
  /** For `connector` items: which connector and operation, for the icon and the words. */
  connector?: ActivityToolInfo;
}

export interface AgentActivity {
  /** The one line above the list: what the run is doing overall. */
  headline: string;
  items: ActivityItem[];
  /** The currently-active line, or null — the pane's polite live region. */
  activePhrase: string | null;
  /**
   * The §18.2 browser block, when the run touched the page (empty string otherwise).
   *
   * Carried here rather than derived by each caller so the activity timeline is one view of the
   * transcript: a caller that renders `items` and one that renders `browser` cannot disagree about
   * what happened, because both come from the same single pass.
   */
  browser: string;
}

/** How many groups the timeline keeps. A long build has many; the newest matter. */
const MAX_ITEMS = 8;

/** Which category a tool call belongs to, from the loop's own tool name. */
function kindOf(entry: ChatToolEntry): ActivityKind {
  switch (entry.name) {
    case "read_file":
    case "list_files":
    case "search_files":
      return "read";
    case "write_file":
    case "edit_file":
    case "create_directory":
    case "delete_file":
      return "write";
    case "execute_command":
    case "get_process_output":
    case "terminate_process":
    case "list_processes":
      return "command";
    case "scaffold_project":
      return "scaffold";
    case "build_project":
      return "build";
    case "ensure_netlify_config":
      return "netlify";
    case "publish_preview":
    case "preview_status":
    case "project_status":
      return "preview";
    // PRD 07 §18.2: browser work is its own category, so a run that navigates, inspects and reads
    // the console reads as one phase of browsing rather than as a pile of "other" calls.
    case "browser_snapshot":
    case "browser_click":
    case "browser_type":
    case "browser_navigate":
    case "browser_console":
    case "browser_network":
      return "browser";
    default:
      return "other";
  }
}

/** The words for a finished group of `count` calls in this category. */
function donePhrase(kind: ActivityKind, count: number, fallback: string): string {
  const n = String(count);
  switch (kind) {
    case "read":
      return count === 1 ? "Read a file" : `Read ${n} files`;
    case "write":
      return count === 1 ? "Updated 1 file" : `Updated ${n} files`;
    case "command":
      return count === 1 ? "Ran a command" : `Ran ${n} commands`;
    case "scaffold":
      return "Scaffolded the project";
    case "build":
      return "Built the site";
    case "netlify":
      return "Wrote netlify.toml";
    case "preview":
      return "Published the preview";
    case "browser":
      return count === 1 ? "Looked at the page" : `Looked at the page ${n} times`;
    case "connector":
    case "other":
      return count === 1 ? fallback : `${fallback} ×${n}`;
  }
}

/** The words for the same group while it is still running. */
function activePhraseOf(kind: ActivityKind, fallback: string): string {
  switch (kind) {
    case "read":
      return "Reading your project";
    case "write":
      return "Writing files";
    case "command":
      return "Running a command";
    case "scaffold":
      return "Scaffolding the project";
    case "build":
      return "Building the site";
    case "netlify":
      return "Writing netlify.toml";
    case "preview":
      return "Publishing the preview";
    case "browser":
      return "Looking at the page";
    case "connector":
    case "other":
      return fallback;
  }
}

/** "Used Acme Docs · Search files" / "Using …" / "Couldn't use …" (×n when folded). */
function connectorPhrase(info: ActivityToolInfo, state: ActivityItem["state"], count: number): string {
  const what = `${info.connectorName} · ${info.title}`;
  if (state === "active") return `Using ${what}`;
  if (state === "failed") return `Couldn't use ${what}`;
  return count === 1 ? `Used ${what}` : `Used ${what} ×${String(count)}`;
}

/** One tool entry as a (kind, state) pair, labelled with the loop's own words. */
function asItem(entry: ChatToolEntry, kind: ActivityKind, info: ActivityToolInfo | null): ActivityItem {
  const state = entry.status === "running" ? "active" : entry.status === "failed" ? "failed" : "done";
  if (kind === "connector" && info !== null) {
    return { id: entry.id, kind, phrase: connectorPhrase(info, state, 1), state, count: 1, connector: info };
  }
  const phrase =
    state === "active" ? activePhraseOf(kind, entry.label) : donePhrase(kind, 1, entry.label);
  return { id: entry.id, kind, phrase, state, count: 1 };
}

/**
 * Derive the timeline from a chat state.
 *
 * The walk is single pass: tool entries fold into a group when they continue the previous
 * group's kind; any other entry (text, notice) closes the current group. A group's phrase
 * is rewritten when it closes (count included), so a group being streamed shows its
 * running words and then its finished ones.
 */
export function deriveAgentActivity(state: ChatState, resolveTool?: ActivityToolResolver): AgentActivity {
  const items: ActivityItem[] = [];
  /** The connector tool each item folds, so two different connector tools never merge. */
  const foldKeys: string[] = [];
  // A sentence or a notice between two tool calls is a new phase of the run (the PRD's
  // own example reads as separate steps), so it closes the group in front of it.
  let foldable = true;

  const pushEntry = (entry: ChatToolEntry): void => {
    const info = resolveTool?.(entry.name) ?? null;
    const kind: ActivityKind = info !== null ? "connector" : kindOf(entry);
    const foldKey = info !== null ? `connector:${entry.name}` : kind;
    const last = items[items.length - 1];
    if (foldable && last !== undefined && last.kind === kind && foldKeys[foldKeys.length - 1] === foldKey) {
      const failed = entry.status === "failed" || last.state === "failed";
      const active = entry.status === "running" || last.state === "active";
      const count = last.count + 1;
      if (info !== null) {
        const groupState = failed ? "failed" : active ? "active" : "done";
        items[items.length - 1] = {
          id: last.id,
          kind,
          count,
          state: groupState,
          phrase: connectorPhrase(info, groupState, count),
          connector: info,
        };
        return;
      }
      const next: ActivityItem = {
        id: last.id,
        kind,
        count,
        state: failed ? "failed" : active ? "active" : "done",
        phrase:
          failed || active
            ? activePhraseOf(kind, entry.label)
            : donePhrase(kind, count, entry.label),
      };
      items[items.length - 1] = next;
      return;
    }
    items.push(asItem(entry, kind, info));
    foldKeys.push(foldKey);
    foldable = true;
  };

  for (const entry of state.entries) {
    if (entry.kind === "tool") pushEntry(entry);
    else foldable = false;
  }

  // The newest groups matter; the transcript keeps the full record either way.
  const trimmed = items.length > MAX_ITEMS ? items.slice(items.length - MAX_ITEMS) : items;

  const headline = state.running
    ? "Working on your website"
    : trimmed.some((item) => item.state === "failed")
      ? "The last run finished with problems"
      : trimmed.length > 0
        ? "Finished working on your website"
        : "";

  const active = trimmed.find((item) => item.state === "active");
  return {
    headline,
    items: trimmed,
    activePhrase: state.running && active !== undefined ? active.phrase : null,
    // §18.2's block, over the whole transcript rather than `trimmed`: the block compresses its own
    // repeats, so it does not need the timeline's eight-group cap and truncating it would drop the
    // navigation that explains everything after it.
    browser: describeBrowserActivity(summarizeBrowserActivity(state.entries)),
  };
}

/** Whether the transcript carries any tool activity worth a timeline. */
export function hasToolActivity(entries: readonly ChatEntry[]): boolean {
  return entries.some((entry) => entry.kind === "tool");
}
