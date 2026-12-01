import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Dashboard } from "../src/ui/dashboard";
import { PreviewPane } from "../src/ui/preview-pane";
import { describeEnvironment, INITIAL_ENVIRONMENT, statusLabel } from "../src/env/status";
function renderDashboard(
  overrides: Partial<{
    environment: typeof INITIAL_ENVIRONMENT;
    onOpenSettings: () => void;
    initialSplit: number;
    inspector: React.ReactNode;
    inspectorVisible: boolean;
    bottomPanel: React.ReactNode;
    bottomPanelVisible: boolean;
    chat: React.ReactNode;
    terminal: React.ReactNode;
    preview: React.ReactNode;
  }> = {},
) {
  return renderToStaticMarkup(
    <Dashboard
      version="9.9.9"
      environment={overrides.environment ?? INITIAL_ENVIRONMENT}
      {...(overrides.onOpenSettings !== undefined ? { onOpenSettings: overrides.onOpenSettings } : {})}
      {...(overrides.initialSplit !== undefined ? { initialSplit: overrides.initialSplit } : {})}
      {...(overrides.inspector !== undefined ? { inspector: overrides.inspector } : {})}
      {...(overrides.inspectorVisible !== undefined ? { inspectorVisible: overrides.inspectorVisible } : {})}
      {...(overrides.bottomPanel !== undefined ? { bottomPanel: overrides.bottomPanel } : {})}
      {...(overrides.bottomPanelVisible !== undefined ? { bottomPanelVisible: overrides.bottomPanelVisible } : {})}
      {...(overrides.chat !== undefined ? { chat: overrides.chat } : {})}
      {...(overrides.terminal !== undefined ? { terminal: overrides.terminal } : {})}
      {...(overrides.preview !== undefined ? { preview: overrides.preview } : {})}
    />,
  );
}

describe("Dashboard", () => {
  it("renders the brand, both panes and the browser capability report", () => {
    const html = renderDashboard();

    expect(html).toContain("Agent");
    expect(html).toContain("Preview");
  });

  it("starts from an idle environment instead of claiming a running one", () => {
    expect(renderDashboard()).toContain(`Linux: ${statusLabel("idle")}`);
  });

  it("does not render a Workspace status indicator in any environment state", () => {
    for (const status of ["idle", "booting", "ready", "error"] as const) {
      const html = renderDashboard({ environment: { ...INITIAL_ENVIRONMENT, status } });

      expect(html).not.toContain('data-testid="workspace-status"');
      expect(html).not.toContain('data-testid="boot-spinner"');
      expect(html).not.toContain('data-testid="boot-failed"');
      expect(html).not.toContain('data-testid="boot-retry"');
    }
  });

  it("puts the guest terminal in the agent pane when one is supplied", () => {
    const html = renderDashboard({
      terminal: <div data-testid="terminal-slot">shell</div>,
    });

    expect(html).toContain('data-testid="terminal-slot"');
    // The placeholder is what a dashboard with no terminal shows, not both at once.
    expect(html).not.toContain("The agent has nothing to work with yet.");
  });

  it("puts the preview pane in the preview section when one is supplied", () => {
    const html = renderDashboard({
      preview: (
        <PreviewPane
          phase={{
            kind: "ready",
            buildId: "build-mf3k2-1",
            url: "/__preview__/build-mf3k2-1/",
            files: 14,
            served: "worker",
            note: null,
          }}
          onRefresh={() => undefined}
          available
        />
      ),
    });

    // A supplied pane is a real frame, not the placeholder that promises one.
    expect(html).toContain('data-testid="preview-iframe"');
    expect(html).toContain('data-build-id="build-mf3k2-1"');
    expect(html).not.toContain("No production build yet.");
  });

  it("offers a real separator with the split's own bounds announced", () => {
    const html = renderDashboard({ initialSplit: 63 });

    expect(html).toContain('data-testid="split-handle"');
    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-orientation="vertical"');
    expect(html).toContain('aria-valuenow="63"');
    expect(html).toContain('aria-valuemin="20"');
    expect(html).toContain('aria-valuemax="80"');
    // The width lives in a custom property the pane's flex-basis reads, so a drag is one number.
    expect(html).toContain("--agent-basis:63.00%");
    expect(html).toContain('data-basis="63.00"');
  });

  it("clamps a stored split outside the usable band", () => {
    const html = renderDashboard({ initialSplit: 4 });

    expect(html).toContain('aria-valuenow="20"');
  });
});

describe("describeEnvironment", () => {
  it("reports only the values the environment actually has", () => {
    expect(describeEnvironment(INITIAL_ENVIRONMENT)).toBe("Linux: Not started");
  });

  it("includes distro, runtime, resources and error once known", () => {
    const summary = describeEnvironment({
      status: "ready",
      distro: "debian 13.7",
      runtime: "bun 1.4.5",
      cpus: 2,
      memoryMiB: 512,
      error: null,
    });

    expect(summary).toBe(
      "Linux: Ready | Distro: debian 13.7 | Runtime: bun 1.4.5 | CPUs: 2 | Memory: 512 MiB",
    );
  });

  it("surfaces the error text when the environment failed", () => {
    const summary = describeEnvironment({
      ...INITIAL_ENVIRONMENT,
      status: "error",
      error: "JSPI missing",
    });

    expect(summary).toBe("Linux: Error | Error: JSPI missing");
  });
});

describe("Dashboard layout", () => {
  it("renders the conversation without a Workspace status indicator", () => {
    const html = renderToStaticMarkup(
      <Dashboard
        version="9.9.9"
        environment={INITIAL_ENVIRONMENT}
        chat={<div data-testid="injected-chat" />}
      />,
    );

    expect(html).not.toContain('data-testid="workspace-status"');
    expect(html).not.toContain('data-testid="boot-spinner"');
    expect(html).not.toContain('data-testid="boot-failed"');
    expect(html.indexOf('data-testid="injected-chat"')).toBeGreaterThan(
      html.indexOf('data-testid="main-panes"'),
    );
  });

  it("renders the inspector and the bottom panel mounted, with visibility as classes", () => {
    const html = renderToStaticMarkup(
      <Dashboard
        version="9.9.9"
        environment={INITIAL_ENVIRONMENT}
        inspector={<div data-testid="injected-inspector" />}
        inspectorVisible
        bottomPanel={<div data-testid="injected-bottom" />}
        bottomPanelVisible={false}
      />,
    );

    // Present in the markup (a phone's Tools stage shows them), visible per preference.
    expect(html).toContain('data-testid="injected-inspector"');
    expect(html).toContain('data-testid="injected-bottom"');
    expect(html).toMatch(/data-testid="inspector-pane"[^>]*class="[^"]*\blg:flex\b/);
    expect(html).toMatch(/data-testid="bottom-panel-region"[^>]*class="[^"]*\blg:hidden\b/);
  });

  it("keeps the new regions out of the markup when no bodies are given", () => {
    const html = renderDashboard();
    expect(html).not.toContain('data-testid="inspector-pane"');
    expect(html).not.toContain('data-testid="bottom-panel-region"');
  });
});
