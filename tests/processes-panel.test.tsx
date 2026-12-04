// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProcessInfo } from "../src/agent/tools/processes";
import {
  PROCESS_DETAILS_UNAVAILABLE,
  ProcessesList,
  classifyCommand,
  commandLabel,
  formatDuration,
  isRunning,
  processKindLabel,
  processSourceLabel,
  processStatusLabel,
  stateClasses,
} from "../src/ui/processes-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function record(extra: Partial<ProcessInfo> = {}): ProcessInfo {
  return {
    id: "p1",
    command: "bun run dev",
    state: "running",
    exitCode: null,
    stdout: "",
    stderr: "",
    cwd: "/home/user/project",
    source: "agent",
    pid: null,
    startedAt: 0,
    durationMs: 1200,
    truncated: false,
    error: null,
    ...extra,
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(element: React.ReactNode): HTMLDivElement {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root?.render(element);
  });
  return container;
}

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  container?.remove();
  container = null;
});

describe("classifyCommand", () => {
  it("names what a command is", () => {
    expect(classifyCommand("bun install")).toBe("install");
    expect(classifyCommand("npm ci")).toBe("install");
    expect(classifyCommand("bun run build")).toBe("build");
    expect(classifyCommand("vitest run")).toBe("test");
    expect(classifyCommand("bun run dev --port 3000")).toBe("server");
    expect(classifyCommand("ls -la")).toBe("command");
  });

  it("puts the specific pattern first when a command is two things", () => {
    // "bun run build" contains no server word, but a build that also says --port is still a build:
    // the build check precedes the server check so the more specific intent wins.
    expect(classifyCommand("bun run build --port 3000")).toBe("build");
    // And an install that mentions a dev build is an install.
    expect(classifyCommand("bun install && bun run dev")).toBe("install");
  });

  it("ignores case", () => {
    expect(classifyCommand("BUN RUN BUILD")).toBe("build");
  });

  it("has a word for every kind", () => {
    for (const kind of ["server", "build", "install", "test", "command"] as const) {
      expect(processKindLabel(kind)).not.toBe("");
    }
  });
});

describe("processStatusLabel", () => {
  it("reports the exit code the record has, not the one a caller hoped for", () => {
    expect(processStatusLabel("running", null)).toBe("Running");
    expect(processStatusLabel("exited", 0)).toBe("Exited 0");
    expect(processStatusLabel("exited", 2)).toBe("Exited 2");
    expect(processStatusLabel("exited", null)).toBe("Exited");
    expect(processStatusLabel("cancelled", null)).toBe("Stopped");
    expect(processStatusLabel("failed", null)).toBe("Failed");
  });

  it("does not call a disconnected process running, stopped or exited", () => {
    // §10: after the runtime goes away we were never told how it ended, so every one of those
    // words would be a claim nobody can support.
    const label = processStatusLabel("disconnected", null);
    expect(label).toBe("Lost");
    for (const wrong of ["Running", "Stopped", "Failed"]) expect(label).not.toBe(wrong);
    expect(label.startsWith("Exited")).toBe(false);
  });

  it("gives every state a distinct word, so two rows cannot be confused", () => {
    const states = ["running", "exited", "cancelled", "failed", "disconnected"] as const;
    const labels = states.map((state) => processStatusLabel(state, 0));
    expect(new Set(labels).size).toBe(states.length);
  });
});

describe("processSourceLabel", () => {
  it("names who started the command", () => {
    // §6.1: the list must distinguish agent-initiated commands from the rest, so every source
    // has a word and no two share one.
    expect(processSourceLabel("terminal")).toBe("Terminal");
    expect(processSourceLabel("agent")).toBe("Agent");
    expect(processSourceLabel("application")).toBe("Larpable");
  });

  it("is shown on the row", () => {
    const el = render(<ProcessesList processes={[record({ source: "terminal" })]} />);
    expect(el.querySelector('[data-testid="process-source"]')?.textContent).toBe("Terminal");
  });
});

describe("isRunning", () => {
  it("is true only while the record says running", () => {
    expect(isRunning(record({ state: "running" }))).toBe(true);
    for (const state of ["exited", "cancelled", "failed"] as const) {
      expect(isRunning(record({ state }))).toBe(false);
    }
  });
});

describe("formatDuration", () => {
  it("uses a unit it does not have to explain", () => {
    expect(formatDuration(0)).toBe("0 ms");
    expect(formatDuration(420)).toBe("420 ms");
    expect(formatDuration(3200)).toBe("3.2 s");
    expect(formatDuration(64_000)).toBe("1 m 04 s");
    expect(formatDuration(null)).toBe("—");
  });
});

describe("commandLabel", () => {
  it("collapses whitespace and bounds the length", () => {
    expect(commandLabel("  bun   run\n dev ")).toBe("bun run dev");
    const long = "x".repeat(300);
    const label = commandLabel(long);
    expect(label.length).toBeLessThanOrEqual(120);
    expect(label.endsWith("…")).toBe(true);
  });
});

describe("stateClasses", () => {
  it("gives each state its own colour", () => {
    const all = (["running", "exited", "cancelled", "failed"] as const).map(stateClasses);
    expect(new Set(all).size).toBe(4);
  });
});

