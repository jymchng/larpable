/**
 * The browser activity block (PRD 07 §18.2).
 *
 * The interesting tests are the honesty ones: §18.2's example transcript shows counts ("Found 3 form
 * fields", "Detected 2 console errors") that this layer cannot know, so the block must not claim them.
 * Those are pinned explicitly, because the tempting "improvement" is to parse them out of prose.
 */

import { describe, expect, it } from "vitest";

import {
  describeBrowserActivity,
  formatDuration,
  isBrowserTool,
  summarizeBrowserActivity,
} from "../src/ui/browser-activity";
import type { ChatToolEntry, ChatToolStatus } from "../src/ui/chat";

let nextId = 0;

function browserCall(
  name: string,
  overrides: Partial<ChatToolEntry> & { status?: ChatToolStatus } = {},
): ChatToolEntry {
  nextId += 1;
  return {
    kind: "tool",
    id: `call-${String(nextId)}`,
    name,
    label: "Read the page",
    summary: "",
    parallel: false,
    status: "ok",
    error: null,
    durationMs: 10,
    output: "",
    result: null,
    truncated: false,
    ...overrides,
  };
}

describe("isBrowserTool", () => {
  it("covers exactly the six grouped tools", () => {
    for (const name of [
      "browser_snapshot",
      "browser_click",
      "browser_type",
      "browser_navigate",
      "browser_press",
      "browser_console",
      "browser_network",
    ]) {
      expect(isBrowserTool(name)).toBe(true);
    }
  });

  it("names a key press, so a shortcut appears in the transcript", () => {
    const summary = summarizeBrowserActivity([browserCall("browser_press", { summary: "Enter" })]);
    expect(summary.lines[0]?.text).toBe("Pressed Enter");
  });

  it("excludes other tools, so a file read is not grouped as browsing", () => {
    expect(isBrowserTool("read_file")).toBe(false);
    expect(isBrowserTool("execute_command")).toBe(false);
    expect(isBrowserTool("browser")).toBe(false);
  });
});

describe("summarizeBrowserActivity", () => {
  it("is empty for a run that never touched the page", () => {
    const summary = summarizeBrowserActivity([browserCall("read_file"), browserCall("execute_command")]);
    expect(summary.lines).toEqual([]);
    expect(summary.totalCalls).toBe(0);
    expect(describeBrowserActivity(summary)).toBe("");
  });

  it("ignores non-tool entries without counting them", () => {
    const summary = summarizeBrowserActivity([
      { kind: "assistant" },
      browserCall("browser_navigate", { summary: "/about" }),
      { kind: "notice" },
    ]);
    expect(summary.totalCalls).toBe(1);
    expect(summary.lines).toHaveLength(1);
  });

  it("names the action and the argument the call card shows", () => {
    const summary = summarizeBrowserActivity([browserCall("browser_navigate", { summary: "/about" })]);
    expect(summary.lines[0]?.text).toBe("Navigated to /about");
  });

  it("falls back to the action alone when there is no identifying argument", () => {
    const summary = summarizeBrowserActivity([browserCall("browser_navigate")]);
    expect(summary.lines[0]?.text).toBe("Navigated to a page");
  });

  it("uses the tool's own label for an unrecognised browser tool", () => {
    // A tool added later must still read as words rather than vanish from the block.
    const summary = summarizeBrowserActivity([browserCall("browser_future", { label: "Future tool" })]);
    expect(summary.lines[0]?.text).toBe("Future tool");
  });

  it("compresses consecutive identical actions", () => {
    // §18.2's "compress repetitive tool activity": a model stepping a list inspects between clicks.
    const summary = summarizeBrowserActivity([
      browserCall("browser_snapshot"),
      browserCall("browser_snapshot"),
      browserCall("browser_snapshot"),
    ]);
    expect(summary.lines).toHaveLength(1);
    expect(summary.lines[0]?.count).toBe(3);
    expect(summary.lines[0]?.durationMs).toBe(30);
    expect(summary.totalCalls).toBe(3);
  });

  it("never merges different actions, even when adjacent", () => {
    const summary = summarizeBrowserActivity([
      browserCall("browser_click", { summary: "Save" }),
      browserCall("browser_click", { summary: "Cancel" }),
    ]);
    expect(summary.lines).toHaveLength(2);
  });

  it("does not hide a failure inside a compressed group", () => {
    // Folding a failed click into a succeeded one would report a count and swallow the failure.
    const summary = summarizeBrowserActivity([
      browserCall("browser_snapshot"),
      browserCall("browser_snapshot", { status: "failed", error: "no frame" }),
    ]);
    expect(summary.lines).toHaveLength(2);
    expect(summary.lines[1]?.failed).toBe(true);
    expect(summary.failures).toBe(1);
  });

  it("does not compress a call that is still running into a finished one", () => {
    const summary = summarizeBrowserActivity([browserCall("browser_snapshot"), browserCall("browser_snapshot", { status: "running", durationMs: null })]);
    expect(summary.running).toBe(true);
    expect(summary.lines).toHaveLength(2);
  });

  it("sums durations only from calls that reported one", () => {
    // A missing duration is not zero: reporting 0 ms for a call that never ended is a lie.
    const summary = summarizeBrowserActivity([
      browserCall("browser_navigate", { durationMs: 100 }),
      browserCall("browser_snapshot", { durationMs: null }),
      browserCall("browser_console", { durationMs: 50 }),
    ]);
    expect(summary.totalDurationMs).toBe(150);
    expect(summary.lines[1]?.durationMs).toBeNull();
  });

  it("reports null total duration when no call timed itself", () => {
    const summary = summarizeBrowserActivity([browserCall("browser_snapshot", { durationMs: null })]);
    expect(summary.totalDurationMs).toBeNull();
  });

  it("counts failures across the whole block, not just distinct lines", () => {
    const summary = summarizeBrowserActivity([
      browserCall("browser_snapshot", { status: "failed" }),
      browserCall("browser_click", { status: "failed" }),
      browserCall("browser_console"),
    ]);
    expect(summary.failures).toBe(2);
  });
});

