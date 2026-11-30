import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { summarizeDistro, type DistroAssetStatus } from "../src/env/distro";
import { INITIAL_ENVIRONMENT } from "../src/env/status";
import { evaluateSupport } from "../src/env/support";
import { SystemStatusPage } from "../src/ui/system-status";
import { overallHealth } from "../src/ui/status-summary";
import type { StatusInput } from "../src/ui/status-bar";
import { NO_TERMINAL } from "../src/ui/terminal-connection";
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

const FACTS: StatusInput = {
  environment: { ...INITIAL_ENVIRONMENT, status: "ready", distro: "debian" },
  project: { name: "site", root: "/workspace" },
  build: { kind: "none" },
  netlify: { kind: "unknown" },
  preview: { kind: "idle" },
  terminal: NO_TERMINAL,
};

function page(overrides: Partial<Parameters<typeof SystemStatusPage>[0]> = {}) {
  return (
    <SystemStatusPage
      health={overallHealth({
        environment: FACTS.environment,
        support: supported,
        build: FACTS.build,
        netlify: FACTS.netlify,
        preview: FACTS.preview,
        terminal: FACTS.terminal,
      })}
      environmentSummary="Linux: Ready | Distro: debian"
      support={supported}
      environment={FACTS.environment}
      distro={summarizeDistro([debianAsset], null)}
      statusInput={FACTS}
      stage={null}
      busy={false}
      selfTest={null}
      selfTestBusy={false}
      bootDurationMs={4200}
      error={null}
      onBoot={() => undefined}
      onSelfTest={() => undefined}
      onShutdown={() => undefined}
      onOpenSettings={() => undefined}
      version="9.9.9"
      {...overrides}
    />
  );
}

describe("SystemStatusPage", () => {
  it("is the canonical destination: the status facts render exactly once here", () => {
    const html = renderToStaticMarkup(page());
    expect(html).toContain('data-testid="system-status-page"');
    expect(html.match(/data-testid="status-facts"/g)).toHaveLength(1);
    for (const key of ["linux", "runtime", "project", "build", "netlify", "preview", "terminal"]) {
      expect(html).toContain(`data-testid="status-${key}"`);
    }
  });

  it("opens with an overall verdict derived from real state, not a timer", () => {
    const html = renderToStaticMarkup(page());
    expect(html).toContain('data-testid="status-summary-badge"');
    expect(html).toContain("Ready");
    expect(html).toContain("All systems ready.");
  });

  it("names the machine's sections, with the operations and the image line", () => {
    const html = renderToStaticMarkup(page());
    expect(html).toContain('data-testid="status-section-browser"');
    expect(html).toContain('data-testid="status-section-environment"');
    // The Linux image is stated next to the machine it describes.
    expect(html).toContain("Linux image");
    expect(html).toContain("debian");
    // The boot duration is a fact, not a timer.
    expect(html).toContain("4.2 s");
  });

  it("keeps the machine's operations — boot, self-test, shutdown — reachable", () => {
    const html = renderToStaticMarkup(page());
    for (const testId of ["boot-button", "self-test-button", "shutdown-button"]) {
      expect(html).toContain(`data-testid="${testId}"`);
    }
  });

  it("lists the browser's requirements, and the probe's problems when one is missing", () => {
    const html = renderToStaticMarkup(page());
    expect(html).toContain("Kernel can boot");
    expect(html).toContain("3/3");

    const unsupported = evaluateSupport({
      crossOriginIsolated: false,
      jspi: false,
      sharedArrayBuffer: false,
    });
    const broken = renderToStaticMarkup(
      page({
        support: unsupported,
        health: {
          kind: "failed",
          label: "Failed",
          detail: "This browser cannot boot the Linux environment.",
        },
      }),
    );
    expect(broken).toContain("This browser cannot boot the kernel.");
    expect(broken).toContain('data-testid="status-browser-problems"');
    expect(broken).toContain("WebAssembly JSPI");
  });

  it("links to Settings for the configure half of the answer", () => {
    const html = renderToStaticMarkup(page());
    expect(html).toContain('data-testid="status-open-settings"');
    expect(html).toContain("Configure providers and preview in Settings");
  });
});
