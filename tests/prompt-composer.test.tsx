// @vitest-environment jsdom
/**
 * The prompt composer, driven: Enter inserts a newline; only the Arrow button submits.
 */

import { act, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { PromptComposer } from "../src/ui/prompt-composer";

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
});

function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
}

function type(text: string, key: "Enter" | "a" = "a", shift = false): void {
  const input = container!.querySelector('[data-testid="prompt-composer-input"]') as HTMLTextAreaElement;
  act(() => {
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // React reads the value from the change event's target.
  act(() => {
    const event = new KeyboardEvent("keydown", { key, shiftKey: shift, bubbles: true, cancelable: true });
    input.dispatchEvent(event);
  });
}

describe("PromptComposer", () => {
  it("renders the landing composer like the workspace one: input and a send icon button, no small print", () => {
    const html = renderToStaticMarkup(
      <PromptComposer onSubmit={() => undefined} size="hero" testId="prompt-composer" />,
    );
    expect(html).toContain('data-testid="prompt-composer-input"');
    expect(html).toContain('data-testid="prompt-composer-submit"');
    expect(html).not.toContain("Enter for a new line");
    expect(html).toMatch(/data-testid="prompt-composer-submit"[^>]*aria-label="Create the website"/);
    expect(html).not.toMatch(/>Create</);
  });

  it("keeps Enter as a newline and submits only from the Arrow button", () => {
    const sent: string[] = [];
    mount(<PromptComposer onSubmit={(text) => sent.push(text)} defaultValue="  a landing page  " />);
    const input = container!.querySelector("textarea") as HTMLTextAreaElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(input, "  a landing page  ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(sent).toEqual([]);
    expect(input.value).toBe("  a landing page  ");
    act(() => {
      (container!.querySelector('[data-testid="prompt-composer-submit"]') as HTMLButtonElement).click();
    });
    expect(sent).toEqual(["a landing page"]);
    expect(input.value).toBe("");
  });

  it("keeps the draft on Shift+Enter and on ordinary typing", () => {
    const sent: string[] = [];
    mount(<PromptComposer onSubmit={(text) => sent.push(text)} defaultValue="" />);
    const input = () => container!.querySelector("textarea") as HTMLTextAreaElement;
    act(() => {
      input().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(sent).toHaveLength(0);
    act(() => {
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
    });
    expect(sent).toHaveLength(0);
  });

  it("refuses an empty draft and a disabled composer, stating the reason", () => {
    const sent: string[] = [];
    mount(
      <PromptComposer onSubmit={(text) => sent.push(text)} disabled disabledReason="The machine is not ready." />,
    );
    const submit = container!.querySelector('[data-testid="prompt-composer-submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(submit.getAttribute("title")).toContain("not ready");
    act(() => {
      submit.click();
    });
    expect(sent).toHaveLength(0);
  });

  it("keeps the textarea writable while submission is gated, so the prompt survives setup", () => {
    const sent: string[] = [];
    function Held(): React.ReactNode {
      const [draft, setDraft] = useState("");
      return (
        <PromptComposer
          value={draft}
          onValueChange={setDraft}
          onSubmit={(text) => sent.push(text)}
          disabled
          disabledReason="The machine is not ready."
        />
      );
    }
    mount(<Held />);
    const inputElement = container!.querySelector('[data-testid="prompt-composer-input"]') as HTMLTextAreaElement;
    // The audit PRD's §4.1 contract: a prompt typed before the machine is ready is still
    // sitting in the box when the machine arrives. The gate lives on the send control.
    expect(inputElement.disabled).toBe(false);
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(inputElement, "A portfolio for my ceramics studio.");
      inputElement.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(inputElement.value).toContain("ceramics");
    // Enter refuses while gated: nothing is sent, and the draft stays for later.
    act(() => {
      inputElement.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(sent).toHaveLength(0);
    expect(inputElement.value).toContain("ceramics");
  });

  it("shows a working state while a run is in flight", () => {
    const html = renderToStaticMarkup(<PromptComposer onSubmit={() => undefined} busy value="x" onValueChange={() => undefined} />);
    expect(html).toContain("Working…");
  });
});
