/**
 * The HTTP probe discovery uses to tell "a web server" from "some TCP listener" (PRD 07 §4.5,
 * §11.1 step 3: "verify the port is accepting connections").
 *
 * One `HEAD /` over `guestConnect`, with the gateway's own HTTP client (`guestHttpRequest`):
 *
 * - a status line comes back (any status: 200, 404, 405 are all "a web server") → reachable,
 *   protocol `http`;
 * - `ECONNREFUSED` → not reachable (the socket is listed but not accepting yet, or it just went);
 * - the answer was not HTTP (a database, an SSH server, Redis all answer `HEAD /` with their own
 *   bytes) → reachable, protocol `unknown`, so it is listed but never offered as a preview;
 * - anything else — including a timeout — is thrown, and discovery counts a failed probe and
 *   tries again on the next poll. A timeout is deliberately *not* "unknown": a dev server
 *   compiling its first request (Next, Vite cold start) answers late, and labelling it "not
 *   HTTP" for good would hide the very server the user is waiting for.
 *
 * `HEAD` rather than `GET`: a probe must not run a page's server-side work every few seconds,
 * and `HEAD` has no body to drain.
 */

import type { GuestConnect } from "../env/guest-connect";
import { GatewayError, toGatewayError } from "../gateway/errors";
import { guestHttpRequest } from "../gateway/http";
import type { PortProbe } from "./discovery";

export interface HttpProbeOptions {
  /**
   * The share of discovery's probe budget given to the HTTP exchange, so the probe's own
   * timeout (a typed error) fires before discovery's (a generic one). Default 0.8.
   */
  headShare?: number;
}

export function createHttpProbe(connect: GuestConnect, options: HttpProbeOptions = {}): PortProbe {
  const share = options.headShare ?? 0.8;
  return async (port, { timeoutMs, signal }) => {
    try {
      const response = await guestHttpRequest(
        connect,
        { port, method: "HEAD", target: "/", headers: [["user-agent", "larpable-port-probe"]] },
        { signal, limits: { headTimeoutMs: Math.max(250, Math.floor(timeoutMs * share)) } },
      );
      void response.body?.cancel().catch(() => undefined);
      const statusText = response.statusText.length > 0 ? ` ${response.statusText}` : "";
      return { reachable: true, statusLine: `HTTP/1.1 ${String(response.status)}${statusText}`, protocol: "http" };
    } catch (error) {
      const failure = error instanceof GatewayError ? error : toGatewayError(error);
      switch (failure.code) {
        case "connection-refused":
          return { reachable: false };
        case "upgrade-not-supported":
          // A server that answered `HEAD /` with 101 is still an HTTP server.
          return { reachable: true, statusLine: "HTTP/1.1 101 Switching Protocols", protocol: "http" };
        case "malformed-response":
        case "connection-closed":
          return { reachable: true, statusLine: null, protocol: "unknown" };
        default:
          throw failure;
      }
    }
  };
}
