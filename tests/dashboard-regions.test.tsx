import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Dashboard } from "../src/ui/dashboard";
import { InspectorPanel } from "../src/ui/inspector-panel";
import { summarizeDistro, type DistroAssetStatus } from "../src/env/distro";
import { describeEnvironment, INITIAL_ENVIRONMENT, statusLabel } from "../src/env/status";
import { evaluateSupport } from "../src/env/support";
import { BottomPanel, BuildOutputView } from "../src/ui/bottom-panel";
import { initialBuild } from "../src/ui/build-state";

const supported = evaluateSupport({
  crossOriginIsolated: true,
  jspi: true,
  sharedArrayBuffer: true,
});

const debianAsset: DistroAssetStatus = {
  entry: {
    name: "debian",
    file: "debian.erofs",
    size: 72_593_408,
    sha256: "d5894fa27ee868108c56c8a635d122687937c741f26535296e7b61b5e2c2f5e8",
    image: "debian-13.7-a6bb4b5e547bc28a",
  },
  url: "/distros/debian.erofs",
  present: true,
  bytes: 72_593_408,
};

function render(overrides: { inspector?: React.ReactNode; bottomPanel?: React.ReactNode } = {}): string {
  return renderToStaticMarkup(
    <Dashboard
      version="9.9.9"
      support={supported}
      environment={INITIAL_ENVIRONMENT}
      distro={summarizeDistro([debianAsset], null)}
      {...(overrides.inspector !== undefined ? { inspector: overrides.inspector } : {})}
      {...(overrides.bottomPanel !== undefined ? { bottomPanel: overrides.bottomPanel } : {})}
    />,
  );
}

describe("Dashboard's new regions", () => {
  it("stays the workspace the older tests describe when no inspector is given", () => {
    const html = render();
    expect(html).toContain("Larpable");
    expect(html).toContain(`Linux: ${statusLabel("idle")}`);
    // This used to assert the debug popover's id was in the shell. The popover was removed in
    // 50d5f16 and its facts moved to System Status, which is its own surface — so the shell must
    // NOT carry them, and the absence is the assertion. (The successor lives in
    // tests/debug-popover.test.tsx, which now asserts System Status owns each fact once.)
    expect(html).not.toContain("diagnostics-popover");
    // The new regions are absent, not hidden-empty: no props, no markup.
    expect(html).not.toContain('data-testid="inspector-pane"');
    expect(html).not.toContain('data-testid="bottom-panel-region"');
  });

  it("renders the inspector as a third column when the caller provides one", () => {
    const html = render({
      inspector: (
        <InspectorPanel
          tab="files"
          onTabChange={() => undefined}
          bodies={{ files: <p>files-body</p>, changes: <p />, environment: <p />, diagnostics: <p /> }}
        />
      ),
    });
    expect(html).toContain('data-testid="inspector-pane"');
    expect(html).toContain('data-pane="inspector"');
    expect(html).toContain("files-body");
  });

  it("renders the bottom panel below the panes when the caller provides one", () => {
    const html = render({
      bottomPanel: (
        <BottomPanel
          tab="build"
          onTabChange={() => undefined}
          build={<BuildOutputView status={initialBuild()} lastSuccessful={null} />}
          diagnostics={<p>diag-body</p>}
        />
      ),
    });
    expect(html).toContain('data-testid="bottom-panel-region"');
    expect(html).toContain("No build yet");
    expect(html).toContain('data-pane="bottom"');
  });

  it("still announces the environment to screen readers without a visual band", () => {
    const html = render();
    expect(html).toContain('data-testid="environment-summary"');
    expect(html).toContain(describeEnvironment(INITIAL_ENVIRONMENT));
  });
});
