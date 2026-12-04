/**
 * The four build states, and the two ways they must not lie.
 *
 * `src/ui/build-state.ts` is the only place a build result becomes something a pane can show,
 * so the properties worth asserting are negative ones: an install after a success is not a
 * success, a failure cannot be folded into an `ok`, and an empty history is `none` rather than
 * either verdict.
 */

import { describe, expect, it } from "vitest";

import type { BuildResult } from "../src/build/manager";
import {
  boundBuildDetail,
  BUILD_DETAIL_LIMIT,
  applyBuildProgress,
  buildStatusFromHistory,
  describeBuildProgress,
  initialBuild,
  summarizeBuildFailure,
} from "../src/ui/build-state";

function buildResult(overrides: Partial<BuildResult> = {}): BuildResult {
  return {
    id: "build-1",
    ok: true,
    command: "npm run build",
    commandSource: "scripts.build",
    reason: "package.json has a build script.",
    outputDir: "dist",
    outputSource: "vite-config",
    entryPoint: "dist/index.html",
    entryBytes: 1024,
    failure: null,
    log: null,
    startedAt: 0,
    finishedAt: 1000,
    durationMs: 1000,
    ...overrides,
  };
}

describe("initialBuild", () => {
  it("starts as `none` — not as a success and not as a failure", () => {
    expect(initialBuild()).toEqual({ kind: "none" });
  });

  it("says nothing at all before the first build", () => {
    // "No build has run yet." was removed on request: the strip's own hammer says what it would
    // do, and the line is not rendered when the answer is empty.
    expect(describeBuildProgress(initialBuild())).toBe("");
  });
});

describe("applyBuildProgress", () => {
  it("reports installing and building as running, with the stage named", () => {
    expect(applyBuildProgress(initialBuild(), { kind: "installing" })).toEqual({
      kind: "running",
      stage: "installing",
    });
    expect(applyBuildProgress(initialBuild(), { kind: "building" })).toEqual({
      kind: "running",
      stage: "building",
    });
  });

  it("carries the moment the run started, so elapsed time has a real origin", () => {
    expect(applyBuildProgress(initialBuild(), { kind: "installing", startedAt: 1_000 })).toEqual({
      kind: "running",
      stage: "installing",
      startedAt: 1_000,
    });
  });

  it("keeps the newest guest line as the detail, and drops lines while nothing runs", () => {
    const running = applyBuildProgress(initialBuild(), { kind: "installing" });
    const first = applyBuildProgress(running, { kind: "output", text: "Resolving dependencies\n" });
    const second = applyBuildProgress(first, { kind: "output", text: "added 42 packages\n" });

    expect(first).toMatchObject({ kind: "running", detail: "Resolving dependencies" });
    expect(second).toMatchObject({ kind: "running", detail: "added 42 packages" });

    // A late chunk after the verdict cannot reopen a finished run as a progress view.
    const ok = applyBuildProgress(second, { kind: "built", id: "build-1", durationMs: 10 });
    expect(applyBuildProgress(ok, { kind: "output", text: "tail\n" })).toEqual(ok);
    const failed = applyBuildProgress(second, { kind: "failed", summary: "EAI_AGAIN" });
    expect(applyBuildProgress(failed, { kind: "output", text: "tail\n" })).toEqual(failed);
  });

  it("invents no detail from a chunk that carries no line", () => {
    const running = applyBuildProgress(initialBuild(), { kind: "installing" });
    // A bare newline is not evidence of progress, and neither is pure escape output.
    expect(applyBuildProgress(running, { kind: "output", text: "\n" })).toEqual(running);
    expect(applyBuildProgress(running, { kind: "output", text: "\u001b[2K\u001b[1G" })).toEqual(running);
  });

  it("clears the previous attempt's command when a new stage starts", () => {
    const installing = applyBuildProgress(initialBuild(), { kind: "installing" });
    const withCommand = applyBuildProgress(installing, {
      kind: "attempt",
      attempt: { command: "bun install", timeoutMs: 600_000, startedAt: 5 },
    });
    const detail = applyBuildProgress(withCommand, { kind: "output", text: "added 42 packages\n" });

    // A line from the install is not evidence about the build.
    expect(applyBuildProgress(detail, { kind: "building", startedAt: 6 })).toEqual({
      kind: "running",
      stage: "building",
      startedAt: 6,
    });
  });

  it("does not attach an attempt to a status that is not running", () => {
    const ok = applyBuildProgress(initialBuild(), { kind: "built", id: "build-1", durationMs: 1 });
    expect(
      applyBuildProgress(ok, {
        kind: "attempt",
        attempt: { command: "bun install", timeoutMs: 600_000, startedAt: 5 },
      }),
    ).toEqual(ok);
  });

  it("carries the build id and duration from a real success", () => {
    expect(applyBuildProgress(initialBuild(), { kind: "built", id: "build-mf3k2-1", durationMs: 4200 })).toEqual({
      kind: "ok",
      id: "build-mf3k2-1",
      durationMs: 4200,
    });
  });

  it("turns a success into a running rebuild rather than keeping the green", () => {
    const ok = applyBuildProgress(initialBuild(), { kind: "built", id: "build-1", durationMs: 10 });
    expect(applyBuildProgress(ok, { kind: "installing" }).kind).toBe("running");
  });

  it("never turns output into a verdict, however success-shaped the line looks", () => {
    // A build tool that prints "Successfully compiled" is still running or about to exit non-zero;
    // only a `built` event carrying a real result's id can make the status `ok`.
    const running = applyBuildProgress(initialBuild(), { kind: "building" });
    const afterSuccessLine = applyBuildProgress(running, {
      kind: "output",
      text: "✓ built in 1.2s — build succeeded, exit 0, done\n",
    });
    expect(afterSuccessLine.kind).toBe("running");
    expect(afterSuccessLine).toMatchObject({ stage: "building" });
    expect(
      applyBuildProgress(running, { kind: "output", text: "npm ERR! success is not enough\n" }).kind,
    ).toBe("running");
  });

  it("cannot promote a failure without a new `built` event", () => {
    const failed = applyBuildProgress(initialBuild(), { kind: "failed", summary: "TS2307" });
    expect(failed).toEqual({ kind: "failed", summary: "TS2307" });
    expect(applyBuildProgress(failed, { kind: "building" }).kind).toBe("running");
  });

  it("forgets the build on reset", () => {
    const ok = applyBuildProgress(initialBuild(), { kind: "built", id: "build-1", durationMs: 10 });
    expect(applyBuildProgress(ok, { kind: "reset" })).toEqual({ kind: "none" });
  });
});

