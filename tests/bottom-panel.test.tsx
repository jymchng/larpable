import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BuildOutputView, BottomPanel } from "../src/ui/bottom-panel";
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

  it("carries the failure sentence the manager recorded", () => {
    const failed: BuildStatus = { kind: "failed", summary: "TS2307: Cannot find module" };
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
});
