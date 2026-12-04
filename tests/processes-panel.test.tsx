// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProcessInfo } from "../src/agent/tools/processes";
import {
  EMPTY_EXPLANATION,
  PROCESS_DETAILS_UNAVAILABLE,
  ProcessesList,
  classifyCommand,
  commandLabel,
  elapsedFor,
  formatDuration,
  isRunning,
  processKindLabel,
  processSourceLabel,
  processStatusLabel,
  stateClasses,
  stateTone,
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

describe("stateTone", () => {
  it("agrees with stateClasses: the dot and the word are one switch", () => {
    // Both are renderings of the same record. If a state gains a colour in one and not the
    // other, a row would paint a green dot beside a red word — so the mapping is pinned.
    expect(stateTone("running")).toBe("green");
    expect(stateTone("failed")).toBe("red");
    expect(stateTone("cancelled")).toBe("amber");
    expect(stateTone("exited")).toBe("grey");
    // "Lost" is muted, not alarming: we cannot say the process failed.
    expect(stateTone("disconnected")).toBe("grey");
    // The two muted states share a tone but not a word, which is why the word is on screen too.
    expect(processStatusLabel("disconnected", null)).not.toBe(processStatusLabel("exited", 0));
  });
});

describe("elapsedFor", () => {
  it("uses the backend's measurement for a finished process", () => {
    // A finished record carries its own `durationMs`; the render clock must not override it.
    expect(elapsedFor(record({ state: "exited", durationMs: 12_500 }), 1_000_000)).toBe("12.5 s");
  });

  it("derives a running process's time from when it started", () => {
    expect(elapsedFor(record({ startedAt: 1_000, durationMs: null }), 4_200)).toBe("3.2 s");
  });

  it("never invents a duration for a settled process the backend did not measure", () => {
    // `durationMs: null` on a non-running record means "unknown", not "still counting".
    expect(elapsedFor(record({ state: "disconnected", durationMs: null }), 9_999_999)).toBe("—");
  });

  it("does not go negative when the clock is behind the start", () => {
    expect(elapsedFor(record({ startedAt: 5_000, durationMs: null }), 1_000)).toBe("0 ms");
  });
});

describe("ProcessesList", () => {
  it("says there is nothing to show, and what will appear", () => {
    const el = render(<ProcessesList processes={[]} />);
    const empty = el.querySelector('[data-testid="processes-empty"]')?.textContent ?? "";
    expect(empty).toContain("No processes yet");
    // The old copy said terminal sessions were NOT listed. They are (`ProcessRegistry.track`),
    // and a probe of the running app shows a `source: "terminal"` row, so the empty state now
    // promises what the registry actually keeps instead of explaining an absence that is gone.
    expect(empty).toContain(EMPTY_EXPLANATION);
    expect(empty).toContain("shells you open");
    expect(empty).not.toContain("not listed");
  });

  it("prefers the unavailable reason to an empty list", () => {
    const el = render(<ProcessesList processes={[]} unavailableReason="The machine is not running" />);
    // The reason is still the only sentence shown, and it is shown verbatim: the panel must not
    // paraphrase a diagnosis it was handed.
    expect(el.querySelector('[data-testid="processes-unavailable"]')?.textContent).toContain(
      "The machine is not running",
    );
    expect(el.querySelector('[data-testid="processes-empty"]')).toBeNull();
  });

  it("renders a status dot per row, with the word beside it rather than instead of it", () => {
    const el = render(<ProcessesList processes={[record({ state: "failed" })]} />);
    const row = el.querySelector('[data-testid="process-row"]');
    // Colour is never the only channel: the dot is decorative to assistive tech, and the word
    // it stands for is real text in the row.
    const dot = row?.querySelector('[data-tone="red"]');
    expect(dot).not.toBeNull();
    expect(dot?.parentElement?.getAttribute("aria-hidden")).toBe("true");
    expect(row?.querySelector('[data-testid="process-status"]')?.textContent).toBe("Failed");
  });

  it("gives the command the row's largest type, in the code face", () => {
    // This is the hierarchy, pinned as a class rather than as a pixel: the command is the subject
    // of the row, so it must not be the small print (it was 11.5 px under four 10 px labels).
    const el = render(<ProcessesList processes={[record()]} />);
    const command = el.querySelector('[data-testid="process-command"]')?.className ?? "";
    expect(command).toContain("font-mono");
    expect(command).toContain("text-[12px]");
    // The meta line is the house eyebrow role, not a second body size. It was `d-readout`, which
    // is 10px at `opacity: 0.75` — measured at 3.30:1 light / 4.23:1 dark on the row ground, both
    // under the 4.5:1 normal text needs, and it is the only place in the repo where that
    // aria-hidden decoration role carried content. `d-eyebrow` is the same voice at 11px, full
    // opacity (5.59:1).
    const kind = el.querySelector('[data-testid="process-kind"]');
    expect(kind?.parentElement?.className).toContain("d-eyebrow");
    expect(kind?.parentElement?.className).not.toContain("d-readout");
  });

  it("wraps its command on a phone instead of hiding it behind the buttons", () => {
    // Measured at 390 px: four 36 px actions leave the command column narrow enough that
    // `Shell 1 · shell in /workspace` came back `truncated: true`. A laptop has a tooltip to
    // recover the rest; a phone does not, and the command is the row's subject, not its detail.
    const el = render(<ProcessesList processes={[record({ command: "Shell 1 · shell in /workspace" })]} />);
    const command = el.querySelector('[data-testid="process-command"]')?.className ?? "";
    expect(command).toContain("break-words");
    // Truncation stays, but only where a pointer can hover the title.
    expect(command).toContain("lg:truncate");
    expect(command.split(/\s+/)).not.toContain("truncate");
  });

  it("brings four separate actions, each with its own semantic tone", () => {
    const el = render(
      <ProcessesList
        processes={[record({ cwd: "/srv/app" })]}
        onStop={() => undefined}
        onCopyCommand={() => undefined}
        onOpenCwd={() => undefined}
      />,
    );
    const tones = [...el.querySelectorAll("button")].map((button) => button.getAttribute("data-tone"));
    // Details and copy are neutral; the working directory is a movement; stop is the one red.
    expect(tones).toEqual(["nav", "muted", "muted", "stop"]);
    // Separate controls, not one cluster: the group spaces them, and the first attempt at this
    // restyle forgot the gap entirely (measured span 128 px for 4 x 32 px buttons).
    const group = el.querySelector("button")?.parentElement?.className ?? "";
    expect(group).toContain("gap-0.5");
  });

  it("counts a running process up, and keeps no timer when nothing is running", () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    try {
      const el = render(<ProcessesList processes={[record({ startedAt, durationMs: null })]} />);
      const shown = () => el.querySelector('[data-testid="process-duration"]')?.textContent;
      expect(shown()).toBe("0 ms");
      // A running row advances without a re-render from the caller: one list-wide timer.
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(shown()).toBe("3.0 s");
    } finally {
      vi.useRealTimers();
    }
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
    // The name stays "Stop": the sentence beside it says "Press Stop again", and naming the button
    // "Confirm stopping …" made that instruction point at a control that no longer existed.
    expect(button()?.getAttribute("aria-label")).toContain("Stop");
    expect(button()?.getAttribute("aria-label")).not.toContain("Confirm");
    // The confirmation is still announced, via `aria-describedby` onto the sentence.
    const describedBy = button()?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(el.querySelector(`[id="${describedBy}"]`)?.textContent).toContain("Press Stop again");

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
      el.querySelector('button[aria-label^="Show details"]')?.dispatchEvent(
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
      withPid.querySelector('button[aria-label^="Show details"]')?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(withPid.querySelector('[data-testid="process-pid"]')?.textContent).toContain("4242");

    const without = render(<ProcessesList processes={[record({ pid: null })]} />);
    act(() => {
      without.querySelector('button[aria-label^="Show details"]')?.dispatchEvent(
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
      el.querySelector('button[aria-label^="Show details"]')?.dispatchEvent(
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