describe("buildStatusFromHistory", () => {
  it("is `none` when nothing has been attempted", () => {
    expect(buildStatusFromHistory([])).toEqual({ kind: "none" });
  });

  it("takes the newest attempt, so a failed rebuild after a success is a failure", () => {
    const ok = buildResult({ id: "build-1", ok: true });
    const failed = buildResult({
      id: "build-2",
      ok: false,
      failure: { kind: "compile", summary: "The build failed.", detail: "TS2307: cannot find module", hint: "Fix the import." },
    });
    expect(buildStatusFromHistory([ok])).toEqual({ kind: "ok", id: "build-1", durationMs: 1000 });
    expect(buildStatusFromHistory([ok, failed])).toEqual({ kind: "failed", summary: "TS2307: cannot find module" });
  });

  it("takes a successful rebuild after a failure as the current verdict", () => {
    const failed = buildResult({ id: "build-1", ok: false, failure: { kind: "compile", summary: "s", detail: "d", hint: "h" } });
    expect(buildStatusFromHistory([failed, buildResult({ id: "build-2", ok: true })]).kind).toBe("ok");
  });
});

describe("summarizeBuildFailure", () => {
  it("is empty for a success, so it cannot be rendered as an error", () => {
    expect(summarizeBuildFailure(buildResult())).toBe("");
  });

  it("prefers the guest's detail and falls back to the failure kind", () => {
    expect(
      summarizeBuildFailure(
        buildResult({ ok: false, failure: { kind: "compile", summary: "s", detail: "TS2307", hint: "h" } }),
      ),
    ).toBe("TS2307");
    expect(
      summarizeBuildFailure(
        buildResult({ ok: false, failure: { kind: "compile", summary: "s", detail: "  ", hint: "h" } }),
      ),
    ).toBe("compile");
  });

  it("says a failure has no recorded reason instead of inventing one", () => {
    expect(summarizeBuildFailure(buildResult({ ok: false, failure: null }))).toBe(
      "the build failed without a recorded reason",
    );
  });
});

describe("describeBuildProgress", () => {
  it("names the stage while it runs", () => {
    expect(describeBuildProgress({ kind: "running", stage: "installing" })).toBe(
      "Installing dependencies in the guest…",
    );
    expect(describeBuildProgress({ kind: "running", stage: "building" })).toBe(
      "Building the site in the guest…",
    );
  });

  it("includes the guest's newest line only when there is one", () => {
    expect(
      describeBuildProgress({ kind: "running", stage: "installing", detail: "added 42 packages" }),
    ).toBe("Installing dependencies in the guest… added 42 packages");
    // Absent and empty both leave the stage sentence alone: nothing is invented to fill the gap.
    expect(describeBuildProgress({ kind: "running", stage: "installing", detail: "" })).toBe(
      "Installing dependencies in the guest…",
    );
  });

  it("can leave the detail out, so a toast is not re-raised once per output line", () => {
    expect(
      describeBuildProgress(
        { kind: "running", stage: "building", detail: "vite v5 building" },
        { includeDetail: false },
      ),
    ).toBe("Building the site in the guest…");
  });

  it("names the build and its duration on success, and the reason on failure", () => {
    expect(describeBuildProgress({ kind: "ok", id: "build-1", durationMs: 4200 })).toBe(
      "Build build-1 succeeded in 4.2 s.",
    );
    expect(describeBuildProgress({ kind: "ok", id: "build-1", durationMs: null })).toBe(
      "Build build-1 succeeded.",
    );
    expect(describeBuildProgress({ kind: "failed", summary: "TS2307" })).toBe(
      "The build failed: TS2307",
    );
  });
});

describe("boundBuildDetail", () => {
  it("keeps the last non-empty line of a chunk, trimmed", () => {
    expect(boundBuildDetail("a\n  b  \n\n")).toBe("b");
  });

  it("takes the last line across carriage returns, which is what a progress bar writes", () => {
    expect(boundBuildDetail("10%\r50%\r100% done\n")).toBe("100% done");
  });

  it("strips colour, so the pane shows the words rather than the escape codes", () => {
    expect(boundBuildDetail("\u001b[32madded 42 packages\u001b[0m\n")).toBe("added 42 packages");
  });

  it("caps the length and marks the cut, instead of silently shortening the line", () => {
    const long = "x".repeat(BUILD_DETAIL_LIMIT * 2);
    const bounded = boundBuildDetail(long);
    expect(bounded).toHaveLength(BUILD_DETAIL_LIMIT);
    expect(bounded?.endsWith("…")).toBe(true);
  });

  it("is null for output with no line in it, because that is not progress", () => {
    expect(boundBuildDetail("")).toBeNull();
    expect(boundBuildDetail("   \n\t\n")).toBeNull();
  });
});
