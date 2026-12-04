/**
 * The terminal panel's two user-facing handles: the text size and the tab name.
 *
 * xterm is mocked here, and only xterm. Everything else in the test — the panel's own state, the
 * pure tab rules, the preference store — is the real code, because those are what these tests are
 * about: a size that must reach the *constructor of a running shell* and a label that must survive
 * Enter, Escape and an accidental empty one. The real xterm needs a canvas and a real layout, so a
 * test that used it would be measuring jsdom rather than the panel.
 *
 * The mock records the options each terminal was constructed with, which is the only honest way to
 * assert "the pane draws at 14 px" without reading pixels.
 */

// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface CreatedTerminal {
  options: Record<string, unknown>;
  opened: number;
  writes: string[];
  disposed: boolean;
}

const created: CreatedTerminal[] = [];

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      // xterm copies the options object; the mock keeps a copy of the *constructor's* argument and
      // exposes it as `options` afterwards, which is what a later `options.fontSize = …` mutates.
      this.options = { ...options };
      created.push({ options: this.options, opened: 0, writes: [], disposed: false });
    }
    loadAddon() {}
    open() {
      const record = created[created.length - 1];
      if (record) record.opened += 1;
    }
    onData() {
      return { dispose: () => undefined };
    }
    registerLinkProvider() {
      return { dispose: () => undefined };
    }
    getSelection() {
      return "";
    }
    clearSelection() {}
    clear() {}
    paste() {}
    focus() {}
    dispose() {
      const record = created[created.length - 1];
      if (record) record.disposed = true;
    }
    write(text: string) {
      const record = created[created.length - 1];
      if (record) record.writes.push(text);
    }
    refresh() {}
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

import { TerminalPanel } from "../src/ui/terminal-panel";
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  TERMINAL_FONT_SIZE_STORAGE_KEY,
  setTerminalFontSize,
} from "../src/ui/terminal-preferences";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Poll until `condition` holds, yielding to the real event loop between attempts.
 *
 * Used instead of a fixed sleep wherever the test needs "the panel has processed this". A sleep is a
 * claim about how long the work takes, and this file learned that the hard way: under a loaded
 * machine the 30 ms after an output chunk was not enough for React to consume it, so the assertion
 * ran against the previous render and reported a *wrong directory* — a red test that says the
 * product is broken when the test is. Polling for the outcome instead makes the budget generous and
 * the failure message truthful.
 *
 * Returns whether it held; callers that require it assert on the value so the diff shows the real
 * one rather than a bare "timed out".
 */
async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (condition()) return true;
    if (Date.now() > deadline) return false;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

