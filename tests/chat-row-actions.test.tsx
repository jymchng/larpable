// @vitest-environment jsdom
/**
 * Copy and send-again on transcript rows (user request: "Make all the user messages copyable and
 * restorable (which means to send the same user prompt again) and all the agent messages copyable").
 *
 * What is asserted, and why each part is worth a test rather than an inspection:
 *
 * - **Copy exists on both roles.** A user message and an assistant message each carry exactly one copy
 *   control. The failure this guards is a control that only appears on one side.
 * - **Copy sends the *entry's* text**, not the row's rendered text. The assistant row renders markdown,
 *   so `textContent` is the rendered prose; copying that would drop the markdown the user wrote or the
 *   agent produced. The test therefore asserts the clipboard received the source string.
 * - **A clipboard failure is visible.** `navigator.clipboard` does not exist in an insecure context, and
 *   `writeText` rejects when unfocused. The control must say so (glyph + label), because a copy button
 *   that silently does nothing is a lie.
 * - **Restore re-sends the *original* text** through the same callback a typed prompt uses.
 * - **A streaming reply has no copy control**: copying a half-written answer is never what is meant.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatPanel } from "../src/ui/chat-panel";
import { initialChat, type ChatState } from "../src/ui/chat";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.useRealTimers();
});

function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(node));
}

const USER_TEXT = "Build me a **login** page with `src/auth.ts`.";
const ASSISTANT_TEXT = "Added `login()` to src/auth.ts.";

function state(overrides: Partial<ChatState> = {}): ChatState {
  // Built on the product's own `initialChat()` so a field added to `ChatState` later cannot silently
  // make this fixture invalid — the first version typed a hand-written object and every test failed on
  // `status.length` being undefined.
  return {
    ...initialChat(),
    entries: [
      { kind: "user", id: "u1", text: USER_TEXT } as const,
      { kind: "assistant", id: "a1", text: ASSISTANT_TEXT, streaming: false } as const,
    ],
    ...overrides,
  };
}

function groupByRole(testid: string): HTMLElement[] {
  return [...container!.querySelectorAll(`[data-testid="${testid}"]`)] as HTMLElement[];
}

function copyButton(role: "user" | "assistant"): HTMLElement {
  const row = container!.querySelector(`[data-testid="chat-${role}"]`)!;
  return row.querySelector('[data-testid="chat-row-copy"]') as HTMLElement;
}

function click(element: HTMLElement): void {
  act(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("copy on transcript rows", () => {
  it("puts exactly one copy control on a user message and one on an assistant message", () => {
    mount(<ChatPanel state={state()} onSend={() => undefined} onStop={() => undefined} unavailableReason={null} />);

    expect(copyButton("user")).not.toBeNull();
    expect(copyButton("assistant")).not.toBeNull();
    // One per row, not one per row-and-some-nesting.
    expect(groupByRole("chat-row-copy")).toHaveLength(2);
  });

  it("copies the entry's source text, not the rendered prose of a markdown reply", async () => {
    const writes: string[] = [];
    vi.stubGlobal("navigator", {
      ...globalThis.navigator,
      clipboard: { writeText: (text: string) => (writes.push(text), Promise.resolve()) },
    });

    mount(<ChatPanel state={state()} onSend={() => undefined} onStop={() => undefined} unavailableReason={null} />);

    click(copyButton("assistant"));
    await flush();

    // The markdown source, backticks and all — not "Added login() to src/auth.ts.".
    expect(writes).toEqual([ASSISTANT_TEXT]);
  });

  it("copies a user message's own text, including its markdown", async () => {
    const writes: string[] = [];
    vi.stubGlobal("navigator", {
      ...globalThis.navigator,
      clipboard: { writeText: (text: string) => (writes.push(text), Promise.resolve()) },
    });

    mount(<ChatPanel state={state()} onSend={() => undefined} onStop={() => undefined} unavailableReason={null} />);

    click(copyButton("user"));
    await flush();

    expect(writes).toEqual([USER_TEXT]);
  });

  it("says so when the clipboard is unavailable, instead of silently doing nothing", async () => {
    // No `navigator.clipboard` at all — the insecure-context case.
    vi.stubGlobal("navigator", { ...globalThis.navigator, clipboard: undefined });

    mount(<ChatPanel state={state()} onSend={() => undefined} onStop={() => undefined} unavailableReason={null} />);

    const button = copyButton("user");
    expect(button.getAttribute("aria-label")).toBe("Copy message");
    click(button);
    await flush();
    expect(container!.querySelector('[data-testid="chat-user"]')!.querySelector('[data-testid="chat-row-copy"]')!
      .getAttribute("aria-label")).toBe("Copy failed");
  });

  it("does not offer copy on a reply that is still streaming", () => {
    mount(
      <ChatPanel
        state={state({ entries: [{ kind: "user", id: "u1", text: USER_TEXT }, { kind: "assistant", id: "a1", text: "Adde", streaming: true }] })}
        onSend={() => undefined}
        onStop={() => undefined}
        unavailableReason={null}
      />,
    );

    expect(copyButton("user")).not.toBeNull();
    expect(container!.querySelector('[data-testid="chat-assistant"]')!.querySelector('[data-testid="chat-row-copy"]')).toBeNull();
  });
});

describe("send-again on a user message", () => {
  it("offers restore only on the user row, never on the assistant row", () => {
    mount(
      <ChatPanel
        state={state()}
        onSend={() => undefined}
        onRestore={() => undefined}
        onStop={() => undefined}
        unavailableReason={null}
      />,
    );

    const userRestore = container!.querySelector('[data-testid="chat-user"]')!.querySelector('[data-testid="chat-row-restore"]');
    const assistantRestore = container!
      .querySelector('[data-testid="chat-assistant"]')!
      .querySelector('[data-testid="chat-row-restore"]');
    expect(userRestore).not.toBeNull();
    expect(assistantRestore).toBeNull();
  });

  it("re-sends the original text through the same callback a typed prompt uses", () => {
    const resent: string[] = [];
    mount(
      <ChatPanel
        state={state()}
        onSend={(text) => resent.push(`send:${text}`)}
        onRestore={(text) => resent.push(`restore:${text}`)}
        onStop={() => undefined}
        unavailableReason={null}
      />,
    );

    click(container!.querySelector('[data-testid="chat-user"]')!.querySelector('[data-testid="chat-row-restore"]') as HTMLElement);

    // The exact source text, and via `onRestore` — the app passes `chat.send` for both, so a restored
    // prompt meets the same gate and queue as a typed one.
    expect(resent).toEqual([`restore:${USER_TEXT}`]);
  });

  it("renders no restore control when the caller cannot resend", () => {
    mount(<ChatPanel state={state()} onSend={() => undefined} onStop={() => undefined} unavailableReason={null} />);
    expect(container!.querySelector('[data-testid="chat-row-restore"]')).toBeNull();
  });
});
