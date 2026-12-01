// @vitest-environment jsdom
/** Draft persistence while switching mobile Workspace stages. */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Dashboard } from "../src/ui/dashboard";
import { ChatPanel } from "../src/ui/chat-panel";
import { initialChat } from "../src/ui/chat";
import { INITIAL_ENVIRONMENT } from "../src/env/status";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe("Workspace stage draft persistence", () => {
  it("keeps the Agent draft mounted and restores it when returning from Preview", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    function Harness() {
      const [draft, setDraft] = useState("");
      return (
        <Dashboard
          version="test"
          environment={INITIAL_ENVIRONMENT}
          chat={<ChatPanel state={initialChat()} onSend={() => undefined} onStop={() => undefined} unavailableReason={null} draft={draft} onDraftChange={setDraft} />}
        />
      );
    }
    act(() => root!.render(<Harness />));

    const input = () => container!.querySelector('[data-testid="chat-input"]') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input(), "unsent draft");
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input().value).toBe("unsent draft");

    act(() => (container!.querySelector('[data-testid="nav-tab-preview"]') as HTMLButtonElement).click());
    expect(container!.querySelector('[data-testid="chat-input"]')).not.toBeNull();
    act(() => (container!.querySelector('[data-testid="nav-tab-agent"]') as HTMLButtonElement).click());
    expect(input().value).toBe("unsent draft");
  });
});
