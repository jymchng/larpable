/**
 * Gateway diagnostics (PRD 07 §17).
 *
 * §17's last sentence is the constraint that matters — "logs must not contain secrets or sensitive
 * application data" — so the redaction tests come first here, and the verdict tests pin that an
 * unknown fact is never reported as a diagnosis.
 */

import { describe, expect, it } from "vitest";

import {
  cleanRoute,
  describeGatewayDiagnostic,
  formatGatewayDiagnostic,
  verdictFor,
  type GatewayDiagnostic,
} from "../../src/gateway/diagnostics";

function diagnostic(overrides: Partial<GatewayDiagnostic> = {}): GatewayDiagnostic {
  return {
    workspaceId: "ws-1",
    port: 3000,
    route: "/__preview__/port-3000/about",
    upstream: "connected",
    upstreamError: null,
    durationMs: 42,
    websocket: null,
    status: 200,
    errorCode: null,
    closedBy: null,
    ...overrides,
  };
}

describe("cleanRoute", () => {
  it("drops the query and fragment, where credentials live", () => {
    expect(cleanRoute("/__preview__/port-3000/a?access_token=secret")).toBe("/__preview__/port-3000/a");
    expect(cleanRoute("/a#frag")).toBe("/a");
  });

  it("leaves a clean route alone", () => {
    expect(cleanRoute("/__preview__/port-3000/about")).toBe("/__preview__/port-3000/about");
  });
});

describe("describeGatewayDiagnostic", () => {
  it("reports every fact §17 lists, in a stable order", () => {
    const report = describeGatewayDiagnostic(diagnostic());
    expect(report.lines).toEqual([
      "workspace: ws-1",
      "port: 3000",
      "route: /__preview__/port-3000/about",
      "upstream: connected",
      "status: 200",
      "duration: 42 ms",
      "websocket: —",
      "error: —",
      "upstream error: —",
      "closed by: —",
    ]);
  });

  it("says a WebSocket upgrade's state, and leaves it blank for plain HTTP", () => {
    expect(describeGatewayDiagnostic(diagnostic({ websocket: "open" })).lines).toContain("websocket: open");
    expect(describeGatewayDiagnostic(diagnostic()).lines).toContain("websocket: —");
  });

  it("marks a missing fact as unknown rather than inventing a value", () => {
    // "No upstream recorded" and "upstream is down" are different diagnoses; §17 exists to tell
    // them apart, so a missing duration must not print as 0 ms.
    const report = describeGatewayDiagnostic(diagnostic({ durationMs: null, status: null, workspaceId: null }));
    expect(report.lines).toContain("duration: —");
    expect(report.lines).toContain("status: —");
    expect(report.lines).toContain("workspace: —");
    expect(report.lines.join("\n")).not.toContain("0 ms");
  });

  it("redacts a credential in the upstream error", () => {
    const report = describeGatewayDiagnostic(
      diagnostic({ upstreamError: "upstream rejected token=abc123secretvalue" }),
    );
    const text = report.lines.join("\n");
    expect(text).not.toContain("abc123secretvalue");
    expect(text).toContain("[redacted]");
  });

  it("redacts the credential shapes the connector sanitizer lets through", () => {
    // Measured gap, same as src/preview/capture.ts: bare `token=`, `secret=` and `sig=` survive
    // sanitizeText, whose keyed pattern is an allowlist written for connector errors.
    for (const [input, secret] of [
      ["secret=abc123secretvalue", "abc123secretvalue"],
      ["sig=abc123secretvalue", "abc123secretvalue"],
      ["x-auth=abc123secretvalue", "abc123secretvalue"],
    ] as const) {
      const text = describeGatewayDiagnostic(diagnostic({ upstreamError: input })).lines.join("\n");
      expect(text).not.toContain(secret);
    }
  });

  it("drops a bearer token and a stack frame from the upstream error", () => {
    const text = describeGatewayDiagnostic(
      diagnostic({ upstreamError: "failed: Authorization: Bearer abcdefghijklmnop\n    at handler (x.js:1:2)" }),
    ).lines.join("\n");
    expect(text).not.toContain("abcdefghijklmnop");
    expect(text).not.toContain("x.js:1:2");
  });

  it("strips a query from the route it reports", () => {
    const report = describeGatewayDiagnostic(diagnostic({ route: "/__preview__/port-3000/a?token=leak" }));
    expect(report.lines.join("\n")).not.toContain("leak");
  });
});

describe("verdictFor: §17's question", () => {
  it("says nothing when the request succeeded", () => {
    expect(verdictFor(diagnostic())).toBeNull();
    expect(verdictFor(diagnostic({ status: 304 }))).toBeNull();
  });

  it("blames the app, not the proxy, when the upstream answered 5xx", () => {
    // The distinction §17 asks for: the browser *did* reach the server, so the server is the problem.
    const verdict = verdictFor(diagnostic({ status: 500 }));
    expect(verdict).toContain("the problem is in the app, not the proxy");
    expect(verdict).toContain("3000");
  });

  it("tells the user to start their server when nothing listens", () => {
    expect(verdictFor(diagnostic({ upstream: "refused", status: null }))).toContain("Nothing is listening on port 3000");
  });

  it("explains a machine that is not running", () => {
    expect(verdictFor(diagnostic({ upstream: "unreachable", status: null }))).toContain("machine is not running");
  });

  it("suggests a server that is still starting when it accepts but never answers", () => {
    expect(verdictFor(diagnostic({ upstream: "timed-out", status: null }))).toContain("may still be starting");
  });

  it("refuses to guess when the request never reached the proxy", () => {
    // `not-attempted` with no error code means the gateway has no fact to offer; a sentence here
    // would be an invented diagnosis.
    expect(verdictFor(diagnostic({ upstream: "not-attempted", status: null }))).toBeNull();
  });

  it("names the refusal code when there is one", () => {
    const verdict = verdictFor(diagnostic({ upstream: "not-attempted", status: null, errorCode: "port-not-allowed" }));
    expect(verdict).toContain("port-not-allowed");
  });
});

describe("formatGatewayDiagnostic", () => {
  it("adds a heading and, when there is one, the verdict", () => {
    const text = formatGatewayDiagnostic(diagnostic({ upstream: "refused", status: null }));
    expect(text.split("\n")[0]).toContain("3000");
    expect(text).toContain("Nothing is listening");
  });

  it("omits the verdict block when the request succeeded", () => {
    const text = formatGatewayDiagnostic(diagnostic());
    expect(text).not.toContain("\n\n");
  });

  it("is copyable in one block, with no secret in it", () => {
    const text = formatGatewayDiagnostic(
      diagnostic({ upstream: "refused", status: null, upstreamError: "connect failed token=abc123secretvalue" }),
    );
    expect(text).not.toContain("abc123secretvalue");
    // One block, so a bug report does not need assembling by hand.
    expect(text.split("\n").length).toBeGreaterThan(5);
  });
});
