/**
 * The browser activity block (PRD 07 §18.2).
 *
 * §18.2 asks for a transcript that reads like the PRD's own example:
 *
 * ```text
 * Browser
 *   Navigated to localhost:3000
 *   Inspected accessibility tree
 *   Found 3 form fields
 *   Captured screenshot
 *   Detected 2 console errors
 * ```
 *
 * with six requirements: group related operations, compress repetitive activity, expand individual
 * actions, display durations, display failures, link activity to browser tabs.
 *
 * ## What this module can honestly say, and what it cannot
 *
 * Three of the six are structural and are done here: grouping, compression (`×n`), durations, and
 * failures. The other two need facts this layer does not have, and the module says so rather than
 * inventing them — §17.2 forbids a line that claims something the loop never reported.
 *
 * - **"Found 3 form fields" / "Detected 2 console errors"** are *result* counts. A `ChatToolEntry`
 *   carries `result` as prose for the model, with no structured field to read, so parsing numbers out
 *   of it would be guessing. `browser_console` and `browser_network` report the real counts in their
 *   own tool results, which the user can expand on the call card; this block names the action and
 *   leaves the number to the tool that measured it.
 * - **"Link activity to browser tabs"** is a property of *where* the agent acted — the tab the app is
 *   showing. A tool call carries no tab id (the browser port always acts on the active tab), so
 *   anything printed here would be a fabricated association. The pane's own tab strip is the link.
 *
 * Keeping the block honest is worth more than matching the PRD's example line for line: a transcript
 * that says "2 console errors" when it did not count them is worse than one that says it read the
 * console.
 */

import type { ChatToolEntry } from "@/ui/chat";

/** One line of the block: what the agent did, and the one detail that identifies it. */
export interface BrowserActivityLine {
  /** The action, in the agent's own words: "Navigated to /about". */
  text: string;
  /** Milliseconds, when the loop reported them. Null while running, or for a call that never ended. */
  durationMs: number | null;
  failed: boolean;
  /** How many consecutive identical actions this line stands for. 1 unless compressed. */
  count: number;
}

export interface BrowserActivitySummary {
  /** The lines, in the order they happened. */
  lines: readonly BrowserActivityLine[];
  /** Total calls the block covers, which is the sum of each line's `count`. */
  totalCalls: number;
  /** Summed duration of the calls that reported one. Null when none did. */
  totalDurationMs: number | null;
  /** How many of them failed. */
  failures: number;
  /** True while any call is still running, so a caller can mark the block live. */
  running: boolean;
}

/** The browser tools, in the words a person reads on a call card. */
function describeAction(entry: ChatToolEntry): string {
  // The summary is the identifying argument (`path`, `url`, `selector`, …), computed once in
  // `src/ui/chat.ts`. Reusing it means this block and the call card cannot disagree.
  const detail = entry.summary.length > 0 ? ` ${entry.summary}` : "";
  switch (entry.name) {
    case "browser_navigate":
      return `Navigated to${detail || " a page"}`;
    case "browser_snapshot":
      return "Inspected the page";
    case "browser_click":
      return `Clicked${detail || " an element"}`;
    case "browser_type":
      return `Typed into${detail || " a field"}`;
    case "browser_press":
      return `Pressed${detail || " a key"}`;
    case "browser_console":
      return "Read the console";
    case "browser_network":
      return "Read the network";
    default:
      return entry.label;
  }
}

/**
 * Every browser tool, listed so the six cannot be mistyped — but matched by *prefix* below.
 *
 * A tool added to `src/agent/tools/browser.ts` later must appear in the block without anyone
 * remembering to edit this file; silently dropping an action from the activity timeline is the kind
 * of omission nobody notices until the timeline is the only record of a run.
 */
const BROWSER_TOOLS: readonly string[] = [
  "browser_snapshot",
  "browser_click",
  "browser_type",
  "browser_navigate",
  "browser_press",
  "browser_console",
  "browser_network",
];

/** True for the tools §18.2 groups: the six above, plus any `browser_*` tool added later. */
export function isBrowserTool(name: string): boolean {
  return BROWSER_TOOLS.includes(name) || name.startsWith("browser_");
}

/**
 * Build the block from a run's tool entries.
 *
 * Only browser calls contribute; a run that never touched the page yields an empty summary, which a
 * caller renders as nothing at all rather than as an empty heading.
 *
 * Consecutive *identical* actions compress (`Inspected the page ×4`) because that is the repetitive
 * case §18.2 names: a model stepping through a list inspects the page between each click, and four
 * identical lines teach a reader nothing. Different actions never merge — "Clicked Save" followed by
 * "Clicked Cancel" is two facts, not one repeated three times.
 */
export function summarizeBrowserActivity(entries: readonly (ChatToolEntry | { kind: string })[]): BrowserActivitySummary {
  const lines: BrowserActivityLine[] = [];
  let totalCalls = 0;
  let totalDurationMs: number | null = null;
  let failures = 0;
  let running = false;

  for (const raw of entries) {
    if (raw.kind !== "tool") continue;
    const entry = raw as ChatToolEntry;
    if (!isBrowserTool(entry.name)) continue;

    totalCalls += 1;
    if (entry.status === "failed") failures += 1;
    if (entry.status === "running") running = true;
    if (entry.durationMs !== null) totalDurationMs = (totalDurationMs ?? 0) + entry.durationMs;

    const text = describeAction(entry);
    const failed = entry.status === "failed";
    const last = lines[lines.length - 1];
    // Compress only when the words, the outcome and the running-ness all match: folding a failed
    // click into a succeeded one would hide the failure behind a count.
    if (last !== undefined && last.text === text && last.failed === failed && entry.status !== "running") {
      lines[lines.length - 1] = {
        ...last,
        count: last.count + 1,
        durationMs:
          last.durationMs === null || entry.durationMs === null ? last.durationMs : last.durationMs + entry.durationMs,
      };
      continue;
    }
    lines.push({ text, durationMs: entry.durationMs, failed, count: 1 });
  }

  return { lines, totalCalls, totalDurationMs, failures, running };
}

/** `1234` → `1.2 s`; `45` → `45 ms`; null → `""`, because a missing duration is not zero. */
export function formatDuration(ms: number | null): string {
  if (ms === null) return "";
  if (ms < 1000) return `${String(Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * Render the block for a transcript line.
 *
 * The heading is always "Browser" and the details are indented under it, matching §18.2's own
 * example. A caller with `lines.length === 0` should render nothing.
 */
export function describeBrowserActivity(summary: BrowserActivitySummary): string {
  if (summary.lines.length === 0) return "";
  const head = summary.running ? "Browser" : "Browser";
  const rows = summary.lines.map((line) => {
    const count = line.count > 1 ? ` ×${String(line.count)}` : "";
    const duration = formatDuration(line.durationMs);
    const took = duration === "" ? "" : ` — ${duration}`;
    const failed = line.failed ? " (failed)" : "";
    return `  ${line.text}${count}${failed}${took}`;
  });
  // A single sentence of totals, so a reader gets the shape of the run before the detail.
  const totals = [
    `${String(summary.totalCalls)} action${summary.totalCalls === 1 ? "" : "s"}`,
    summary.failures > 0 ? `${String(summary.failures)} failed` : null,
    summary.totalDurationMs === null ? null : formatDuration(summary.totalDurationMs),
  ].filter((part): part is string => part !== null);
  return [head, ...rows, `  ${totals.join(" · ")}`].join("\n");
}
