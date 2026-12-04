/**
 * Render `SystemStatusPage` with everything it needs, for the markup-only suites.
 *
 * The page takes seventeen props, most of which these suites do not care about; spelling them all out
 * in every test would bury the two that matter (the environment and the support verdict). The defaults
 * here are a *supported* browser and a ready machine, so a test about something else does not restate
 * them — and a test about them overrides them.
 */

import { renderToStaticMarkup } from "react-dom/server";

import type { DistroSummary } from "@/env/distro";
import { NO_TERMINAL } from "@/ui/terminal-connection";
import type { EnvironmentSnapshot } from "@/env/status";
import type { SupportReport } from "@/env/support";
import { SystemStatusPage } from "@/ui/system-status";

/** A machine that is up, with the facts the debug popover used to summarise. */
export const READY_ENVIRONMENT: EnvironmentSnapshot = {
  status: "ready",
  runtime: "node (guest shim)",
  distro: "debian",
  cpus: 4,
  memoryMiB: 2048,
  error: null,
};

const DEBIAN: DistroSummary = {
  head: "debian",
  detail: "Debian bookworm",
} as unknown as DistroSummary;

export interface SystemStatusOverrides {
  environment?: EnvironmentSnapshot;
  support: SupportReport;
  environmentSummary?: string;
  distro?: DistroSummary;
  health?: Parameters<typeof SystemStatusPage>[0]["health"];
}

export function renderSystemStatus(overrides: SystemStatusOverrides): string {
  const environment = overrides.environment ?? READY_ENVIRONMENT;
  return renderToStaticMarkup(
    <SystemStatusPage
      health={overrides.health ?? { kind: "ready", label: "All systems ready", detail: "Nothing needs attention." }}
      environmentSummary={
        overrides.environmentSummary ??
        "Linux: Ready | Distro: debian | Runtime: node (guest shim) | CPUs: 4 | Memory: 2048 MiB"
      }
      support={overrides.support}
      environment={environment}
      distro={overrides.distro ?? DEBIAN}
      statusInput={{
        environment,
        // Each of these is the "nothing to report" variant the controllers start in, so the facts
        // list renders the real shape rather than a stand-in that could hide a null-dereference.
        project: null,
        build: { kind: "none" },
        netlify: { kind: "unknown" },
        preview: { kind: "idle" },
        terminal: NO_TERMINAL,
      }}
      stage={null}
      busy={false}
      selfTest={null}
      selfTestBusy={false}
      bootDurationMs={null}
      error={environment.error}
      onBoot={() => undefined}
      onSelfTest={() => undefined}
      onShutdown={() => undefined}
      version="0.0.0-test"
    />,
  );
}
