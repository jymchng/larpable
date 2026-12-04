// @vitest-environment jsdom
/**
 * The panel's appearance defects, pinned as guards.
 *
 * Each one is here because a review found it and a measurement confirmed it — and because every
 * single one of them is the kind of thing that silently comes back: a class that loses to a later
 * class in `twMerge`, an indicator hue standing in for a text hue, a decorative role carrying
 * content. A guard is only worth having if breaking the behaviour fails it, so every test below was
 * checked by reverting the fix and watching it go red (see `docs/evidence/prd08-processes-panel.md`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProcessInfo } from "../src/agent/tools/processes";
import { ProcessesList, stateClasses, stateTone } from "../src/ui/processes-panel";

const TSX = readFileSync(join(import.meta.dirname, "../src/ui/processes-panel.tsx"), "utf8");

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

function render(node: Parameters<typeof createRoot>[0] extends never ? never : React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(node));
  return host;
}

function record(overrides: Partial<ProcessInfo> = {}): ProcessInfo {
  return {
    id: "p1",
    command: "bun run dev",
    cwd: "/workspace",
    source: "agent",
    state: "running",
    startedAt: Date.now(),
    exitCode: null,
    ...overrides,
  } as ProcessInfo;
}

describe("the armed Stop button", () => {
  it("keeps a legible icon on hover", () => {
    // The defect: `IconButton`'s `stop` tone carries `hover:text-destructive`, and `twMerge` does
    // not treat that as conflicting with `text-destructive-foreground` (different variant groups),
    // so the armed button hovered to the destructive hue on a 90% destructive fill — 1.19:1 dark,
    // 1.11:1 light. Measured with the repo's own `tailwind-merge`, not guessed.
    const host = render(<ProcessesList processes={[record()]} onStop={() => Promise.resolve()} />);
    const stop = () => host.querySelector('[data-testid="process-stop"]');
    act(() => {
      stop()?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const className = stop()?.className ?? "";
    expect(className).toContain("bg-destructive");
    // The fix must survive whatever `cn`/`twMerge` does to the list: the winning hover text class
    // has to be the foreground one, so the string must name it *after* nothing can override it.
    expect(className).toContain("hover:text-destructive-foreground");
  });
});

describe("state colours", () => {
  it("uses the text-grade twins, never the indicator hues, for words", () => {
    // Indicator hues are for dots and rules. As 11px text on the light row ground they measure
    // 3.75:1 (success) and 3.16:1 (warning) — under 4.5:1. `--success-text` is 5.98, `--warning-
    // text` 5.86. `scripts/probe-process-contrast.mjs` prints the measurements.
    for (const state of ["running", "cancelled", "failed", "exited", "disconnected"] as const) {
      const classes = stateClasses(state);
      expect(classes).not.toMatch(/text-(success|warning|destructive)(?!-text)\b/);
    }
    expect(stateClasses("running")).toBe("text-success-text");
    expect(stateClasses("cancelled")).toBe("text-warning-text");
    expect(stateClasses("failed")).toBe("text-destructive-text");
  });

  it("derives the dot and the word from one table, so they cannot disagree", () => {
    // There used to be two independent `switch` statements and a comment claiming they were "two
    // renderings of one switch". They were two switches; `tsconfig.json` has no
    // `noImplicitReturns`, so a new state would have compiled and returned `undefined` at runtime.
    for (const state of ["running", "exited", "cancelled", "failed", "disconnected"] as const) {
      expect(stateTone(state)).toBeTruthy();
      expect(stateClasses(state)).toBeTruthy();
    }
    // The values, not the source text: a guard that only greps for `STATE_LOOK[state].tone`
    // passes even when a line above it overrides the answer for one state (that mutation survived
    // the first version of this test, which is why it asserts outcomes now).
    expect(stateTone("running")).toBe("green");
    expect(stateTone("exited")).toBe("grey");
    expect(stateTone("cancelled")).toBe("amber");
    expect(stateTone("failed")).toBe("red");
    expect(stateTone("disconnected")).toBe("grey");
    // One table, both readers projected out of it: exactly one `switch` on state may remain, and
    // it must not be either of these two functions.
    expect(TSX.match(/const STATE_LOOK: Record<ProcessState,/g)?.length).toBe(1);
    expect(TSX).not.toMatch(/function stateClasses\([^)]*\)[^{]*\{[^}]*switch/);
    expect(TSX).not.toMatch(/function stateTone\([^)]*\)[^{]*\{[^}]*switch/);
  });
});

describe("the accessible names", () => {
  it("differ between two commands that share a long prefix", () => {
    // `subject` used to be truncated to 40 chars, so two processes with a shared 39-char prefix
    // produced byte-identical `aria-label`s on three buttons each — indistinguishable by ear.
    const prefix = "bun --filter @workspace/very-long-package-name run something-";
    const host = render(
      <ProcessesList
        processes={[record({ id: "a", command: `${prefix}alpha` }), record({ id: "b", command: `${prefix}beta` })]}
        onStop={() => Promise.resolve()}
        onCopyCommand={() => undefined}
        onOpenCwd={() => undefined}
      />,
    );
    const labels = [...host.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? "");
    // Four buttons per row, and every name embeds the command, so no label may appear twice.
    expect(labels.length).toBe(8);
    expect(new Set(labels).size).toBe(labels.length);
    // And each row's own names are distinct from the other row's.
    const alpha = labels.filter((l) => l.endsWith("alpha"));
    const beta = labels.filter((l) => l.endsWith("beta"));
    expect(alpha.length).toBe(4);
    expect(beta.length).toBe(4);
  });
});

describe("the confirming row", () => {
  it("does not tint the card with a destructive wash", () => {
    // House rule: status hues are states, never a card tint. It also bought no signal — the 5% fill
    // composited to ~1.05:1 and the 50% border to ~2.2:1, under the 3:1 a state boundary needs.
    const host = render(<ProcessesList processes={[record()]} onStop={() => Promise.resolve()} />);
    const row = () => host.querySelector('[data-testid="process-row"]');
    act(() => {
      host.querySelector('[data-testid="process-stop"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(row()?.className).toContain("border-destructive");
    expect(row()?.className).not.toContain("bg-destructive/5");
  });

  it("keeps `aria-controls` on the disclosure even while it is closed", () => {
    // Ports does this correctly; the panel dropped the attribute when collapsed, which removed the
    // relationship exactly when it was the only thing telling a screen-reader user the panel exists.
    const host = render(<ProcessesList processes={[record()]} />);
    expect(host.querySelector('[data-testid="process-details-toggle"]')?.getAttribute("aria-controls")).toBeTruthy();
  });
});

describe("the meta line", () => {
  it("wraps instead of letting its items paint over each other", () => {
    // At 390px the meta line holds four shrink-0 items behind a 16px indent. Without `flex-wrap`
    // `MetaLine` shrank (no `shrink-0`) while its own children kept theirs, so "Terminal"
    // overflowed its box and painted over "Running" — measured as a 45x16px intersection by
    // `scripts/probe-row-overlap.mjs`. The wrap moves the overflow to a second line.
    const host = render(<ProcessesList processes={[record()]} />);
    const status = host.querySelector('[data-testid="process-status"]');
    const line = status?.parentElement;
    expect(line?.className).toContain("flex-wrap");
    // And the clock stops being pushed to the right edge once it has wrapped.
    const duration = host.querySelector('[data-testid="process-duration"]');
    expect(duration?.className).toContain("max-lg:ml-0");
  });
});

describe("the row's type hierarchy", () => {
  it("makes the command the largest text in the row, measured against its siblings", () => {
    // The earlier guard only asserted the command *contains* `text-[12px]`, which stays true when a
    // sibling grows past it: setting the status to `text-[14px]` left all 33 tests green. This
    // compares the parsed sizes, so "largest" means largest.
    const host = render(<ProcessesList processes={[record()]} onStop={() => Promise.resolve()} />);
    const size = (testId: string) => {
      const className = host.querySelector(`[data-testid="${testId}"]`)?.className ?? "";
      const m = /text-\[(\d+(?:\.\d+)?)px\]/.exec(className);
      expect(m, `${testId} has no explicit px size`).not.toBeNull();
      return Number(m?.[1]);
    };
    const command = size("process-command");
    expect(command).toBe(12);
    for (const smaller of ["process-status", "process-duration"]) {
      expect(size(smaller), `${smaller} must not outshout the command`).toBeLessThan(command);
    }
  });
});

describe("the file itself", () => {
  it("carries no unused imports and no dead group utility", () => {
    // Nothing in this repo catches either: `tsconfig.json` has `strict` but no `noUnusedLocals`,
    // and there is no ESLint config.
    expect(TSX).not.toMatch(/import \{[^}]*\buseCallback\b/);
    expect(TSX).not.toContain("group/row");
  });

  it("names no colour pair the contrast evidence script cannot see", () => {
    // The point of the measurement script: every foreground the panel paints must be one it can
    // resolve. The indicator hues as text are the pair it caught.
    expect(TSX).not.toMatch(/text-(success|warning)(?!-text)\b/);
  });
});
