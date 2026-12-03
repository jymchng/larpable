// @vitest-environment jsdom
/** A run of consecutive tool calls renders as one expandable summary row. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ChatPanel } from "../src/ui/chat-panel";
import { initialChat, type ChatEntry, type ChatState, type ChatToolEntry } from "../src/ui/chat";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});
function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(node));
}
const $ = (testId: string): HTMLElement | null => container!.querySelector(`[data-testid="${testId}"]`);
const $$ = (testId: string): HTMLElement[] => [...container!.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];

function tool(id: string, name: string, status: ChatToolEntry["status"] = "ok"): ChatToolEntry {
  return {
    kind: "tool",
    id,
    name,
    label: `${name} label`,
    summary: "",
    parallel: false,
    status,
    error: status === "failed" ? "boom" : null,
    durationMs: 3,
    output: "",
    result: "done",
    truncated: false,
  };
}
const say = (id: string): ChatEntry => ({ kind: "assistant", id, iteration: 0, text: "Working on it", streaming: false });
const state = (entries: ChatEntry[], running = false): ChatState => ({ ...initialChat(), entries, running });
const base = { onSend: (_text: string) => undefined, onStop: () => undefined, unavailableReason: null };

describe("ChatPanel tool groups", () => {
  it("collapses consecutive calls into one summary that expands to the unchanged rows", () => {
    mount(
      <ChatPanel
        {...base}
        state={state([say("a1"), tool("c1", "read_file"), tool("c2", "read_file"), tool("c3", "read_file"), tool("c4", "write_file"), tool("c5", "execute_command")])}
      />,
    );
    expect($$("chat-tool-group")).toHaveLength(1);
    expect($("chat-tool-group-summary")!.textContent).toBe("Read 3 files, wrote 1 file, ran 1 command");
    const toggle = $("chat-tool-group-toggle") as HTMLButtonElement;
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const list = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(list.hidden).toBe(true);
    expect(list.querySelectorAll('[data-testid="chat-tool-activity"]')).toHaveLength(5);

    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(list.hidden).toBe(false);
    // The individual rows are the same expandable rows as before.
    expect(list.querySelectorAll('[data-testid="chat-tool-toggle"]')).toHaveLength(5);

    act(() => toggle.click());
    expect(list.hidden).toBe(true);
  });

  it("renders a lone call as before, without a group", () => {
    mount(<ChatPanel {...base} state={state([say("a1"), tool("c1", "read_file"), say("a2")])} />);
    expect($$("chat-tool-group")).toHaveLength(0);
    expect($$("chat-tool-activity")).toHaveLength(1);
  });

  it("keeps a group the user expanded open while the run streams more calls into it", () => {
    const entries = [tool("c1", "read_file"), tool("c2", "read_file", "running")];
    mount(<ChatPanel {...base} state={state(entries, true)} />);
    expect($("chat-tool-group")!.getAttribute("data-status")).toBe("running");
    expect($("chat-tool-group-summary")!.textContent).toBe("Reading 2 files…");
    act(() => ($("chat-tool-group-toggle") as HTMLButtonElement).click());

    act(() =>
      root!.render(
        <ChatPanel {...base} state={state([tool("c1", "read_file"), tool("c2", "read_file"), tool("c3", "edit_file", "failed")], false)} />,
      ),
    );
    expect($("chat-tool-group-toggle")!.getAttribute("aria-expanded")).toBe("true");
    expect($("chat-tool-group")!.getAttribute("data-status")).toBe("failed");
    expect($("chat-tool-group-summary")!.textContent).toBe("Read 2 files, edited 1 file, 1 failed");
  });
});
