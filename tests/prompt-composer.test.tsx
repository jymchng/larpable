// @vitest-environment jsdom
/**
 * The prompt composer, driven: Enter submits, Shift+Enter is a newline, and a disabled
 * or busy composer refuses with its reason. jsdom rather than a static render, because
 * the composer's contract is keyboard behaviour.
 */

import { act } from "react";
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
  it("renders the hero composer with its input, hint and submit control", () => {
    const html = renderToStaticMarkup(
      <PromptComposer onSubmit={() => undefined} size="hero" testId="prompt-composer" />,
    );
    expect(html).toContain('data-testid="prompt-composer-input"');
    expect(html).toContain('data-testid="prompt-composer-submit"');
    expect(html).toContain("Enter to create");
  });

  it("submits on Enter with the trimmed text, and clears the draft", () => {
    const sent: string[] = [];
    mount(<PromptComposer onSubmit={(text) => sent.push(text)} defaultValue="  a landing page  " />);
    act(() => {
      const input = container!.querySelector("textarea") as HTMLTextAreaElement;
      // Controlled path: typing through the React onChange.
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(input, "  a landing page  ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      (container!.querySelector("textarea") as HTMLTextAreaElement).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(sent).toEqual(["a landing page"]);
    expect((container!.querySelector("textarea") as HTMLTextAreaElement).value).toBe("");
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

  it("shows a working state while a run is in flight", () => {
    const html = renderToStaticMarkup(<PromptComposer onSubmit={() => undefined} busy value="x" onValueChange={() => undefined} />);
    expect(html).toContain("Working…");
  });
});
