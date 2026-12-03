/**
 * Gateway diagnostics (PRD 07 §17).
 *
 * §17 asks for internal diagnostics covering workspace, port, route, upstream state, duration,
 * WebSocket state, proxy errors, discovery events and authorization failures — and one goal that
 * shapes the design:
 *
 * > Make it possible to diagnose why a development server is reachable in the terminal but not in
 * > the browser.
 *
 * ## Why this is a pure module rather than logging calls sprinkled through the gateway
 *
 * The gateway already knows each of these facts at a different moment (a route for a port, a pool for
 * an upstream, a bridge for a socket). Threading a logger through all of them would put diagnostic
 * decisions in a dozen files, and each one would have to remember §17's last sentence — *logs must not
 * contain secrets or sensitive application data*. Instead the facts are collected into one record and
 * rendered here, where redaction is impossible to forget because it is not optional.
 *
 * ## The two things that are easy to get wrong
 *
 * 1. **A proxy error's message and details are attacker-adjacent.** They can carry a URL with a
 *    token, an upstream header, or a guest-authored string. Everything goes through the same
 *    redaction the connector errors use, plus a capture-specific pass for the shapes that one misses
 *    (see `src/preview/capture.ts` — the same measured gap).
 * 2. **A missing fact is not a zero.** "No upstream recorded" and "upstream is down" are different
 *    diagnoses, and §17's whole purpose is telling them apart. So unknown fields render as `—` with
 *    a stated reason rather than as a plausible-looking default.
 */

import { sanitizeText } from "@/connectors/core/errors";

/** What the gateway knows about one proxied request, gathered by its caller. */
export interface GatewayDiagnostic {
  /** The workspace's id, when the app has one. Null when the route did not name a workspace. */
  workspaceId: string | null;
  /** The guest port the route addressed. */
  port: number;
  /** The gateway route, e.g. `/__preview__/port-3000/about`. Already path-only; no query. */
  route: string;
  /** Whether the guest accepted the connection, and how it ended. */
  upstream: "connected" | "unreachable" | "refused" | "timed-out" | "not-attempted";
  /** Why the upstream failed, in the gateway's own words. Redacted before it is shown. */
  upstreamError: string | null;
  /** How long the proxy spent, in milliseconds. Null when it never completed. */
  durationMs: number | null;
  /** The WebSocket's state, when the request was an upgrade. Null for plain HTTP. */
  websocket: "open" | "closed" | "rejected" | null;
  /** The status the client received, or null when the request never produced one. */
  status: number | null;
  /** The `GatewayErrorCode`, when this request failed. */
  errorCode: string | null;
  /** Who ended it: the client went away, the guest closed, or the proxy gave up. */
  closedBy: "client" | "guest" | "gateway" | null;
}

/** Everything §17 asks for, plus what the panel needs to explain an absence. */
export interface GatewayDiagnosticReport {
  lines: readonly string[];
  /** The one-sentence answer to §17's question, or null when this is not a diagnosis of that. */
  verdict: string | null;
}

const UNKNOWN = "—";

/** Redact credential shapes the connector sanitizer misses, as capture does. */
function redact(text: string): string {
  let result = sanitizeText(text);
  // Measured gap in `sanitizeText`: its keyed pattern is an allowlist (`access_token`, `api_key`, …),
  // so bare `token=`, `secret=` and `sig=` pass through. Applied here for the same reason as in
  // `src/preview/capture.ts`: a proxy error is a likely place for a URL with a credential.
  result = result.replace(
    /\b([\w-]*(?:token|secret|passw(?:or)?d|sig|signature|credential|apikey|api[-_]key|auth)[\w-]*)\s*[:=]\s*["']?[^\s"',;&]{4,}/gi,
    (_match, name?: string) => (typeof name === "string" && name !== "" ? `${name}=[redacted]` : "[redacted]"),
  );
  return result;
}

/** A route with its query removed: the query is where a credential lives, and never a route. */
export function cleanRoute(route: string): string {
  const cut = route.search(/[?#]/u);
  return cut === -1 ? route : route.slice(0, cut);
}

/** One line per fact, in §17's own order, so a reader can compare two reports by eye. */
export function describeGatewayDiagnostic(diagnostic: GatewayDiagnostic): GatewayDiagnosticReport {
  const lines: string[] = [];
  const push = (label: string, value: string | null): void => {
    lines.push(`${label}: ${value === null || value === "" ? UNKNOWN : value}`);
  };

  push("workspace", diagnostic.workspaceId);
  push("port", String(diagnostic.port));
  push("route", cleanRoute(diagnostic.route));
  push("upstream", diagnostic.upstream);
  push("status", diagnostic.status === null ? null : String(diagnostic.status));
  push("duration", diagnostic.durationMs === null ? null : `${String(Math.round(diagnostic.durationMs))} ms`);
  push("websocket", diagnostic.websocket);
  push("error", diagnostic.errorCode === null ? null : redact(diagnostic.errorCode));
  push("upstream error", diagnostic.upstreamError === null ? null : redact(diagnostic.upstreamError));
  push("closed by", diagnostic.closedBy);

  return { lines, verdict: verdictFor(diagnostic) };
}

/**
 * §17's question, answered from the facts.
 *
 * The interesting case is the one the PRD names: the guest is listening but the browser cannot reach
 * it. That is almost always the gateway or the worker rather than the app, and saying so turns an
 * hour of guessing into one sentence. The other cases are the honest opposite — the server really is
 * not up, so the user should look at their own process.
 */
export function verdictFor(diagnostic: GatewayDiagnostic): string | null {
  if (diagnostic.upstream === "connected" && diagnostic.status !== null && diagnostic.status < 400) {
    return null;
  }
  switch (diagnostic.upstream) {
    case "connected":
      return diagnostic.status !== null && diagnostic.status >= 500
        ? `The gateway reached port ${String(diagnostic.port)} and the app answered ${String(diagnostic.status)} — the problem is in the app, not the proxy.`
        : null;
    case "refused":
      return `Nothing is listening on port ${String(diagnostic.port)} in the machine. Start the server there, then reload the preview.`;
    case "timed-out":
      return `Port ${String(diagnostic.port)} accepted the connection but never answered, so it may still be starting.`;
    case "unreachable":
      return `The machine is not running, so port ${String(diagnostic.port)} cannot be reached from this browser. Start the Linux machine and reload.`;
    case "not-attempted":
      // The one case where replying would be a guess: the request was refused before the proxy tried.
      return diagnostic.errorCode === null
        ? null
        : `The request was refused before reaching port ${String(diagnostic.port)} (${redact(diagnostic.errorCode)}).`;
  }
}

/** The report as one copyable block, for a bug report or a debug popover. */
export function formatGatewayDiagnostic(diagnostic: GatewayDiagnostic): string {
  const report = describeGatewayDiagnostic(diagnostic);
  const head = `GET proxy → port ${String(diagnostic.port)}`;
  return report.verdict === null
    ? [head, ...report.lines].join("\n")
    : [head, ...report.lines, "", report.verdict].join("\n");
}
