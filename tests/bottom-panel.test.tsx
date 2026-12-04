import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BuildOutputView, BottomPanel, runningElapsedMs } from "../src/ui/bottom-panel";
import { initialBuild, type BuildStatus } from "../src/ui/build-state";
import type { BuildResult } from "../src/build/manager";

function buildResult(overrides: Partial<BuildResult> = {}): BuildResult {
  return {
    id: "build-x-1",
    ok: true,
    command: "npm run build",
    commandSource: "package.json",
    reason: "from package.json",
    outputDir: "dist",
    outputSource: "package.json",
    entryPoint: "/workspace/dist/index.html",
    entryBytes: 512,
    failure: null,
    log: null,
    startedAt: 0,
    finishedAt: 4200,
    durationMs: 4200,
    ...overrides,
  };
}

describe("BottomPanel", () => {
  it("is the build's panel, with no second diagnostics copy in it", () => {
    const html = renderToStaticMarkup(
      <BottomPanel build={<p>build-body</p>} onCollapse={() => undefined} />,
    );
    // One responsibility, one label, no tab strip to choose a duplicate through.
    expect(html).toContain('data-testid="bottom-panel-title"');
    expect(html).toContain("Build output");
    expect(html).toContain("build-body");
    // Diagnostics has one canonical destination (System Status); the bottom panel does not
    // repeat it — which is exactly what the IA remediation deleted.
    expect(html).not.toContain("bottom-tab-diagnostics");
    expect(html).not.toContain("status-facts");
  });

  it("offers the collapse control that Ctrl+J restores", () => {
    const html = renderToStaticMarkup(
      <BottomPanel build={<p>build-body</p>} onCollapse={() => undefined} />,
    );
    expect(html).toContain('data-testid="bottom-panel-collapse"');
    expect(html).toContain("Ctrl+J reopens it");
  });
});

describe("BuildOutputView", () => {
  it("explains itself before any build has run", () => {
    const html = renderToStaticMarkup(<BuildOutputView status={initialBuild()} lastSuccessful={null} />);
    expect(html).toContain("No build yet");
    expect(html).toContain("npm run build");
  });

  it("reports the manager's own record: command, output dir, duration, id", () => {
    const html = renderToStaticMarkup(
      <BuildOutputView status={{ kind: "ok", id: "build-x-1", durationMs: 4200 }} lastSuccessful={buildResult()} packageManager="npm" />,
    );
    expect(html).toContain("npm run build");
    expect(html).toContain("dist");
    expect(html).toContain("4.2 s");
    expect(html).toContain("build-x-1");
    expect(html).toContain("npm");
    expect(html).toMatch(/data-state="ok"/);
  });

  it("shows install and build as the running stage they are", () => {
    const installing: BuildStatus = { kind: "running", stage: "installing" };
    expect(renderToStaticMarkup(<BuildOutputView status={installing} lastSuccessful={null} />)).toContain(
      "installing dependencies",
    );
    const building: BuildStatus = { kind: "running", stage: "building" };
    expect(renderToStaticMarkup(<BuildOutputView status={building} lastSuccessful={null} />)).toContain(
      "building",
    );
  });

  it("carries the failure sentence the manager recorded", () => {    const failed: BuildStatus = { kind: "failed", summary: "TS2307: Cannot find module" };
    const html = renderToStaticMarkup(<BuildOutputView status={failed} lastSuccessful={null} />);
    expect(html).toMatch(/data-state="failed"/);
    expect(html).toContain("TS2307");
  });

  it("lists the session's build history, newest last, from the manager's own records", () => {
    const history = [
      buildResult({ id: "build-x-1", ok: false, failure: { kind: "compile", summary: "the production build failed", detail: "TS2307: Cannot find module", hint: "fix the import" } }),
      buildResult({ id: "build-x-2", ok: true, durationMs: 3800 }),
    ];
    const html = renderToStaticMarkup(
      <BuildOutputView status={{ kind: "ok", id: "build-x-2", durationMs: 3800 }} lastSuccessful={history[1]!} history={history} />,
    );
    expect(html).toContain('data-testid="build-history"');
    const rows = html.match(/data-testid="build-history-row"/g) ?? [];
    expect(rows).toHaveLength(2);
    // Order is judged inside the history section alone: the live status rows above it
    // already name the successful build's id.
    const historyHtml = html.slice(html.indexOf('data-testid="build-history"'));
    expect(historyHtml.indexOf("build-x-1")).toBeLessThan(historyHtml.indexOf("build-x-2"));
    // A failure keeps its reason; a success keeps its duration. Nothing is inferred.
    expect(html).toContain("TS2307");
    expect(html).toContain("3.8 s");
  });

  it("renders no history section when the manager has no records", () => {
    const html = renderToStaticMarkup(
      <BuildOutputView status={initialBuild()} lastSuccessful={null} history={[]} />,
    );
    expect(html).not.toContain('data-testid="build-history"');
  });

  it("shows the guest's newest line, the command and the elapsed/budget while running", () => {
    const running: BuildStatus = {
      kind: "running",
      stage: "installing",
      startedAt: 1_000,
      attempt: { command: "bun install", timeoutMs: 600_000, startedAt: 5_000 },
      detail: "Resolving dependencies",
    };
    // 245 s after the command started: "245 s of 10.0 min" is the sentence the defect was about.
    const html = renderToStaticMarkup(
      <BuildOutputView status={running} lastSuccessful={null} now={() => 250_000} />,
    );

    expect(html).toContain('data-testid="build-output-detail"');
    expect(html).toContain("Resolving dependencies");
    expect(html).toContain("bun install");
    // 245 s elapsed against the 600 s install budget, in the repo's own duration wording.
    expect(html).toContain('data-elapsed-ms="245000"');
    expect(html).toContain("4.1 min");
    expect(html).toContain("10.0 min");
    // The detail reaches the aria-live sentence too: that is what a screen-reader user has.
    expect(html).toContain('data-testid="build-output-announcer"');
    expect(html).toContain("Installing dependencies in the guest… Resolving dependencies");
  });

  it("says the guest has printed nothing when there is no detail, instead of inventing one", () => {
    const running: BuildStatus = { kind: "running", stage: "building", startedAt: 0 };
    const html = renderToStaticMarkup(
      <BuildOutputView status={running} lastSuccessful={null} now={() => 3_000} />,
    );

    const detail = /data-testid="build-output-detail"[^>]*>([^<]*)</.exec(html);
    expect(detail?.[1]).toBe("the guest has printed nothing yet");
    expect(html).toContain('data-empty="true"');
    // Nothing plausible-but-fake in the detail itself: no ellipsis standing in for a line, no
    // percentage, and no command the manager never named.
    expect(detail?.[1]).not.toContain("…");
    expect(detail?.[1]).not.toContain("%");
    expect(html).not.toContain('data-testid="build-output-command"');
  });

  it("renders none of the live rows once the run is over", () => {
    const html = renderToStaticMarkup(
      <BuildOutputView
        status={{ kind: "ok", id: "build-x-1", durationMs: 4200 }}
        lastSuccessful={buildResult()}
      />,
    );
    expect(html).not.toContain('data-testid="build-output-detail"');
    expect(html).not.toContain('data-testid="build-output-elapsed"');
    expect(html).not.toContain('data-testid="build-output-announcer"');
  });
});

