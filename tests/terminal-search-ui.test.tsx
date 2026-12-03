// @vitest-environment jsdom
/**
 * The terminal's search bar (PRD 08 §5.1 "search within output").
 *
 * The addon is mocked, so these pin the *pane's* contract: that an empty query clears instead of
 * searching, that the case toggle and the two directions reach the addon with the right
 * arguments, that closing the bar leaves no highlights behind, and that the count describes the
 * active tab's output rather than the addon's viewport.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Every `findNext`/`findPrevious`/`clearDecorations` call, in order, across all terminals. */
const addonCalls: { method: string; term?: string; options?: Record<string, unknown> }[] = [];

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    loadAddon() {}
    open() {}
    focus() {}
    dispose() {}
    write() {}
    onData() {
      return { dispose() {} };
    }
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {
      return { dispose() {} };
    }
    getSelection() {
      return "";
    }
    clearSelection() {}
    clear() {}
    paste() {}
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    findNext(term: string, options?: Record<string, unknown>) {
      addonCalls.push({ method: "findNext", term, options });
      return true;
    }
    findPrevious(term: string, options?: Record<string, unknown>) {
      addonCalls.push({ method: "findPrevious", term, options });
      return true;
    }
    clearDecorations() {
      addonCalls.push({ method: "clearDecorations" });
    }
  },
}));

vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

import { TerminalPanel } from "../src/ui/terminal-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
/** Pushes text into the fake pty's output stream. */
let push: (text: string) => Promise<void>;