/** The text the panel has handed to the (mocked) terminal, in order. */
function terminalText(): string {
  return created.map((record) => record.writes.join("")).join("");
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function fakeSession(): {
  write: (data: string | Uint8Array) => Promise<void>;
  resize: (cols: number, rows: number) => void;
  kill: () => void;
  close: () => Promise<void>;
  output: ReadableStream<Uint8Array>;
  ended: Promise<never>;
} {
  return {
    write: async () => undefined,
    resize: () => undefined,
    kill: () => undefined,
    close: async () => undefined,
    output: new ReadableStream<Uint8Array>({ start() {} }),
    ended: new Promise<never>(() => undefined),
  };
}

/**
 * A session whose output the test drives.
 *
 * Needed for the §8 command-finished hint: the behaviour is "a burst of output goes quiet", which
 * cannot be observed at all from a stream that never emits.
 */
function controllableSession(): {
  session: ReturnType<typeof fakeSession>;
  emit: (text: string) => void;
  /** Everything the panel has written to the pty, in order. */
  written: string[];
} {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const output = new ReadableStream<Uint8Array>({
    start(next) {
      controller = next;
    },
  });
  const written: string[] = [];
  return {
    session: {
      ...fakeSession(),
      output,
      // Recorded rather than discarded: an insert is a write to the pty, so the only way to see it
      // is to look at what the panel sent.
      write: async (data: string | Uint8Array) => {
        written.push(typeof data === "string" ? data : new TextDecoder().decode(data));
      },
    },
    emit: (text: string) => {
      controller?.enqueue(new TextEncoder().encode(text));
    },
    written,
  };
}

/**
 * Mount the real panel against a fake pty, and let its async open path finish.
 *
 * The panel loads xterm and its fit addon through dynamic `import()`s, and the *first* mount in a
 * file pays for that: on a cold module graph the fixed 250 ms below is not enough, so the shell
 * had not opened yet and a test with no warm-up saw zero Terminals. Warming the graph once here
 * keeps every test's budget meaning "let the pty settle" rather than "outwait a first import".
 * (Found by measurement: adding one throwaway mount before the failing test made it pass.)
 */
async function mountPanel(
  storedSize?: number,
  session?: () => unknown,
  onOpenCwd?: (cwd: string) => void,
  onCommandFinished?: () => void,
  insertAtPrompt?: { text: string; token: number },
): Promise<{ openShell: ReturnType<typeof vi.fn>; update: (next: { text: string; token: number }) => Promise<void> }> {
  created.length = 0;
  const openShell = vi.fn(async () => (session?.() ?? fakeSession()) as never);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  /** Re-render with a new insert request, the way `App` does when an intent arrives. */
  const update = async (next: { text: string; token: number }): Promise<void> => {
    await act(async () => {
      root!.render(
        <TerminalPanel
          ready
          cwd="/workspace"
          openShell={openShell}
          onOpenCwd={onOpenCwd}
          {...(onCommandFinished === undefined ? {} : { onCommandFinished })}
          insertAtPrompt={next}
        />,
      );
    });
  };
  await act(async () => {
    // The size is arranged in the same synchronous block as the render, so what the shell is
    // constructed with cannot be changed from under the test between the two statements. The clear
    // is here for the same reason: with `--localstorage-file` Node's `localStorage` is one store
    // shared by every test *process*, so another suite's write can land between `beforeEach` and
    // the mount.
    window.localStorage.clear();
    if (storedSize !== undefined) setTerminalFontSize(storedSize);
    root!.render(
      <TerminalPanel
        ready
        cwd="/workspace"
        openShell={openShell}
        onOpenCwd={onOpenCwd}
        {...(onCommandFinished === undefined ? {} : { onCommandFinished })}
        {...(insertAtPrompt === undefined ? {} : { insertAtPrompt })}
      />,
    );
  });
  // The shell's effect awaits two dynamic imports, then the pty. A fixed sleep is a guess: on a
  // cold module graph the first mount in a file had not opened its shell by the time a 250 ms
  // timer expired, which read as "the panel never made a Terminal". So wait for the observable
  // outcome — the constructor having run *and* the pty having resolved — rather than a duration.
  // "A Terminal exists" is not "the panel is ready": the constructor runs before the pty resolves
  // and before React has committed the tab strip, so a test that presses a key the moment `created`
  // becomes non-empty can still be looking at the previous render. Wait for the shell to report
  // itself connected, which is the state every test below actually assumes.
  for (let attempt = 0; attempt < 160; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    if (created.length > 0 && container.querySelector('[data-testid="terminal-screen"]') !== null) break;
  }
  // The pending-settle sleep that used to sit here is gone: every test below needs the tab strip
  // to exist, which is an observable state, so wait for that instead of for a duration.
  await waitFor(() => container !== null && container.querySelector('[data-testid="terminal-tab-shell-1"]') !== null);
  return { openShell, update };
}

function tab(id = "shell-1"): HTMLButtonElement | null {
  return container!.querySelector<HTMLButtonElement>(`[data-testid="terminal-tab-${id}"]`);
}

function renameField(): HTMLInputElement | null {
  return container!.querySelector<HTMLInputElement>('[data-testid^="terminal-tab-rename-"]');
}

/** Type a value the way a user does: React's onChange, then the key that ends the edit. */
function type(value: string): void {
  const field = renameField()!;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string): void {
  act(() => {
    renameField()!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

beforeEach(() => {
  try {
    window.localStorage.clear();
  } catch {
    // A storage that refuses to clear is still a storage the panel must survive.
  }
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
  vi.clearAllMocks();
  try {
    window.localStorage.clear();
  } catch {
    // Nothing to clear.
  }
});

describe("TerminalPanel: text size", () => {
  it("opens a shell at the stored size, not at the size the pane used to hard-code", async () => {
    await mountPanel(16);
    expect(created).toHaveLength(1);
    expect(created[0]?.options.fontSize).toBe(16);
  });

  it("falls back to 12.5 px when nothing has been chosen, so an upgrade moves nothing", async () => {
    await mountPanel();
    expect(created[0]?.options.fontSize).toBe(DEFAULT_TERMINAL_FONT_SIZE);
  });

  it("applies a new size to the shell that is already running, without re-opening its pty", async () => {
    const { openShell } = await mountPanel();
    // This is the whole point of `setFontSize` on the handle: re-running the shell's effect would
    // close the pty and start a second shell, which is how a font-size click kills a running build.
    act(() => {
      setTerminalFontSize(14);
    });
    expect(created).toHaveLength(1);
    expect(created[0]?.options.fontSize).toBe(14);
    expect(created[0]?.disposed).toBe(false);
    expect(openShell).toHaveBeenCalledTimes(1);
  });

  it("steps the size from the pane's own header and stores the result", async () => {
    await mountPanel(12.5);
    expect(container!.querySelector('[data-testid="terminal-font-size"]')?.textContent).toBe("12.5");
    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="terminal-font-larger"]')!.click();
    });
    expect(container!.querySelector('[data-testid="terminal-font-size"]')?.textContent).toBe("14");
    expect(window.localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY)).toBe("14");
    expect(created[0]?.options.fontSize).toBe(14);
    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="terminal-font-smaller"]')!.click();
    });
    expect(container!.querySelector('[data-testid="terminal-font-size"]')?.textContent).toBe("12.5");
  });

  it("disables the steppers at the ends rather than wrapping around", async () => {
    await mountPanel(11);
    const smaller = container!.querySelector<HTMLButtonElement>('[data-testid="terminal-font-smaller"]')!;
    expect(smaller.disabled).toBe(true);
    const larger = container!.querySelector<HTMLButtonElement>('[data-testid="terminal-font-larger"]')!;
    expect(larger.disabled).toBe(false);
    act(() => {
      setTerminalFontSize(16);
    });
    expect(larger.disabled).toBe(true);
    expect(smaller.disabled).toBe(false);
  });
});

