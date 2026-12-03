/**
 * The terminal's text size (`src/ui/terminal-preferences.ts`).
 *
 * The module's promises are the same two `editor-preferences.ts` makes — nothing is trusted,
 * nothing throws — plus the one that is specific to this record: it holds a *single* number, and
 * it is read by two parts of the tree. So the snap rules are tested against the offered list, and
 * the subscription is tested by changing the value the way the Settings row changes it and checking
 * that an already-mounted reader hears about it.
 */

// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_TERMINAL_FONT_SIZE,
  TERMINAL_FONT_SIZES,
  TERMINAL_FONT_SIZE_STORAGE_KEY,
  loadTerminalFontSize,
  parseTerminalFontSize,
  saveTerminalFontSize,
  serializeTerminalFontSize,
  setTerminalFontSize,
  stepTerminalFontSize,
  subscribeToTerminalFontSize,
  useTerminalFontSize,
  type TerminalFontSizeStorage,
} from "../src/ui/terminal-preferences";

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
  window.localStorage.clear();
});

function memoryStorage(initial: Record<string, string> = {}): TerminalFontSizeStorage & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

const BROKEN_INPUTS: readonly (string | null)[] = [
  null,
  "",
  "   ",
  "not json",
  "{",
  "null",
  "true",
  '"14"',
  "[]",
  "{}",
  "1e400",
];

describe("terminal font size: the offers", () => {
  it("offers a small bounded set, with the pane's old fixed size as the default", () => {
    expect(TERMINAL_FONT_SIZES).toEqual([11, 12, 12.5, 14, 16]);
    // The pane hard-coded 12.5 px before this preference existed; defaulting anywhere else would
    // silently resize every shell on upgrade.
    expect(DEFAULT_TERMINAL_FONT_SIZE).toBe(12.5);
    expect(TERMINAL_FONT_SIZES).toContain(DEFAULT_TERMINAL_FONT_SIZE);
  });

  it("cannot be reordered or mutated by a consumer", () => {
    expect(Object.isFrozen(TERMINAL_FONT_SIZES)).toBe(true);
  });

  it.each(BROKEN_INPUTS)("reads %j as the default", (raw) => {
    expect(parseTerminalFontSize(raw)).toBe(DEFAULT_TERMINAL_FONT_SIZE);
  });

  it.each([
    [11, 11],
    [12, 12],
    [12.5, 12.5],
    [14, 14],
    [16, 16],
    [13, 12.5],
    [15.4, 16],
    [11.2, 11],
    [10, DEFAULT_TERMINAL_FONT_SIZE],
    [-4, DEFAULT_TERMINAL_FONT_SIZE],
    [24, DEFAULT_TERMINAL_FONT_SIZE],
    // Out-of-range values fall back rather than snap: a stored 16.2 is not "nearly the largest
    // size", it is a record this app never wrote.
    [16.2, DEFAULT_TERMINAL_FONT_SIZE],
  ])("snaps a stored %s to %s", (stored, expected) => {
    expect(parseTerminalFontSize(JSON.stringify(stored))).toBe(expected);
  });
});

describe("terminal font size: stepping", () => {
  it("moves one offer at a time in each direction", () => {
    expect(stepTerminalFontSize(11, 1)).toBe(12);
    expect(stepTerminalFontSize(12, 1)).toBe(12.5);
    expect(stepTerminalFontSize(12.5, -1)).toBe(12);
    expect(stepTerminalFontSize(16, -1)).toBe(14);
  });

  it("clamps at both ends instead of wrapping", () => {
    // Wrapping would make "larger" turn a 16 px pane into an 11 px one — a button that lies about
    // which way it goes. The panel disables it there; this is the value that proves it is the end.
    expect(stepTerminalFontSize(16, 1)).toBe(16);
    expect(stepTerminalFontSize(11, -1)).toBe(11);
  });

  it("steps from a value that is not an offer, so a stale record cannot strand the buttons", () => {
    // 13 is not an offer; it snaps to 12.5 first, and the step is taken from *that*, so a stale
    // record cannot leave the buttons pointing at a neighbouring value they do not reach.
    expect(stepTerminalFontSize(13, 1)).toBe(14);
    expect(stepTerminalFontSize(13, -1)).toBe(12);
  });
});