describe("ProcessesList", () => {
  it("says there is nothing to show, and why terminal sessions are absent", () => {
    const el = render(<ProcessesList processes={[]} />);
    expect(el.querySelector('[data-testid="processes-empty"]')?.textContent).toContain("No processes yet");
    expect(el.querySelector('[data-testid="processes-empty"]')?.textContent).toContain("terminal sessions");
  });

  it("prefers the unavailable reason to an empty list", () => {
    const el = render(<ProcessesList processes={[]} unavailableReason="The machine is not running" />);
    expect(el.querySelector('[data-testid="processes-unavailable"]')?.textContent).toBe(
      "The machine is not running",
    );
  });

  it("renders one row per process, with its kind, state and command", () => {
    const el = render(
      <ProcessesList
        processes={[
          record({ id: "a", command: "bun run build", state: "exited", exitCode: 0 }),
          record({ id: "b", command: "bun run dev --port 3000" }),
        ]}
      />,
    );
    const rows = el.querySelectorAll('[data-testid="process-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute("data-kind")).toBe("build");
    expect(rows[0]?.querySelector('[data-testid="process-status"]')?.textContent).toBe("Exited 0");
    expect(rows[1]?.getAttribute("data-kind")).toBe("server");
    expect(rows[1]?.querySelector('[data-testid="process-status"]')?.textContent).toBe("Running");
    expect(rows[1]?.querySelector('[data-testid="process-command"]')?.textContent).toBe(
      "bun run dev --port 3000",
    );
  });

  it("offers Stop only on a running process, and only when the caller can stop one", () => {
    const running = render(<ProcessesList processes={[record()]} onStop={() => undefined} />);
    expect(running.querySelector('button[aria-label^="Stop"]')).not.toBeNull();

    const noHandler = render(<ProcessesList processes={[record()]} />);
    expect(noHandler.querySelector('button[aria-label^="Stop"]')).toBeNull();

    const finished = render(
      <ProcessesList processes={[record({ state: "exited", exitCode: 0 })]} onStop={() => undefined} />,
    );
    expect(finished.querySelector('button[aria-label^="Stop"]')).toBeNull();
  });

  it("asks before stopping, and stops only on the second press", async () => {
    const onStop = vi.fn(() => Promise.resolve());
    const el = render(<ProcessesList processes={[record()]} onStop={onStop} />);
    const button = () => el.querySelector('button[aria-label*="top"]');

    act(() => {
      button()?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    // First press asks; nothing has been stopped yet.
    expect(onStop).not.toHaveBeenCalled();
    expect(button()?.getAttribute("aria-label")).toContain("Confirm stopping");

    // The stop runs inside a promise chain in the panel (so a rejected backend call cannot
    // escape as an unhandled rejection), so the assertion has to flush a microtask first.
    await act(async () => {
      button()?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onStop).toHaveBeenCalledWith("p1");
  });

  it("copies the command when asked, and only when the caller can", () => {
    const onCopyCommand = vi.fn();
    const el = render(<ProcessesList processes={[record({ command: "bun run build" })]} onCopyCommand={onCopyCommand} />);
    act(() => {
      el.querySelector('button[aria-label^="Copy the command"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    // The whole command, not the abbreviated label the row shows.
    expect(onCopyCommand).toHaveBeenCalledWith("bun run build");

    const without = render(<ProcessesList processes={[record()]} />);
    expect(without.querySelector('button[aria-label^="Copy the command"]')).toBeNull();
  });

  it("opens the working directory only when the backend recorded one", () => {
    const onOpenCwd = vi.fn();
    const known = render(<ProcessesList processes={[record({ cwd: "/srv/app" })]} onOpenCwd={onOpenCwd} />);
    act(() => {
      known.querySelector('button[aria-label^="Open the working directory"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(onOpenCwd).toHaveBeenCalledWith("/srv/app");

    // A record whose cwd is unknown offers no button rather than a button that cannot work.
    const unknown = render(<ProcessesList processes={[record({ cwd: null })]} onOpenCwd={onOpenCwd} />);
    expect(unknown.querySelector('button[aria-label^="Open the working directory"]')).toBeNull();
  });

  it("shows the working directory in the detail when it is known", () => {
    const el = render(<ProcessesList processes={[record({ cwd: "/srv/app" })]} />);
    act(() => {
      el.querySelector('button[aria-label="Show details"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(el.querySelector('[data-testid="process-detail"]')?.textContent).toContain("/srv/app");
  });

  it("shows the pid when the backend reported one, and says nothing when it did not", () => {
    // PRD 08 §6.2: a pid only when the backend can provide one. A terminal session can; an agent
    // command cannot. Printing "PID null" would be worse than printing nothing.
    const withPid = render(<ProcessesList processes={[record({ pid: 4242, source: "terminal" })]} />);
    act(() => {
      withPid.querySelector('button[aria-label="Show details"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(withPid.querySelector('[data-testid="process-pid"]')?.textContent).toContain("4242");

    const without = render(<ProcessesList processes={[record({ pid: null })]} />);
    act(() => {
      without.querySelector('button[aria-label="Show details"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    // The note mentions "PIDs" in the abstract, so the assertion is on the row itself: no pid line.
    expect(without.querySelector('[data-testid="process-pid"]')).toBeNull();
  });

  it("shows the output tail, the truncation warning and the error in the detail", () => {
    const el = render(
      <ProcessesList
        processes={[
          record({ stdout: "hello", stderr: "oops", truncated: true, error: "exit 1" }),
        ]}
      />,
    );
    expect(el.querySelector('[data-testid="process-detail"]')).toBeNull();
    act(() => {
      el.querySelector('button[aria-label="Show details"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    const detail = el.querySelector('[data-testid="process-detail"]');
    expect(detail?.textContent).toContain("hello");
    expect(detail?.textContent).toContain("oops");
    expect(detail?.textContent).toContain("Earlier output was dropped");
    expect(detail?.textContent).toContain("exit 1");
    expect(detail?.textContent).toContain(PROCESS_DETAILS_UNAVAILABLE);
  });
});
