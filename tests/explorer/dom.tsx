/**
 * DOM helpers for the Explorer component tests (react-dom/client + act, no Testing Library —
 * the same pattern as tests/connectors/dom.tsx).
 */

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";

import { WorkspaceExplorer, type WorkspaceExplorerProps } from "../../src/ui/explorer/workspace-explorer";
import { createWorkspaceIntents, WorkspaceIntentsContext, type WorkspaceIntent, type WorkspaceIntents } from "../../src/workspace/intents";
import { createMemoryWorkspace, type MemoryWorkspace } from "../workspace/memory-service";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// CodeMirror in jsdom is slow to mount on a loaded machine (and slower under coverage).
vi.setConfig({ testTimeout: 60_000 });

// jsdom's Range cannot measure text, and CodeMirror measures in an animation frame after
// "scroll to line". That failure is jsdom's, not the Explorer's: keep it out of the run's
// unhandled errors. (Stubbing getClientRects instead sends CodeMirror's measure loop spinning.)
window.addEventListener("error", (event) => {
  if (/getClientRects/.test(event.message)) event.preventDefault();
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  window.localStorage.clear();
  // jsdom has no layout: give CodeMirror and the menus what they measure.
  if (typeof URL.createObjectURL !== "function") {
    Object.assign(URL, { createObjectURL: () => "blob:test", revokeObjectURL: () => undefined });
  }
  if (typeof window.requestAnimationFrame !== "function") {
    window.requestAnimationFrame = (callback) => setTimeout(() => callback(Date.now()), 0) as unknown as number;
  }
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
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

export function rerender(node: ReactNode): void {
  act(() => {
    root!.render(node);
  });
}

export interface Setup {
  service: MemoryWorkspace;
  intents: WorkspaceIntents;
  dispatched: WorkspaceIntent[];
  notify: ReturnType<typeof vi.fn>;
  props: WorkspaceExplorerProps;
  render: (overrides?: Partial<WorkspaceExplorerProps>) => void;
}

export function setup(tree: Record<string, string> = {}, overrides: Partial<WorkspaceExplorerProps> = {}, options: { intents?: boolean } = {}): Setup {
  const service = createMemoryWorkspace(tree);
  const intents = createWorkspaceIntents();
  const dispatched: WorkspaceIntent[] = [];
  intents.subscribe((intent) => dispatched.push(intent));
  const notify = vi.fn();
  const props: WorkspaceExplorerProps = { service, storageKey: "project-1", onNotify: notify, ...overrides };
  const element = (extra: Partial<WorkspaceExplorerProps> = {}) =>
    options.intents === false ? (
      <WorkspaceExplorer {...props} {...extra} />
    ) : (
      <WorkspaceIntentsContext.Provider value={intents}>
        <WorkspaceExplorer {...props} {...extra} />
      </WorkspaceIntentsContext.Provider>
    );
  mount(element());
  return { service, intents, dispatched, notify, props, render: (extra) => rerender(element(extra)) };
}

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

export function row(path: string): HTMLElement {
  const found = qa('[data-testid="explorer-tree-row"]').find((element) => element.dataset.path === path);
  if (found === undefined) throw new Error(`No tree row for ${path}. Rows: ${rowPaths().join(", ")}`);
  return found;
}

export function rowPaths(): string[] {
  return qa('[data-testid="explorer-tree-row"]').map((element) => element.dataset.path ?? "");
}

export function tabPaths(): string[] {
  return qa('[data-testid="explorer-tab"]').map((element) => element.dataset.path ?? "");
}

export function click(element: Element | null, init: MouseEventInit = {}): void {
  if (element === null) throw new Error("click: no element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
  });
}

export function key(element: Element | null, keyName: string, init: KeyboardEventInit = {}): void {
  if (element === null) throw new Error("key: no element");
  act(() => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: keyName, bubbles: true, cancelable: true, ...init }));
  });
}

/** Set an input's value the way React notices it. */
export function type(element: Element | null, value: string): void {
  if (element === null) throw new Error("type: no element");
  const input = element as HTMLInputElement | HTMLSelectElement;
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

/** Let pending service promises settle and React re-render. */
export async function flush(rounds = 8): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** Flush, then wait long enough for the tree's batched re-list. */
export async function settle(): Promise<void> {
  await flush();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  await flush();
}

export function text(element: Element | null = document.body): string {
  return element?.textContent ?? "";
}

/** The EditorView behind the open editor, to type into CodeMirror. */
export async function editorView() {
  const { EditorView } = await import("@codemirror/view");
  const content = q(".cm-content");
  if (content === null) throw new Error("No CodeMirror editor is mounted.");
  const view = EditorView.findFromDOM(content);
  if (view === null) throw new Error("No EditorView for the editor.");
  return view;
}

export async function typeInEditor(value: string): Promise<void> {
  const view = await editorView();
  act(() => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
  });
}

/** Open a file by clicking its row (expanding ancestors first). */
export async function openByClick(path: string): Promise<void> {
  const parts = path.split("/");
  for (let index = 1; index < parts.length; index += 1) {
    const directory = parts.slice(0, index).join("/");
    if (row(directory).getAttribute("aria-expanded") !== "true") {
      click(row(directory));
      await settle();
    }
  }
  click(row(path));
  await settle();
}

/** Real-time wait inside act (CodeMirror defers external value updates while "typing" for 200 ms). */
export async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/** Poll (in real time, inside act) until `check` passes or `timeoutMs` elapses; robust under a loaded CI. */
export async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) return;
    await wait(50);
  }
}