describe("terminal font size: storage", () => {
  it("round-trips through JSON", () => {
    for (const size of TERMINAL_FONT_SIZES) {
      expect(parseTerminalFontSize(serializeTerminalFontSize(size))).toBe(size);
    }
  });

  it("loads what was saved, under its own key", () => {
    const storage = memoryStorage();
    saveTerminalFontSize(storage, 16);
    expect(storage.data[TERMINAL_FONT_SIZE_STORAGE_KEY]).toBe("16");
    expect(loadTerminalFontSize(storage)).toBe(16);
  });

  it("keeps the terminal's key separate from the editor's", async () => {
    // Two records of the same shape in one key would make a terminal size chosen here resize the
    // code editor. The literal is asserted on purpose: renaming the key silently forgets every
    // saved size, so that one change must fail a test.
    expect(TERMINAL_FONT_SIZE_STORAGE_KEY).toBe("larpable.terminal-font-size.v1");
    const { EDITOR_PREFERENCES_STORAGE_KEY } = await import("../src/ui/editor-preferences");
    expect(TERMINAL_FONT_SIZE_STORAGE_KEY).not.toBe(EDITOR_PREFERENCES_STORAGE_KEY);
  });

  it("defaults without a storage at all, and a write there is a non-save", () => {
    expect(loadTerminalFontSize(null)).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    expect(() => saveTerminalFontSize(null, 16)).not.toThrow();
  });

  it("survives a storage that refuses to read or write", () => {
    const refusing: TerminalFontSizeStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(loadTerminalFontSize(refusing)).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    expect(() => saveTerminalFontSize(refusing, 16)).not.toThrow();
  });
});

describe("terminal font size: the shared value", () => {
  it("stores the nearest offer, and returns what was actually stored", () => {
    // A caller that could write 13 would create a value the parser then refuses to load, and the
    // pane would jump back to the default on the next reload.
    expect(setTerminalFontSize(13)).toBe(12.5);
    expect(window.localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY)).toBe("12.5");
  });

  it("tells a listener about the change, and stops after it unsubscribes", () => {
    const heard: number[] = [];
    const unsubscribe = subscribeToTerminalFontSize(() => heard.push(1));
    setTerminalFontSize(14);
    expect(heard).toHaveLength(1);
    unsubscribe();
    setTerminalFontSize(11);
    expect(heard).toHaveLength(1);
  });

  it("also hears a change made in another tab", () => {
    const heard: number[] = [];
    const unsubscribe = subscribeToTerminalFontSize(() => heard.push(1));
    // `storage` fires only for *other* documents in a real browser, so the setter's own listeners
    // do not see it; dispatch the event the browser would.
    window.localStorage.setItem(TERMINAL_FONT_SIZE_STORAGE_KEY, "16");
    window.dispatchEvent(new StorageEvent("storage", { key: TERMINAL_FONT_SIZE_STORAGE_KEY }));
    expect(heard).toHaveLength(1);
    // An unrelated key is not this record, and must not repaint every terminal.
    window.dispatchEvent(new StorageEvent("storage", { key: "larpable.editor-preferences.v1" }));
    expect(heard).toHaveLength(1);
    // `key: null` is `clear()`, which can change this value too.
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(heard).toHaveLength(2);
    unsubscribe();
  });

  it("re-renders a mounted reader when the value changes", () => {
    function Probe(): unknown {
      return <span data-testid="probe">{useTerminalFontSize()}</span>;
    }
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<Probe />);
    });
    expect(container.querySelector('[data-testid="probe"]')?.textContent).toBe("12.5");
    act(() => {
      setTerminalFontSize(16);
    });
    expect(container.querySelector('[data-testid="probe"]')?.textContent).toBe("16");
    // And back down again: the store is not a one-way latch.
    act(() => {
      setTerminalFontSize(11);
    });
    expect(container.querySelector('[data-testid="probe"]')?.textContent).toBe("11");
  });
});