describe("formatDuration", () => {
  it("uses milliseconds below a second and seconds above", () => {
    expect(formatDuration(45)).toBe("45 ms");
    expect(formatDuration(999)).toBe("999 ms");
    expect(formatDuration(1000)).toBe("1.0 s");
    expect(formatDuration(1234)).toBe("1.2 s");
  });

  it("says nothing for a duration that was never reported", () => {
    expect(formatDuration(null)).toBe("");
  });
});

describe("describeBrowserActivity", () => {
  it("renders the PRD's shape: a heading and indented actions", () => {
    const summary = summarizeBrowserActivity([
      browserCall("browser_navigate", { summary: "localhost:3000" }),
      browserCall("browser_snapshot", { durationMs: 40 }),
    ]);
    const text = describeBrowserActivity(summary);
    const lines = text.split("\n");
    expect(lines[0]).toBe("Browser");
    expect(lines[1]).toMatch(/^ {2}Navigated to localhost:3000/);
    expect(lines[2]).toMatch(/^ {2}Inspected the page/);
  });

  it("shows a failure on the line that failed", () => {
    const summary = summarizeBrowserActivity([browserCall("browser_navigate", { status: "failed", error: "refused" })]);
    expect(describeBrowserActivity(summary)).toContain("(failed)");
  });

  it("shows the compressed count on the line", () => {
    const summary = summarizeBrowserActivity([browserCall("browser_snapshot"), browserCall("browser_snapshot")]);
    expect(describeBrowserActivity(summary)).toContain("Inspected the page ×2");
  });

  it("adds a totals line, because the shape of the run matters more than any one action", () => {
    const summary = summarizeBrowserActivity([
      browserCall("browser_navigate", { durationMs: 100 }),
      browserCall("browser_snapshot", { durationMs: 400 }),
    ]);
    expect(describeBrowserActivity(summary)).toContain("2 actions · 500 ms");
  });

  it("names failures in the totals", () => {
    const summary = summarizeBrowserActivity([browserCall("browser_navigate", { status: "failed" })]);
    expect(describeBrowserActivity(summary)).toContain("1 failed");
  });

  it("does NOT claim result counts it never measured", () => {
    // The PRD's example line says "Detected 2 console errors". This layer has no structured result
    // count — `ChatToolEntry.result` is prose for the model — so printing a number would be a guess.
    // The honest line names the action; the measured count lives in the tool's own result.
    const summary = summarizeBrowserActivity([
      browserCall("browser_console", { result: "3 console messages, 2 of them errors." }),
      browserCall("browser_snapshot", { result: "Found 3 form fields." }),
    ]);
    const text = describeBrowserActivity(summary);
    expect(text).toContain("Read the console");
    expect(text).not.toMatch(/\b2 console errors\b/);
    expect(text).not.toMatch(/Found 3 form fields/);
    expect(text).not.toMatch(/\b3 form fields\b/);
  });

  it("does NOT invent a tab association", () => {
    // §18.2 wants activity linked to browser tabs, but a tool call carries no tab id — the port always
    // acts on the tab the app is showing. Printing a tab name would be a fabricated association.
    const summary = summarizeBrowserActivity([browserCall("browser_navigate", { summary: "/about" })]);
    const text = describeBrowserActivity(summary);
    expect(text).not.toMatch(/tab/i);
    expect(text).not.toMatch(/#\d/);
  });

  it("renders nothing for an empty summary rather than an empty heading", () => {
    expect(describeBrowserActivity({ lines: [], totalCalls: 0, totalDurationMs: null, failures: 0, running: false })).toBe("");
  });

  it("omits the duration when none was reported, instead of printing 0 ms", () => {
    const summary = summarizeBrowserActivity([browserCall("browser_snapshot", { durationMs: null })]);
    const text = describeBrowserActivity(summary);
    expect(text).not.toContain("0 ms");
    expect(text).not.toContain("—");
  });
});
