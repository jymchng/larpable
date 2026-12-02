// @vitest-environment jsdom
/** Keyboard and draft ownership contracts for the chat panel. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ChatPanel } from "../src/ui/chat-panel";
import { initialChat } from "../src/ui/chat";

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
function input(): HTMLTextAreaElement {
  return container!.querySelector('[data-testid="chat-input"]') as HTMLTextAreaElement;
}
function change(value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const base = { state: initialChat(), onSend: (_text: string) => undefined, onStop: () => undefined, unavailableReason: null };

describe("ChatPanel interactions", () => {
  it("keeps Enter as a newline; the Arrow send button submits and clears the draft", () => {
    const sent: string[] = [];
    mount(<ChatPanel {...base} onSend={(text) => sent.push(text)} />);
    change("  make a portfolio  ");
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    act(() => input().dispatchEvent(enter));
    expect(enter.defaultPrevented).toBe(false);
    expect(sent).toEqual([]);
    expect(input().value).toBe("  make a portfolio  ");
    act(() => (container!.querySelector('[data-testid="chat-send"]') as HTMLButtonElement).click());
    expect(sent).toEqual(["make a portfolio"]);
    expect(input().value).toBe("");
  });

  it("caps a tall textarea and enables internal scrolling", () => {
    mount(<ChatPanel {...base} />);
    Object.defineProperty(input(), "scrollHeight", { configurable: true, value: 240 });
    change("one\ntwo\nthree\nfour\nfive");
    expect(input().style.height).toBe("160px");
    expect(input().style.overflowY).toBe("auto");
  });

  it("does not submit when Enter confirms IME composition", () => {
    const sent: string[] = [];
    mount(<ChatPanel {...base} onSend={(text) => sent.push(text)} />);
    change("typing with an IME");
    const composing = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(composing, "isComposing", { value: true });
    act(() => input().dispatchEvent(composing));
    expect(composing.defaultPrevented).toBe(false);
    expect(sent).toEqual([]);
    const legacyComposing = new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
    act(() => input().dispatchEvent(legacyComposing));
    expect(legacyComposing.defaultPrevented).toBe(false);
    expect(sent).toEqual([]);
  });

  it("resizes an externally supplied multiline draft on mount and update", () => {
    Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 210,
    });
    let draft = "first\nsecond";
    const renderPanel = () => <ChatPanel {...base} draft={draft} onDraftChange={(value) => { draft = value; }} />;
    mount(renderPanel());
    expect(input().style.height).toBe("160px");
    expect(input().style.overflowY).toBe("auto");
    draft = "updated\nmultiline";
    act(() => root!.render(renderPanel()));
    expect(input().style.height).toBe("160px");
    expect(input().style.overflowY).toBe("auto");
  });

  it("does not intercept Enter, regardless of composition state", () => {
    const sent: string[] = [];
    mount(<ChatPanel {...base} onSend={(text) => sent.push(text)} />);
    change("two lines");
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    act(() => input().dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    expect(sent).toEqual([]);
    expect(input().value).toBe("two lines");
  });

  it("preserves Shift+Enter for a newline without submitting", () => {
    const sent: string[] = [];
    mount(<ChatPanel {...base} onSend={(text) => sent.push(text)} />);
    change("first line");
    let event!: KeyboardEvent;
    act(() => {
      event = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true });
      input().dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(sent).toEqual([]);
    expect(input().value).toBe("first line");
  });

  it("shares a controlled draft through rerenders and clears it through its owner after send", () => {
    const sent: string[] = [];
    let draft = "Shared from landing";
    const renderPanel = () => <ChatPanel {...base} draft={draft} onDraftChange={(value) => { draft = value; }} onSend={(text) => sent.push(text)} />;
    mount(renderPanel());
    expect(input().value).toBe("Shared from landing");
    change("Edited shared draft");
    // Parent rerender supplies the canonical controlled value, as when changing workspace tabs.
    act(() => root!.render(renderPanel()));
    expect(input().value).toBe("Edited shared draft");
    act(() => (container!.querySelector('[data-testid="chat-send"]') as HTMLButtonElement).click());
    expect(sent).toEqual(["Edited shared draft"]);
    expect(draft).toBe("");
    act(() => root!.render(renderPanel()));
    expect(input().value).toBe("");
  });
});

  it("routes slash settings through the owner dispatcher when provided", () => {
    const dispatched: string[] = [];
    const sent: string[] = [];
    mount(<ChatPanel {...base} onSend={(text) => sent.push(text)} onSlashCommand={(command) => dispatched.push(command.id)} />);
    change("/settings");
    act(() => Array.from(container!.querySelectorAll('[data-testid="chat-slash-suggestions"] button'))
      .find((button) => button.textContent?.startsWith("/settings"))?.click());
    expect(dispatched).toEqual(["settings"]);
    expect(input().value).toBe("");
    expect(sent).toEqual([]);
  });

  // PRD 06 §5.7: commands are registered capabilities, and one with no working implementation is
  // not advertised. The old 20-entry catalogue (/help, /model, /tools, /export, /explain with a
  // fixed sentence, …) is gone; these replace the tests that asserted it.
  it("does not advertise commands that have no working implementation", () => {
    const dispatched: string[] = [];
    const sent: string[] = [];
    mount(<ChatPanel {...base} onSend={(text) => sent.push(text)} onSlashCommand={(command) => dispatched.push(command.id)} />);
    for (const command of ["/help", "/model", "/tools", "/export", "/deploy"]) {
      change(command);
      const names = Array.from(container!.querySelectorAll('[data-testid="chat-slash-suggestions"] button')).map((button) => button.textContent ?? "");
      expect(names.some((name) => name.startsWith(command))).toBe(false);
    }
    expect(dispatched).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("keeps model and tool controls out of the composer", () => {
    mount(<ChatPanel {...base} />);
    expect(container!.querySelector('[data-testid="chat-model-select"]')).toBeNull();
    expect(container!.querySelector('[data-testid="chat-tool-selection"]')).toBeNull();
    expect(container!.querySelector('[data-testid="chat-more-actions"]')).toBeNull();
  });

  it("dispatches a registered action command to the owner without sending a turn", () => {
    const dispatched: string[] = [];
    const sent: string[] = [];
    mount(<ChatPanel {...base} onSend={(text) => sent.push(text)} onSlashCommand={(command) => dispatched.push(command.id)} />);
    change("/build");
    act(() => (Array.from(container!.querySelectorAll('[data-testid="chat-slash-suggestions"] button')) as HTMLButtonElement[])
      .find((button) => button.textContent?.startsWith("/build"))?.click());
    expect(dispatched).toEqual(["build"]);
    expect(input().value).toBe("");
    expect(sent).toEqual([]);
  });

describe("ChatPanel run controls", () => {
  it("wires Stop to the callback and refuses sends while a run is active", () => {
    const stopped: string[] = [];
    const sent: string[] = [];
    const state = { ...initialChat(), running: true };
    mount(<ChatPanel {...base} state={state} onStop={() => stopped.push("stop")} onSend={(text) => sent.push(text)} />);
    change("try another task");
    const send = container!.querySelector('[data-testid="chat-send"]') as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    act(() => (container!.querySelector('[data-testid="chat-stop"]') as HTMLButtonElement).click());
    act(() => (container!.querySelector('[data-testid="chat-form"]') as HTMLFormElement).requestSubmit());
    expect(stopped).toEqual(["stop"]);
    expect(sent).toEqual([]);
    expect(input().value).toBe("try another task");
  });
});


describe("ChatPanel tool-call details", () => {
  it("keeps tool details collapsed initially and reveals arguments, output, result, and error on demand", () => {
    const tool = {
      kind: "tool" as const,
      id: "call-details",
      name: "build_project",
      label: "Building the site",
      summary: "/workspace",
      parallel: false,
      status: "failed" as const,
      error: "Build exited with code 1",
      durationMs: 1200,
      output: "vite build\\n",
      result: "The build failed: TS2307",
      argumentsJson: '{"directory":"/workspace"}',
      truncated: false,
    };
    mount(<ChatPanel {...base} state={{ entries: [tool], running: false, toolsRunning: 0, lastStop: "tool-errors" }} />);

    const disclosure = container!.querySelector("details") as HTMLDetailsElement;
    expect(disclosure).not.toBeNull();
    expect(disclosure.open).toBe(false);
    expect(disclosure.textContent).toContain("Building the site");
    // Native <details> retains its content in the DOM while collapsed; `open` is the
    // semantic visibility state to assert here.

    act(() => (disclosure.querySelector("summary") as HTMLElement).click());
    expect(disclosure.open).toBe(true);
    expect(disclosure.textContent).toContain('{"directory":"/workspace"}');
    expect(disclosure.textContent).toContain("vite build");
    expect(disclosure.textContent).toContain("TS2307");
    expect(disclosure.textContent).toContain("Build exited with code 1");
  });
});
