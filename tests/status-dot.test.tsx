/**
 * The dot-only status indicators.
 *
 * Two user-visible statuses used to be worded badges — the terminal's connection state and
 * the dashboard's "N/3 requirements" — sitting in toolbar rows next to icon buttons. They
 * are now one filled circle each. The point of these tests is that the change removed the
 * *words*, not the *information*:
 *
 * - nothing is painted as text (a dot with a label next to it would be the badge again);
 * - the words are still the accessible name and the tooltip, so a screen reader, a keyboard
 *   user and a mouse user all get them;
 * - the colour is the product decision, so it is asserted per state — green only when the
 *   thing is actually good, amber while it is in progress or partly good, red on failure,
 *   grey when the state is neutral rather than a failure.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { StatusDot, toneFor } from "../src/ui/components/status-dot";
import { describeConnection } from "../src/ui/terminal-connection";
import { overallHealth } from "../src/ui/status-summary";
import type { EnvironmentSnapshot } from "../src/env/status";
import type { SupportReport } from "../src/env/support";
import { NO_TERMINAL } from "../src/ui/terminal-connection";

function render(tone: Parameters<typeof StatusDot>[0]["tone"], label: string): string {
  return renderToStaticMarkup(<StatusDot tone={tone} label={label} testId="probe" />);
}

describe("StatusDot", () => {
  it("is a dot and nothing else — the label is the accessible name, not text", () => {
    const html = render("green", "Connected");

    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Connected"');
    expect(html).toContain('title="Connected"');
    expect(html).toContain('data-testid="probe"');
    // No text node at all: the span is empty, so nothing can be painted.
    expect(html).toMatch(/<span[^>]*><\/span>/);
    expect(html).not.toContain(">Connected<");
  });

  it("paints each tone with the theme's own success/warning/destructive colours", () => {
    expect(render("green", "ok")).toContain("bg-success");
    expect(render("amber", "pending")).toContain("bg-warning");
    expect(render("red", "failed")).toContain("bg-destructive");
    expect(render("grey", "idle")).toContain("bg-muted-foreground/60");
  });

  it("is round, small and non-shrinking, so a flex row cannot squash it into a line", () => {
    const html = render("green", "Connected");
    expect(html).toContain("rounded-full");
    expect(html).toContain("size-2.5");
    expect(html).toContain("shrink-0");
  });

  it("carries its tone in the DOM, which is how the tests and a theme can read it", () => {
    for (const tone of ["green", "amber", "red", "grey"] as const) {
      expect(render(tone, tone)).toContain(`data-tone="${tone}"`);
    }
  });

  it("turns a boolean into a tone, with a caller-chosen not-good colour", () => {
    expect(toneFor(true)).toBe("green");
    expect(toneFor(false)).toBe("red");
    expect(toneFor(false, "grey")).toBe("grey");
  });
});

describe("the terminal's connection as a dot", () => {
  it("is green only when the shell is actually attached", () => {
    expect(describeConnection("connected")).toEqual({ label: "Connected", tone: "green" });
  });

  it("is amber while attaching and red only on failure", () => {
    expect(describeConnection("connecting")).toEqual({ label: "Connecting", tone: "amber" });
    expect(describeConnection("error")).toEqual({ label: "Failed", tone: "red" });
  });

  it("is neutral, not red, for states that are neither good nor broken", () => {
    expect(describeConnection("ended")).toEqual({ label: "Exited", tone: "grey" });
    expect(describeConnection("waiting")).toEqual({ label: "Not connected", tone: "grey" });
  });

  it("never paints green for a state that is not connected", () => {
    for (const connection of ["connecting", "ended", "error", "waiting"] as const) {
      expect(describeConnection(connection).tone).not.toBe("green");
    }
  });
});

/**
 * The requirement-count dot became a whole-app health verdict.
 *
 * `requirementsTone(count)` painted a 3-tone dot over "N/3 requirements". The requirements section
 * was removed at the user's request (src/ui/system-status.tsx records it), and with it the count — so
 * the dot had nothing left to count. `overallHealth` replaced it with a four-state verdict over the
 * same controllers the status facts read, which is what the workspace's compact indicator and the
 * System Status summary both show.
 *
 * The colour rule these tests were really about survives exactly: green only when everything that
 * owns a fact says so, red on failure, and a neutral state is not painted as a failure. `overallHealth`
 * had **no test of its own** before this rewrite, which is how the count-dot's removal went unnoticed.
 */
describe("the overall health verdict (the requirement count's successor)", () => {
  const ready = (): EnvironmentSnapshot => ({
    status: "ready",
    runtime: "node (guest shim)",
    distro: "debian",
    cpus: 4,
    memoryMiB: 2048,
    error: null,
  });
  const supported = { ok: true, problems: [], probe: { jspi: true, crossOriginIsolated: true, sharedArrayBuffer: true } } as unknown as SupportReport;
  const idle = {
    build: { kind: "none" as const },
    netlify: { kind: "unknown" as const },
    preview: { kind: "idle" as const },
    terminal: NO_TERMINAL,
  };

  const health = (over: Partial<Parameters<typeof overallHealth>[0]> = {}) =>
    overallHealth({ environment: ready(), support: supported, ...idle, ...over });

  it("is ready when every source that owns a fact says so", () => {
    expect(health().kind).toBe("ready");
  });

  it("is failed when the browser cannot boot, and says so in words a person can read", () => {
    const unsupported = { ok: false, problems: ["no jspi"], probe: {} } as unknown as SupportReport;
    const verdict = health({ support: unsupported });
    expect(verdict.kind).toBe("failed");
    expect(verdict.detail).toContain("cannot boot");
  });

  it("is failed when the machine errored, and carries the reason", () => {
    const verdict = health({ environment: { ...ready(), status: "error", error: "no shared memory" } });
    expect(verdict.kind).toBe("failed");
    expect(verdict.detail).toContain("no shared memory");
  });

  it("is starting while the machine boots — not failed, and not ready", () => {
    // The rule the old dot encoded as amber: in progress is neither good nor bad.
    const verdict = health({ environment: { ...ready(), status: "booting" } });
    expect(verdict.kind).toBe("starting");
  });

  it("never calls an idle or stopped machine a failure", () => {
    // A machine nobody asked to boot is not an alarm; the old dot got this wrong by counting
    // requirements rather than reading state, so the case is pinned.
    for (const status of ["idle", "stopped"] as const) {
      expect(health({ environment: { ...ready(), status } }).kind).not.toBe("failed");
    }
  });

  it("is attention (not failed) when only a requested thing broke", () => {
    const verdict = health({ build: { kind: "failed", summary: "tsc found 2 errors" } });
    expect(verdict.kind).toBe("attention");
    expect(verdict.detail).toContain("tsc found 2 errors");
  });

  it("does not treat a build that has not run as a failure", () => {
    expect(health({ build: { kind: "none" } }).kind).toBe("ready");
  });
});
