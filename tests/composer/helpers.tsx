/** Shared jsdom helpers for the Composer component tests. */

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

export function mount(node: ReactNode): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(node));
  return container;
}

export function rerender(node: ReactNode): void {
  act(() => root!.render(node));
}

export function unmount(): void {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = "";
}

export function q<T extends Element = HTMLElement>(selector: string): T | null {
  return document.querySelector<T>(selector as never) as T | null;
}

export function byTestId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.querySelector<T>(`[data-testid="${id}"]`);
  if (element === null) throw new Error(`no element with data-testid="${id}"`);
  return element;
}

export function all(id: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
}

export function typeInto(element: HTMLTextAreaElement | HTMLInputElement, value: string): void {
  act(() => {
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

export function press(element: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
}

export function click(element: Element): void {
  act(() => {
    (element as HTMLElement).click();
  });
}

/** Let debounces, promises and effects settle. */
export async function settle(ms = 220): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/**
 * Wait until `condition` holds, or fail after `timeoutMs`.
 *
 * The alternative — `await settle(20)` and then assert — is a race, not a wait. An upload goes through
 * `file.arrayBuffer()` and an exists-then-write round trip, so on a loaded machine 20 ms is sometimes
 * not enough. That produced a test that failed roughly one run in five and, because it passed on the
 * next run, got filed as "pre-existing, not mine" for sessions. A flaky test is not a mild problem: it
 * teaches everyone to re-run rather than read, which is how real failures get waved through.
 *
 * Polling instead of sleeping keeps the test fast when the condition is already true and honest about
 * what it is waiting for.
 */
export async function waitFor(
  condition: () => boolean,
  { timeoutMs = 2_000, stepMs = 10, what = "condition" }: { timeoutMs?: number; stepMs?: number; what?: string } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out after ${String(timeoutMs)} ms waiting for ${what}`);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    });
  }
}

export function dragEvent(type: string, data: { types: string[]; payload?: Record<string, string>; files?: File[] }): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types: data.types,
      files: data.files ?? [],
      dropEffect: "none",
      getData: (format: string) => data.payload?.[format] ?? "",
    },
  });
  return event;
}
