// @vitest-environment jsdom
/**
 * The Console click-through (PRD 07 P6): a press on a row.
 *
 * ## Why this file exists separately from `console-panel.test.tsx`
 *
 * That file renders to static markup and says, in its own header, that the repository has no DOM
 * event harness — so it proves the panel *renders* `rowAction`'s decision but never presses
 * anything. The result was a click-through covering the resolver, the model, the tab wiring and
 * the `openFile` dispatch in isolation, with nothing asserting that **a press on a row reaches
 * `onOpen` with the mapped file and line**. A panel that renders a perfect button and wires no
 * handler passes every one of those tests.
 *
 * The premise was also out of date: `app-sidebar.test.tsx`, `chat-file-links.test.tsx` and others
 * mount with `createRoot` under jsdom and call `.click()`. So the harness the other file assumed
 * was missing has been here for a while; this file uses it rather than adding a dependency.
 *
 * ## What is pinned
 *
 * - an openable row dispatches exactly the resolved path and line, once, on a real press;
 * - a row the model marked unopenable is `disabled` (so the browser cannot press it) and stays
 *   inert even if a press is forced through.
 *
 * The second half matters because "disabled" is the only thing standing between a user and a
 * button that looks like it navigates and does nothing.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import type { ConsoleEntry } from "../src/preview/capture";
import { ConsolePanel } from "../src/ui/console-panel";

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

function entry(overrides: Partial<ConsoleEntry> = {}): ConsoleEntry {
  return { level: "error", text: "boom", source: "assets/app.js:1:88123", at: 0, ...overrides };
}

const mapped = { file: "src/App.tsx", line: 31, column: 7, name: null };

interface Opened {
  path: string;
  line: number | undefined;
}

function render(
  entries: readonly ConsoleEntry[],
  resolve: (generated: string) => typeof mapped | null,
): { opened: Opened[]; rows: () => HTMLElement[] } {
  const opened: Opened[] = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <ConsolePanel
        entries={entries}
        resolve={resolve}
        onOpen={(path, line) => opened.push({ path, line })}
      />,
    );
  });
  return {
    opened,
    rows: () => Array.from(container!.querySelectorAll<HTMLElement>('[data-testid="console-row"]')),
  };
}

describe("a press on a console row", () => {
  it("opens the file the source map resolved, at the mapped line", () => {
    const view = render([entry()], () => mapped);
    expect(view.rows()).toHaveLength(1);

    const button = view.rows()[0]!.querySelector("button") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    // The rendered target is the mapped one, not the generated one: pressing it must open the
    // file the user can edit, not `assets/app.js`.
    expect(button.title).toBe(`Open ${mapped.file}:${mapped.line}`);

    act(() => {
      button.click();
    });

    expect(view.opened).toEqual([{ path: mapped.file, line: mapped.line }]);
  });

  it("is inert when this build has no usable source map", () => {
    // No resolver hit: the row knows its generated location and nothing else, so there is no
    // workspace file to open.
    const view = render([entry()], () => null);
    const button = view.rows()[0]!.querySelector("button") as HTMLButtonElement;

    expect(button.disabled).toBe(true);
    // The reason is available rather than the button silently doing nothing.
    expect(button.title.length).toBeGreaterThan(0);
    expect(button.title).not.toMatch(/^Open /);

    act(() => {
      button.click();
    });

    expect(view.opened).toEqual([]);
  });
});
