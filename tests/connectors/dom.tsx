/**
 * Small DOM helpers for the connector UI tests (the repo drives React with `react-dom/client`
 * and `act`, without Testing Library).
 */

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach } from "vitest";

import type { ConnectorService } from "../../src/connectors/core/service";
import { ConnectorServiceProvider, type OpenConnectorsTarget } from "../../src/connectors/ui/context";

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
  document.body.innerHTML = "";
});

export function mount(node: ReactNode): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
  return container;
}

export function mountWithService(
  service: ConnectorService,
  node: ReactNode,
  options: { sessionId?: string; onOpenConnectors?: (target?: OpenConnectorsTarget) => void } = {},
): HTMLDivElement {
  return mount(
    <ConnectorServiceProvider
      service={service}
      sessionId={options.sessionId ?? null}
      onOpenConnectors={options.onOpenConnectors ?? null}
    >
      {node}
    </ConnectorServiceProvider>,
  );
}

/** Everything in the document (dialogs are portalled to body). */
export function q<T extends Element = HTMLElement>(selector: string): T | null {
  return document.body.querySelector<T>(selector) as T | null;
}

export function qa<T extends Element = HTMLElement>(selector: string): T[] {
  return Array.from(document.body.querySelectorAll<T>(selector)) as T[];
}

export function byTestId<T extends Element = HTMLElement>(id: string): T {
  const found = q<T>(`[data-testid="${id}"]`);
  if (found === null) throw new Error(`No element with data-testid="${id}"`);
  return found;
}

export function click(element: Element | null): void {
  if (element === null) throw new Error("click: no element");
  act(() => {
    (element as HTMLElement).click();
  });
}

/** Set an input's value the way React notices it. */
export function type(element: Element | null, value: string): void {
  if (element === null) throw new Error("type: no element");
  const input = element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : input instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

export function blur(element: Element | null): void {
  if (element === null) throw new Error("blur: no element");
  act(() => {
    element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

/** Let pending promises (service calls) settle and React re-render. */
export async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
  });
}

export function text(element: Element | null = document.body): string {
  return element?.textContent ?? "";
}
