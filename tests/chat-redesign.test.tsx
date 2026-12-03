// @vitest-environment jsdom
/**
 * The chat's redesigned behaviours: the screen-reader activity announcer, the markdown reply and
 * the shared draft. The transcript's older contract is covered by chat-panel.test.tsx.
 */

import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { ChatPanel } from "../src/ui/chat-panel";
import { initialChat, type ChatState, type ChatToolEntry } from "../src/ui/chat";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
}

);

function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
}

function render(state: ChatState): string {
  return renderToStaticMarkup(
    <ChatPanel state={state} onSend={() => undefined} onStop={() => undefined} unavailableReason={null} />,
  );
}

function tool(id: string, name: string, status: "running" | "ok" | "failed"): ChatToolEntry {
  return {
    kind: "tool",
    id,
    name,
    label: "Working",
    summary: "src/App.tsx",
    parallel: false,
    status,
    error: null,
    durationMs: 10,
    output: "",
    result: null,
    truncated: false,
  };
}

describe("the activity announcer (no visible activity list)", () => {
  it("shows no \"Working on your website\" list, only a screen-reader live region while tools run", () => {
    const idle = render({ ...initialChat(), entries: [tool("t1", "write_file", "ok")] });
    expect(idle).not.toContain('data-testid="chat-activity-announcer"');

    const running = render({
      ...initialChat(),
      running: true,
      entries: [tool("t1", "write_file", "ok"), tool("t2", "build_project", "running")],
    });
    expect(running).not.toContain('data-testid="chat-activity"');
    expect(running).not.toContain('data-testid="chat-activity-item"');
    expect(running).not.toContain("Working on your website");
    expect(running).not.toContain("Updated 1 file");
    // The active step is still announced, politely and visually hidden.
    expect(running).toMatch(/data-testid="chat-activity-announcer" class="sr-only" role="status" aria-live="polite">Building the site</);
  });

  it("never renders without tool activity", () => {
    const html = render({ ...initialChat(), running: true });
    expect(html).not.toContain('data-testid="chat-activity-announcer"');
  });
});

describe("the markdown reply", () => {
  it("renders headings and code from an assistant entry, and keeps the streaming mark", () => {
    const html = render({
      ...initialChat(),
      entries: [
        { kind: "assistant", id: "a1", iteration: 1, text: "# Plan\n\n```bash\nnpm install\n```", streaming: false },
      ],
    });
    expect(html).toContain('data-testid="chat-assistant"');
    expect(html).toContain('data-testid="markdown-code"');
    expect(html).toContain('class="bg-muted/70 max-w-[90%] rounded-xl px-2.5 py-1.5 text-[13px]"');
    expect(html).toContain("npm install");
    expect(html).toMatch(/data-streaming="false"/);
  });

  it("keeps a plain sentence exactly as the model wrote it", () => {
    const html = render({
      ...initialChat(),
      entries: [{ kind: "assistant", id: "a1", iteration: 1, text: "I wrote three files.", streaming: false }],
    });
    expect(html).toContain("I wrote three files.");
  });
});

describe("the shared draft", () => {
  it("renders the caller's draft and reports edits to it", () => {
    let draft = "a prompt from the landing page";
    let reported: string | null = null;
    mount(
      <ChatPanel
        state={initialChat()}
        onSend={() => undefined}
        onStop={() => undefined}
        unavailableReason={null}
        draft={draft}
        onDraftChange={(next) => {
          reported = next;
          draft = next;
        }}
      />,
    );
    const input = container!.querySelector('[data-testid="chat-input"]') as HTMLTextAreaElement;
    expect(input.value).toBe("a prompt from the landing page");
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(reported).toBe("");
  });

  it("keeps the shared draft on Enter and sends only from the send button", () => {
    const events: string[] = [];
    let draft = "build me a blog";
    function Panel() {
      return (
        <ChatPanel
          state={initialChat()}
          onSend={(text) => events.push(`send:${text}`)}
          onStop={() => undefined}
          unavailableReason={null}
          draft={draft}
          onDraftChange={(next) => {
            draft = next;
          }}
        />
      );
    }
    mount(<Panel />);
    act(() => {
      const input = container!.querySelector('[data-testid="chat-input"]') as HTMLTextAreaElement;
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(events).toEqual([]);
    expect(draft).toBe("build me a blog");
    act(() => {
      (container!.querySelector('[data-testid="chat-send"]') as HTMLButtonElement).click();
    });
    expect(events).toEqual(["send:build me a blog"]);
    expect(draft).toBe("");
  });
});
