/**
 * The debug popover is gone, and each of its facts has one home: System Status.
 *
 * ## Why this file was rewritten rather than deleted
 *
 * The suite used to render `Dashboard` and assert the popover's markup — `DEBUG_POPOVER_ID`, its
 * `role="dialog"`, the environment sentence inside it, the requirements line inside it. The
 * information-architecture remediation (commit `50d5f16`, 2026-12-01, "feat: improve ui", 304 lines out
 * of `dashboard.tsx`) removed the popover and moved its facts to `SystemStatusPage`. The tests were
 * never updated, so they failed for sessions and were recorded as "pre-existing, not mine".
 *
 * Deleting them would have thrown away the *intent*, which is still exactly right and is the thing a
 * later refactor would silently undo: **each fact has one home.** The intent is preserved here and
 * re-pointed at the component that now owns it. The specific regression these tests catch is a fact
 * quietly acquiring a second home.
 *
 * Static markup only, as before: real Escape / press-outside / focus behaviour belongs to `Popover`
 * and is measured in Chromium (`bun run acceptance:debug`, `bun run acceptance:popover`).
 */

import { describe, expect, it } from "vitest";

import { evaluateSupport } from "../src/env/support";
import { renderSystemStatus, READY_ENVIRONMENT } from "./helpers/system-status";

const supported = evaluateSupport({ crossOriginIsolated: true, jspi: true, sharedArrayBuffer: true });
const unsupported = evaluateSupport({ crossOriginIsolated: false, jspi: false, sharedArrayBuffer: false });

/** A literal string as a regular expression, for counting how often something was rendered. */
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

describe("the debug popover is gone", () => {
  it("is no longer exported from the dashboard", async () => {
    // If DEBUG_POPOVER_ID comes back, someone must decide whether the popover is returning or whether
    // a fact just acquired its second home. Either way this test should fail first.
    const dashboard = await import("../src/ui/dashboard");
    expect("DEBUG_POPOVER_ID" in dashboard).toBe(false);
    expect(typeof dashboard.Dashboard).toBe("function");
  });
});

describe("System Status owns the facts the popover used to hold", () => {
  it("renders the environment sentence, in the summary", () => {
    const html = renderSystemStatus({ environment: READY_ENVIRONMENT, support: supported });
    expect(html).toContain('data-testid="status-summary"');
    expect(html).toContain('data-testid="status-summary-environment"');
    expect(html).toContain("Linux: Ready");
  });

  it("renders the environment sentence in the summary, not once per section", () => {
    // A count is the wrong tool here and this test used to assert one, wrongly. "Linux: Ready" is a
    // *substring of two different renderings*: the summary sentence ("Linux: Ready | Distro: …") and
    // the facts list's Linux row (label "Linux", value "Ready"). Neither is duplication — they are
    // different facts in different shapes, and the page also keeps an sr-only live region for screen
    // readers. So this asserts what the remediation actually removed: a *second summary block*.
    const html = renderSystemStatus({ environment: READY_ENVIRONMENT, support: supported });
    expect(count(html, 'data-testid="status-summary-environment"')).toBe(1);
    expect(count(html, "Linux: Ready | Distro:")).toBe(1);
  });

  it("holds exactly one copy of the health verdict badge", () => {
    const html = renderSystemStatus({ environment: READY_ENVIRONMENT, support: supported });
    expect(count(html, 'data-testid="status-summary-badge"')).toBe(1);
  });

  it("holds exactly one copy of the version", () => {
    const html = renderSystemStatus({ environment: READY_ENVIRONMENT, support: supported });
    expect(count(html, 'data-testid="status-version"')).toBe(1);
  });

  it("states the machine's own facts next to the machine", () => {
    const html = renderSystemStatus({ environment: READY_ENVIRONMENT, support: supported });
    expect(html).toContain('data-testid="status-machine-state"');
    expect(html).toContain('data-testid="status-machine-distro"');
  });

  it("leaves the Linux image on System Status, not in the workspace header", () => {
    const html = renderSystemStatus({ environment: READY_ENVIRONMENT, support: supported });
    expect(html).toContain('data-testid="status-image-line"');
  });

  it("keeps the machine's operations on their one page", () => {
    // Boot, self-test, shutdown and retry live in EnvironmentPanel, whose only home is this page.
    const html = renderSystemStatus({ environment: READY_ENVIRONMENT, support: supported });
    expect(html).toContain('data-testid="status-section-environment"');
  });

  it("says the machine cannot boot when a browser requirement is missing", () => {
    // The old test's point: the consequence for the machine is stated where the machine is, not left
    // for the reader to infer from a requirements list.
    const html = renderSystemStatus({ environment: READY_ENVIRONMENT, support: unsupported });
    expect(html.toLowerCase()).toContain("cannot");
  });
});