function fakeSession(): Record<string, unknown> {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const output = new ReadableStream<Uint8Array>({
    start(inner) {
      controller = inner;
    },
  });
  const encoder = new TextEncoder();
  push = async (text: string) => {
    await act(async () => {
      controller?.enqueue(encoder.encode(text));
      // Longer than TRANSCRIPT_INTERVAL_MS: the pane buffers output and flushes on a timer, so
      // a shorter wait asserts before the text has reached the mirror or the parent's count.
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
  };
  return {
    write: async () => undefined,
    resize: () => undefined,
    kill: () => undefined,
    close: async () => undefined,
    output,
    ended: new Promise<never>(() => undefined),
  };
}

async function mountPanel(processes?: unknown): Promise<void> {
  addonCalls.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const openShell = vi.fn(async () => fakeSession() as never);
  await act(async () => {
    window.localStorage.clear();
    root!.render(
      <TerminalPanel
        ready
        cwd="/workspace"
        openShell={openShell}
        processes={processes as never}
      />,
    );
  });
  // Wait for the observable outcome — the screen existing — not a duration: the first mount in a
  // file pays for xterm's dynamic imports, and a fixed sleep is a guess that fails on a cold graph.
  for (let attempt = 0; attempt < 160; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    if (container.querySelector('[data-testid="terminal-screen"]') !== null) break;
  }
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
}

const toggle = () => container!.querySelector<HTMLButtonElement>('[data-testid="terminal-search-toggle"]');
const input = () => container!.querySelector<HTMLInputElement>('[data-testid="terminal-search-input"]');
const count = () => container!.querySelector('[data-testid="terminal-search-count"]')?.textContent ?? "";

/** Type into the search field the way React sees it. */
function type(value: string): void {
  const field = input()!;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function openSearch(): void {
  act(() => {
    toggle()!.click();
  });
}

beforeEach(() => {
  addonCalls.length = 0;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe("the search bar", () => {
  it("is closed until asked for, so the shell keeps the keystrokes", async () => {
    await mountPanel();
    expect(input()).toBeNull();
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens and closes", async () => {
    await mountPanel();
    openSearch();
    expect(input()).not.toBeNull();
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    openSearch();
    expect(input()).toBeNull();
  });

  it("searches as you type, case-insensitively by default", async () => {
    await mountPanel();
    openSearch();
    type("error");
    const last = addonCalls.at(-1);
    expect(last?.method).toBe("findNext");
    expect(last?.term).toBe("error");
    expect(last?.options?.caseSensitive).toBe(false);
  });

  it("clears the highlights when the query is emptied, and never searches for nothing", async () => {
    // The failure this pins: handed "", the addon matches everywhere, so the whole scrollback
    // paints as a match and the user cannot read the log they were searching.
    await mountPanel();
    openSearch();
    type("error");
    addonCalls.length = 0;
    type("");
    expect(addonCalls).toEqual([{ method: "clearDecorations" }]);
    expect(addonCalls.some((call) => call.term === "")).toBe(false);
  });

  it("searches incrementally, so the highlight follows the typing", async () => {
    // Measured gap: flipping `incremental: true` to `false` in the panel passed every other test in
    // this file, so nothing pinned the one option the feature's own comment claims. Without it the
    // addon only moves on Enter and the bar looks broken while a person types.
    await mountPanel();
    openSearch();
    type("ERR");
    const last = addonCalls.at(-1);
    expect(last?.method).toBe("findNext");
    expect(last?.options?.incremental).toBe(true);
  });

  it("passes case sensitivity through when the toggle is on", async () => {
    await mountPanel();
    openSearch();
    type("ERROR");
    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="terminal-search-case"]')!.click();
    });
    const last = addonCalls.at(-1);
    expect(last?.options?.caseSensitive).toBe(true);
    expect(
      container!
        .querySelector('[data-testid="terminal-search-case"]')!
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("steps backwards and forwards", async () => {
    await mountPanel();
    openSearch();
    type("error");
    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="terminal-search-next"]')!.click();
    });
    expect(addonCalls.at(-1)?.method).toBe("findNext");
    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="terminal-search-prev"]')!.click();
    });
    expect(addonCalls.at(-1)?.method).toBe("findPrevious");
  });

  it("disables the steppers until there is something to find", async () => {
    await mountPanel();
    openSearch();
    const next = container!.querySelector<HTMLButtonElement>('[data-testid="terminal-search-next"]')!;
    expect(next.disabled).toBe(true);
    type("error");
    expect(next.disabled).toBe(false);
  });

  it("closes on Escape and leaves no highlights behind", async () => {
    await mountPanel();
    openSearch();
    type("error");
    addonCalls.length = 0;
    act(() => {
      input()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(input()).toBeNull();
    expect(addonCalls).toContainEqual({ method: "clearDecorations" });
  });

  it("clears the highlights when the bar is closed with its button", async () => {
    await mountPanel();
    openSearch();
    type("error");
    addonCalls.length = 0;
    openSearch();
    expect(addonCalls).toContainEqual({ method: "clearDecorations" });
  });
});

describe("the match count", () => {
  it("is empty until there is a query", async () => {
    await mountPanel();
    openSearch();
    expect(count()).toBe("");
  });

  it("counts matches in the output, not in the addon's viewport", async () => {
    await mountPanel();
    await push("error: one\r\nerror: two\r\nall good\r\n");
    openSearch();
    type("error");
    expect(count()).toBe("2 matches");
  });

  it("says so when there is nothing, and respects the case toggle", async () => {
    await mountPanel();
    await push("error: one\r\nERROR: two\r\n");
    openSearch();
    // Case-insensitive by default, so `ERROR` finds both lines — that is the point of the
    // default, and getting it backwards here would make the toggle's effect unreadable.
    type("ERROR");
    expect(count()).toBe("2 matches");
    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="terminal-search-case"]')!.click();
    });
    // Now only the shouted one.
    expect(count()).toBe("1 match");
  });
});

describe("a shell appears in the process manager (PRD 08 §6)", () => {
  it("tracks the session while the tab is open and finishes it when the tab closes", async () => {
    const { ProcessRegistry } = await import("../src/agent/tools/processes");
    const processes = new ProcessRegistry(() => 1_000);
    await mountPanel(processes);

    const [row] = processes.list();
    expect(row?.source).toBe("terminal");
    expect(row?.state).toBe("running");
    expect(row?.cwd).toBe("/workspace");

    // Closing the tab must retire its row: the process manager showing a shell nobody can see is
    // worse than not showing terminal processes at all.
    act(() => {
      container!
        .querySelector<HTMLButtonElement>('[data-testid="terminal-tab-close-shell-1"]')!
        .click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(processes.list()[0]?.state).toBe("exited");
  });

  it("keeps one row per tab, and retires only the closed one", async () => {
    const { ProcessRegistry } = await import("../src/agent/tools/processes");
    const processes = new ProcessRegistry(() => 1_000);
    await mountPanel(processes);
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="terminal-new-shell"]')!.click();
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(processes.list()).toHaveLength(2);
    act(() => {
      container!
        .querySelector<HTMLButtonElement>('[data-testid="terminal-tab-close-shell-1"]')!
        .click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(processes.list().map((row) => row.state)).toEqual(["exited", "running"]);
  });
});
