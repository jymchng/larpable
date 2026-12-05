/**
 * The chat pane's markup.
 *
 * Rendered with `renderToStaticMarkup` like the rest of the UI tests, because what matters is
 * what the browser receives: a prompt box that is present, a *reason* next to a disabled one,
 * a tool row whose status is the loop's own, and a visible admission when a log was clipped.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ChatPanel } from "../src/ui/chat-panel";
import { initialChat, type ChatState, type ChatToolEntry } from "../src/ui/chat";

function render(state: ChatState, unavailableReason: string | null = null): string {
  return renderToStaticMarkup(
    <ChatPanel state={state} onSend={() => undefined} onStop={() => undefined} unavailableReason={unavailableReason} />,
  );
}

const failedTool: ChatToolEntry = {
  kind: "tool",
  id: "call-1",
  name: "build_project",
  label: "Building the site",
  summary: "/workspace",
  parallel: false,
  status: "failed",
  error: "compile",
  durationMs: 1200,
  output: "vite build\n",
  result: "The build failed: TS2307",
  truncated: true,
};

describe("ChatPanel", () => {
  it("always has a prompt box and a send control, §13's starting point", () => {
    const html = render(initialChat());
    expect(html).toContain('data-testid="chat-input"');
    expect(html).toContain('data-testid="chat-send"');
    expect(html).toContain('data-testid="chat-form"');
    expect(html).toContain('id="chat-prompt"');
  });

  it("explains an empty transcript without a status line saying there are no messages", () => {
    const html = render(initialChat());
    expect(html).toContain('data-testid="chat-empty"');
    expect(html).toContain("Describe the site you want.");
    // Removed on request: "No messages yet." was a band of chrome over an empty pane that the
    // hint below already explains. With nothing to say, there is no row at all.
    expect(html).not.toContain("No messages yet.");
    expect(html).not.toContain('data-testid="chat-status"');
  });

  it("cannot send an empty draft", () => {
    const html = render(initialChat());
    expect(html).toMatch(/data-testid="chat-send"[^>]*disabled=""/);
  });

  it("states the reason it cannot send, keeps the send control disabled, and keeps the box writable", () => {
    const html = render(initialChat(), "Boot the Linux environment before asking the agent to build anything.");
    // The box stays writable on purpose (audit PRD §4.1: the prompt survives setup and can
    // be resumed) — what is gated is sending: the control, Enter, and `submit()`.
    expect(html).not.toMatch(/data-testid="chat-input"[^>]*disabled=""/);
    expect(html).toMatch(/data-testid="chat-send"[^>]*disabled=""/);
    expect(html).toContain('data-testid="chat-unavailable"');
    expect(html).toContain("Boot the Linux environment");
    expect(html).toContain("The agent is not available yet.");
  });

  it("offers Stop only while a run is in flight", () => {
    expect(render({ ...initialChat(), running: true })).toContain('data-testid="chat-stop"');
    expect(render(initialChat())).not.toContain('data-testid="chat-stop"');
  });

  it("keeps tool calls collapsed by default and exposes details only through the disclosure", () => {
    const html = render({
      entries: [failedTool],
      running: false,
      toolsRunning: 0,
      lastStop: "tool-errors",
    });
    expect(html).toContain('data-testid="chat-tool-activity"');
    expect(html).toContain('data-tool="build_project"');
    expect(html).toContain('data-status="failed"');
    expect(html).toContain("Building the site");
    expect(html).not.toContain('data-testid="chat-tool"');
    expect(html).toContain('data-testid="chat-tool-output"');
    expect(html).toContain('data-testid="chat-tool-error"');
    expect(html).toContain("TS2307");
    expect(html).toContain("vite build");
    expect(html).toMatch(/<details class="[^"]*">/);
  });

  it("renders a stop as a notice with its tone", () => {
    const html = render({
      entries: [{ kind: "notice", id: "stop-cancelled", tone: "info", text: "You cancelled this run." }],
      running: false,
      toolsRunning: 0,
      lastStop: "cancelled",
    });
    expect(html).toContain('data-testid="chat-notice"');
    expect(html).toContain('data-tone="info"');
    expect(html).toContain("You cancelled this run.");
    expect(html).toContain("The last run was cancelled.");
  });

  it("wraps a long provider error instead of letting it escape the notice's border", () => {
    // The measured failure: a real 403 key-limit message is one unbroken ~200-character token (a URL with no
    // spaces), and as a bare text node in a flex row it overflowed the panel's border rather than wrapping.
    // Asserting on the wrapper is what makes this catch the regression: the text alone renders either way.
    const long =
      "The provider did not answer (openrouter: HTTP 403 — Key limit exceeded. Manage it using https://openrouter.ai/workspaces/larpable/keys/6a1fb228d94a3eaad100d1d15c2714563e83cbbe96ab07199ea422dfb79df2f5 $0.01 of $0.01 used). Trying again, attempt 1.";
    const html = render({
      entries: [{ kind: "notice", id: "retry-1-1", tone: "warn", text: long }],
      running: true,
      toolsRunning: 0,
      lastStop: null,
    });
    // The text is still shown in full — wrapping is a layout fix, not truncation.
    expect(html).toContain("6a1fb228d94a3eaad100d1d15c2714563e83cbbe96ab07199ea422dfb79df2f5");
    const notice = html.slice(html.indexOf('data-testid="chat-notice"'));
    expect(notice).toContain("break-words");
    expect(notice).toContain("min-w-0");
    // And not swallowed by an `overflow-hidden`/`truncate` fix, which would hide the end of the reason.
    expect(notice.slice(0, notice.indexOf("</li>"))).not.toContain("truncate");
  });

  it("marks a streamed answer as still streaming, and a finished one as not", () => {
    const streaming = render({
      entries: [{ kind: "assistant", id: "assistant-1", iteration: 1, text: "Writing index.html", streaming: true }],
      running: true,
      toolsRunning: 0,
      lastStop: null,
    });
    expect(streaming).toContain('data-streaming="true"');

    const finished = render({
      entries: [{ kind: "assistant", id: "assistant-1", iteration: 1, text: "Writing index.html", streaming: false }],
      running: false,
      toolsRunning: 0,
      lastStop: "complete",
    });
    expect(finished).toContain('data-streaming="false"');
    expect(finished).not.toContain("Ready for the next instruction.");
    expect(finished).not.toContain('data-testid="chat-status"');
    expect(finished).toContain("The agent finished.");
  });

  it("shows the user's own words in the transcript", () => {
    const html = render({
      entries: [{ kind: "user", id: "user-1", text: "Build me a portfolio" }],
      running: false,
      toolsRunning: 0,
      lastStop: null,
    });
    expect(html).toContain('data-testid="chat-user"');
    expect(html).toContain("Build me a portfolio");
  });

  it("counts running tool calls in the status line", () => {
    const html = render({ ...initialChat(), running: true, toolsRunning: 2 });
    expect(html).toContain("2 tool calls running");
  });

  it("draws no rule under the status row, and animates the words only while a run is live", () => {
    const running = render({ ...initialChat(), running: true, toolsRunning: 0 });
    // The request that produced this test: "when the agent is Thinking…, under it there is a
    // line, remove that line". The row keeps its words; it no longer draws a bottom border.
    const row = running.match(/<div class="([^"]*)"[^>]*>\s*<p data-testid="chat-status"/)?.[1] ?? "";
    expect(row).not.toContain("border-b");
    // Active, so the words carry the sweep and the ellipsis is three travelling dots — the only
    // evidence in a 60-second provider call that the app has not frozen.
    expect(running).toContain('data-live="true"');
    expect(running).toContain("chat-status-live__sweep");
    expect(running).toContain("chat-status-live__dots");
    // The sentence itself is unchanged: the animation decorates it, it does not rewrite it.
    expect(running).toContain("Thinking");
  });

  it("leaves a finished run's status line still — nothing is pretending to work", () => {
    const finished = render({
      entries: [{ kind: "user", id: "user-1", text: "Build me a portfolio" }],
      running: false,
      toolsRunning: 0,
      lastStop: "cancelled",
    });
    expect(finished).toContain("The last run was cancelled.");
    expect(finished).toContain('data-live="false"');
    expect(finished).not.toContain("chat-status-live__sweep");
    expect(finished).not.toContain("chat-status-live__dots");
  });
});