describe("TerminalPanel: renaming a tab", () => {
  it("turns the label into a field on double-click and commits what was typed on Enter", async () => {
    await mountPanel();
    expect(tab()?.textContent).toBe("Shell 1");
    act(() => {
      tab()!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(renameField()?.value).toBe("Shell 1");
    // The field replaces the tab button rather than sitting beside it: a tab being renamed is not
    // a link any more, and two controls that mean the same thing in a 15 px strip is one too many.
    expect(tab()).toBeNull();
    type("build watcher");
    press("Enter");
    expect(renameField()).toBeNull();
    expect(tab()?.textContent).toBe("build watcher");
    expect(tab()?.getAttribute("aria-label")).toBe("build watcher (connected)");
  });

  it("reverts on Escape, keeping the old label", async () => {
    await mountPanel();
    act(() => {
      tab()!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    type("throw this away");
    press("Escape");
    expect(renameField()).toBeNull();
    expect(tab()?.textContent).toBe("Shell 1");
  });

  it("keeps the previous label when the field is emptied, rather than leaving a blank tab", async () => {
    await mountPanel();
    act(() => {
      tab()!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    type("   ");
    press("Enter");
    expect(tab()?.textContent).toBe("Shell 1");
    // A blank tab would be unlabelled *and* unidentifiable: there would be nothing left to
    // double-click to fix it.
    expect(tab()?.textContent).not.toBe("");
  });

  it("commits on blur, so clicking away does not throw the typing away", async () => {
    await mountPanel();
    act(() => {
      tab()!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    type("logs");
    act(() => {
      // A blur, the way React sees it: `focusout` is the bubbling event its `onBlur` listens for,
      // and it also fires when focus leaves the document the way a click elsewhere does.
      renameField()!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(renameField()).toBeNull();
    expect(tab()?.textContent).toBe("logs");
  });

  it("renames only the tab that was double-clicked", async () => {
    await mountPanel();
    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="terminal-new-shell"]')!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    act(() => {
      tab("shell-2")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    type("second");
    press("Enter");
    expect(tab("shell-1")?.textContent).toBe("Shell 1");
    expect(tab("shell-2")?.textContent).toBe("second");
  });
});

describe("working directory (PRD 08 §5.3)", () => {
  /**
   * A session whose output the test can push into, chunk by chunk.
   *
   * `push` enqueues a chunk and then waits until the panel has actually written it to the terminal,
   * which is the observable proof that the reader loop consumed it (the panel scans for the OSC 7
   * escape and then calls `terminal.write`). The previous version slept 30 ms and hoped.
   */
  function streamedSession(): {
    session: Record<string, unknown>;
    push: (text: string) => Promise<void>;
  } {
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    const output = new ReadableStream<Uint8Array>({
      start(inner) {
        controller = inner;
      },
    });
    const encoder = new TextEncoder();
    const push = async (text: string) => {
      const seen = terminalText();
      await act(async () => {
        controller?.enqueue(encoder.encode(text));
      });
      const consumed = await waitFor(() => terminalText().length > seen.length);
      expect(consumed, `the panel never consumed the chunk ${JSON.stringify(text)}`).toBe(true);
    };
    return {
      session: { ...fakeSession(), output },
      push,
    };
  }

  const shownCwd = () => container!.querySelector('[data-testid="terminal-cwd"]')?.textContent;

  /**
   * Assert the displayed directory, giving React a generous budget to get there first.
   *
   * The assertion still runs against the real value, so a genuine regression prints the directory
   * it actually showed — polling does not hide the difference, it just stops a busy machine from
   * inventing one.
   */
  async function expectCwd(expected: string): Promise<void> {
    await waitFor(() => shownCwd() === expected);
    expect(shownCwd()).toBe(expected);
  }

  it("shows the directory the session opened in before the shell reports one", async () => {
    // A fact, not a guess: `/workspace` is where `openShell` was told to start.
    await mountPanel();
    expect(shownCwd()).toBe("/workspace");
  });

  it("switches to the directory the shell reports, and follows a later cd", async () => {
    const { session, push } = streamedSession();
    await mountPanel(undefined, () => session);
    await push("\u001b]7;file://localhost/workspace/src\u0007$ ");
    await expectCwd("/workspace/src");
    // A second report moves the display: the shell said it, so the pane shows it.
    await push("\u001b]7;file://localhost/workspace/tests\u0007$ ");
    await expectCwd("/workspace/tests");
  });

  it("reads a report split across two reads rather than waiting for the next cd", async () => {
    // The failure this prevents: the escape arrives in two chunks, the pane ignores the first
    // half, and the directory appears to lag one `cd` behind for ever.
    const { session, push } = streamedSession();
    await mountPanel(undefined, () => session);
    await push("output\r\n\u001b]7;file://localhost/work");
    // The carry is incomplete, so nothing may have moved yet. Give React its chance to move it if
    // it were going to, then assert it did not — a bare assertion here would also pass on a panel
    // that had not processed the chunk at all.
    await waitFor(() => shownCwd() === "/workspace/lib", 250);
    expect(shownCwd()).toBe("/workspace");
    await push("space/lib\u0007$ ");
    await expectCwd("/workspace/lib");
  });

  it("does not move when the output never reports a directory", async () => {
    // §5.3: no fake directory. Untracked output leaves the opening directory in place.
    const { session, push } = streamedSession();
    await mountPanel(undefined, () => session);
    await push("$ cd /etc && pwd\r\n/etc\r\n$ ");
    // Same reasoning as above: wait out the chance for a wrong move before asserting the right one.
    await waitFor(() => shownCwd() !== "/workspace", 250);
    expect(shownCwd()).toBe("/workspace");
  });
});

describe("open the directory in the Explorer (PRD 08 §5.3)", () => {
  it("hands over the directory the shell reported, not the one it opened in", async () => {
    // The pair §5.3 asks for: display the current directory *and* open it. A button that sent the
    // Explorer to the starting directory would satisfy neither.
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    const output = new ReadableStream<Uint8Array>({
      start(inner) {
        controller = inner;
      },
    });
    const opened: string[] = [];
    await mountPanel(undefined, () => ({ ...fakeSession(), output }), (cwd) => opened.push(cwd));
    const before = terminalText();
    await act(async () => {
      controller?.enqueue(new TextEncoder().encode("\u001b]7;file://localhost/workspace/src\u0007$ "));
    });
    // Wait for the panel to consume the chunk, and for the cwd control to read the new directory.
    await waitFor(() => terminalText().length > before.length);
    await waitFor(() => container!.querySelector('[data-testid="terminal-cwd"]')?.textContent === "/workspace/src");
    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="terminal-cwd"]')!.click();
    });
    expect(opened).toEqual(["/workspace/src"]);
  });

  it("is plain text, not a button, when the caller offers nowhere to open", async () => {
    // The panel is also rendered alone (acceptance pages, tests); a button that does nothing is
    // worse than a label.
    await mountPanel();
    expect(container!.querySelector('[data-testid="terminal-cwd"]')!.tagName).toBe("SPAN");
  });
});

describe("restart a terminal (PRD 08 §5.2)", () => {
  const restartButton = (id: string) =>
    container!.querySelector<HTMLButtonElement>(`[data-testid="terminal-tab-restart-${id}"]`);

  it("opens a new pty and keeps the tab where it was", async () => {
    const { openShell } = await mountPanel();
    expect(openShell).toHaveBeenCalledTimes(1);
    const labelBefore = container!.querySelector('[data-testid="terminal-tab-shell-1"]')?.textContent;

    await act(async () => {
      restartButton("shell-1")!.click();
    });
    // A second `openShell` is the restart: the effect re-ran on the bumped generation. Wait for the
    // call rather than for a duration, then give any *third* call a chance to appear so the
    // assertion below still fails if the pane restarts twice.
    expect(await waitFor(() => openShell.mock.calls.length >= 2)).toBe(true);
    await waitFor(() => openShell.mock.calls.length > 2, 300);
    expect(openShell).toHaveBeenCalledTimes(2);
    // The same tab is still there, with its name and position — a restart is a new process,
    // not a new tab.
    expect(container!.querySelector('[data-testid="terminal-tab-shell-1"]')?.textContent).toBe(labelBefore);
    expect(container!.querySelector('[data-testid="terminal-tab-shell-2"]')).toBeNull();
  });

  it("restarts only the tab whose button was pressed", async () => {
    const { openShell } = await mountPanel();
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('[data-testid="terminal-new-shell"]')!.click();
    });
    expect(await waitFor(() => openShell.mock.calls.length >= 2)).toBe(true);
    expect(await waitFor(() => tab("shell-2") !== null)).toBe(true);

    await act(async () => {
      restartButton("shell-2")!.click();
    });
    expect(await waitFor(() => openShell.mock.calls.length >= 3)).toBe(true);
    await waitFor(() => openShell.mock.calls.length > 3, 300);
    // One more open, not two: pressing shell-2's restart must not restart shell-1 as well.
    expect(openShell).toHaveBeenCalledTimes(3);
  });

  it("keeps the tab's name when it had been renamed", async () => {
    const { openShell } = await mountPanel();
    act(() => {
      container!
        .querySelector('[data-testid="terminal-tab-shell-1"]')!
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    type("build");
    press("Enter");
    expect(container!.querySelector('[data-testid="terminal-tab-shell-1"]')?.textContent).toBe("build");

    await act(async () => {
      restartButton("shell-1")!.click();
    });
    await waitFor(() => openShell.mock.calls.length >= 2);
    await waitFor(() => container!.querySelector('[data-testid="terminal-tab-shell-1"]')?.textContent === "build", 500);
    expect(container!.querySelector('[data-testid="terminal-tab-shell-1"]')?.textContent).toBe("build");
  });
});

describe("a command finishing (PRD 08 §8)", () => {
  it("tells the caller when a command's output goes quiet, so the Explorer can be relisted", async () => {
    const { session, emit } = controllableSession();
    const onCommandFinished = vi.fn();
    await mountPanel(undefined, () => session, undefined, onCommandFinished);

    await act(async () => {
      emit("src/App.tsx\nsrc/main.ts\n");
    });
    expect(onCommandFinished).not.toHaveBeenCalled();

    // The quiet period is real time here: the watcher lives inside the pty reader loop, so the
    // only honest way to observe it is to wait past its threshold.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
    });
    expect(onCommandFinished).toHaveBeenCalledTimes(1);
  });

  it("does not relist for the echo of typing at the prompt", async () => {
    const { session, emit } = controllableSession();
    const onCommandFinished = vi.fn();
    await mountPanel(undefined, () => session, undefined, onCommandFinished);

    for (const key of ["l", "s", "\r"]) {
      await act(async () => {
        emit(key);
      });
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
    });
    expect(onCommandFinished).not.toHaveBeenCalled();
  });

  it("does not fire after the pane unmounts", async () => {
    // A pending quiet timer must not reconcile on behalf of a shell that is gone.
    const { session, emit } = controllableSession();
    const onCommandFinished = vi.fn();
    await mountPanel(undefined, () => session, undefined, onCommandFinished);

    await act(async () => {
      emit("a whole command's output\n");
    });
    act(() => root?.unmount());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
    });
    expect(onCommandFinished).not.toHaveBeenCalled();
  });
});

describe("inserting paths at the prompt (PRD 08 §8)", () => {
  it("writes the text to the pty rather than pasting into the widget", async () => {
    const { session, written } = controllableSession();
    const { update } = await mountPanel(undefined, () => session);

    await update({ text: "'/workspace/my file.ts'\n", token: 1 });
    // The shell echoes what it receives, so the line the user sees and the line the shell holds
    // cannot disagree — and the user can still edit it before pressing Enter.
    expect(written).toContain("'/workspace/my file.ts'\n");
  });

  it("inserts nothing until a request arrives", async () => {
    const { session, written } = controllableSession();
    await mountPanel(undefined, () => session);
    expect(written.filter((entry) => entry.includes("workspace"))).toHaveLength(0);
  });

  it("inserts again when the same text is requested with a new token", async () => {
    // Without the token the prop would be unchanged and the effect would not re-run, so a second
    // "insert this file" would silently do nothing.
    const { session, written } = controllableSession();
    const { update } = await mountPanel(undefined, () => session);

    await update({ text: "src/App.tsx\n", token: 1 });
    await update({ text: "src/App.tsx\n", token: 2 });
    expect(written.filter((entry) => entry === "src/App.tsx\n")).toHaveLength(2);
  });

  it("ignores a re-render that repeats the same token", async () => {
    const { session, written } = controllableSession();
    const { update } = await mountPanel(undefined, () => session);

    await update({ text: "src/App.tsx\n", token: 7 });
    await update({ text: "src/App.tsx\n", token: 7 });
    expect(written.filter((entry) => entry === "src/App.tsx\n")).toHaveLength(1);
  });
});
