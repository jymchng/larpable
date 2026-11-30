/**
 * The one overall health verdict, derived once from the state that owns it.
 *
 * Before this module the app answered "is everything working?" in three places with three
 * shapes: the boot indicator spoke for the machine only, the debug popover listed seven
 * facts with no verdict, and the settings page printed a support line. The information-
 * architecture remediation gives the answer one owner: a pure function over the same
 * inputs the status facts use, so the workspace's compact indicator and the System Status
 * page's summary can never disagree.
 *
 * The rule is the status bar's own, applied to the whole app: a verdict is green only when
 * every source that owns a fact says so. Nothing here is measured with a timer, and
 * nothing is invented — a build that has not run yet is not a failure, and a machine the
 * user shut down is not an incident.
 */

import type { EnvironmentSnapshot } from "@/env/status";
import { statusLabel } from "@/env/status";
import type { SupportReport } from "@/env/support";
import type { BuildStatus } from "@/ui/build-state";
import type { NetlifyStatus } from "@/ui/status-bar";
import type { PreviewPhase } from "@/preview/controller";
import type { TerminalStatus } from "@/ui/terminal-connection";

/** The four overall states the app can be in, and the words each one wears. */
export type OverallHealth = {
  kind: "ready" | "starting" | "attention" | "failed";
  /** The short word for a compact indicator: "Ready", "Starting", "Attention", "Failed". */
  label: string;
  /** The one sentence a screen reader (and the status page's summary) reads out. */
  detail: string;
};

/**
 * Derive the app's overall condition from the state each controller already publishes.
 *
 * Precedence, worst first: a failed machine is `failed` (nothing else can work); a
 * browser that cannot boot is `failed` with the same wording the support report has used
 * all along; a failed build, preview or Netlify validation is `attention` — the app works,
 * but something the user asked for did not; a machine that is booting (or a terminal that
 * cannot connect while everything else is fine) is `starting`/`attention` respectively;
 * everything green is `ready`. Idle and stopped are ready-shaped: a machine nobody asked
 * to boot is not an alarm.
 */
export function overallHealth(input: {
  environment: EnvironmentSnapshot;
  support: SupportReport;
  build: BuildStatus;
  netlify: NetlifyStatus;
  preview: PreviewPhase;
  terminal: TerminalStatus;
}): OverallHealth {
  const { environment, support, build, preview, netlify, terminal } = input;

  if (environment.status === "error") {
    return {
      kind: "failed",
      label: "Failed",
      detail:
        environment.error === null
          ? "The Linux machine could not start."
          : `The Linux machine could not start: ${environment.error}`,
    };
  }
  if (!support.ok) {
    return {
      kind: "failed",
      label: "Failed",
      detail: "This browser cannot boot the Linux environment.",
    };
  }
  if (build.kind === "failed") {
    return {
      kind: "attention",
      label: "Attention",
      detail: `The last build failed: ${build.summary}`,
    };
  }
  if (preview.kind === "failed") {
    return {
      kind: "attention",
      label: "Attention",
      detail: `The preview could not load: ${preview.message}`,
    };
  }
  if (netlify.kind === "invalid") {
    return {
      kind: "attention",
      label: "Attention",
      detail: `netlify.toml has ${String(netlify.errors.length)} problem${netlify.errors.length === 1 ? "" : "s"}.`,
    };
  }
  if (terminal.connection === "error") {
    return {
      kind: "attention",
      label: "Attention",
      detail: "The terminal's active shell failed.",
    };
  }
  if (
    environment.status === "initializing" ||
    environment.status === "booting" ||
    build.kind === "running" ||
    preview.kind === "starting" ||
    preview.kind === "publishing"
  ) {
    return {
      kind: "starting",
      label: "Starting",
      detail:
        environment.status === "initializing" || environment.status === "booting"
          ? `Linux is ${statusLabel(environment.status).toLowerCase()}.`
          : "Work is in progress.",
    };
  }
  return {
    kind: "ready",
    label: "Ready",
    detail: "All systems ready.",
  };
}