describe("runningElapsedMs", () => {
  it("measures from the command's start when the manager named one, and from the run otherwise", () => {
    expect(
      runningElapsedMs(
        {
          kind: "running",
          stage: "installing",
          startedAt: 1_000,
          attempt: { command: "bun install", timeoutMs: 600_000, startedAt: 4_000 },
        },
        9_000,
      ),
    ).toBe(5_000);
    expect(runningElapsedMs({ kind: "running", stage: "installing", startedAt: 1_000 }, 9_000)).toBe(
      8_000,
    );
  });

  it("is null when nothing is running, and never negative", () => {
    expect(runningElapsedMs(initialBuild(), 5_000)).toBeNull();
    expect(runningElapsedMs({ kind: "running", stage: "installing" }, 5_000)).toBeNull();
    expect(runningElapsedMs({ kind: "running", stage: "installing", startedAt: 9_000 }, 5_000)).toBe(0);
  });

  it("grows with the clock, which is the whole point of showing it", () => {
    // The same status, read at two moments: the defect this fixes was a pane that showed one
    // unchanging sentence for the entire warm-up window.
    const status: BuildStatus = { kind: "running", stage: "installing", startedAt: 0 };
    expect(runningElapsedMs(status, 240_000)).toBe(240_000);
    expect(runningElapsedMs(status, 300_000)).toBe(300_000);
    expect(runningElapsedMs(status, 300_000)).toBeGreaterThan(runningElapsedMs(status, 240_000));
  });

  it("renders a later reading as a larger number, not the same frozen sentence", () => {
    const status: BuildStatus = { kind: "running", stage: "installing", startedAt: 0 };
    const early = renderToStaticMarkup(
      <BuildOutputView status={status} lastSuccessful={null} now={() => 240_000} />,
    );
    const later = renderToStaticMarkup(
      <BuildOutputView status={status} lastSuccessful={null} now={() => 300_000} />,
    );
    expect(early).toContain('data-elapsed-ms="240000"');
    expect(later).toContain('data-elapsed-ms="300000"');
    expect(early).not.toBe(later);
  });
});
