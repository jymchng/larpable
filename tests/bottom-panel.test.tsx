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
  it("has the build and diagnostics tabs and renders only the active body", () => {
    const html = renderToStaticMarkup(
      <BottomPanel tab="build" onTabChange={() => undefined} build={<p>build-body</p>} diagnostics={<p>diagnostics-body</p>} />,
    );
    expect(html).toContain('data-testid="bottom-tab-build"');
    expect(html).toContain('data-testid="bottom-tab-diagnostics"');
    expect(html).toContain("build-body");
    expect(html).not.toContain("diagnostics-body");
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
});
