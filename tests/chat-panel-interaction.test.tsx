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
  it("submits a trimmed draft on Enter and clears it", () => {
    const sent: string[] = [];
    mount(<ChatPanel {...base} onSend={(text) => sent.push(text)} />);
    change("  make a portfolio  ");
    act(() => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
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

  it("lets the user switch Enter from submit to newline", () => {
    const sent: string[] = [];
    mount(<ChatPanel {...base} onSend={(text) => sent.push(text)} />);
    change("two lines");
    const toggle = container!.querySelector('[data-testid="chat-enter-mode"]') as HTMLButtonElement;
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    let event!: KeyboardEvent;
    act(() => {
      event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      input().dispatchEvent(event);
    });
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
    act(() => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    expect(sent).toEqual(["Edited shared draft"]);
    expect(draft).toBe("");
    act(() => root!.render(renderPanel()));
    expect(input().value).toBe("");
  });
});
