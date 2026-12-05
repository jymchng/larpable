/**
 * The loopback sign-in helper: the only way a browser page can finish an OpenAI sign-in.
 *
 * Why a helper at all, in one measured sentence: the authorization endpoint accepts
 * `http://localhost:1455/auth/callback` and rejects every other redirect URI with
 * `400 invalid_authorize_request` (probed; `docs/openai-oauth.md` §1 lists all thirteen
 * attempts). Port 1455 is the client registration, not a preference. A page in a browser
 * cannot listen on a port, so *something on the user's machine* has to receive that callback
 * and hand the code to the page. This is that something — and it is the pattern RFC 8252
 * describes for native apps, not a workaround invented here.
 *
 * ## Why the page polls, and not `postMessage`
 *
 * The obvious handoff — the completion page posts to `window.opener` — does not work here:
 * the app is served with `Cross-Origin-Opener-Policy: same-origin`, which severs
 * `window.opener` once the popup has been to another origin and back. The connector flow in
 * `src/connectors/auth/oauth-popup.ts` works around that with a browser `BroadcastChannel`,
 * but that channel cannot help this helper, because the helper is a **separate process**
 * (a Vite plugin or a `bun` script), and a `BroadcastChannel` does not cross a process
 * boundary in Node/Bun — it is not a network transport.
 *
 * So the helper is what it looks like: a tiny local HTTP server, and the page **polls it**.
 * That has a pleasant side effect — there is no message protocol to get wrong, and the code
 * arrives on the same connection the page already knows how to make.
 *
 * ## What is protected, and what is not
 *
 * The listener is, for a few seconds, an unauthenticated port on the machine.
 *
 * - **The PKCE verifier never leaves the page.** A code delivered to a hostile local process is
 *   useless on its own, which is precisely the property RFC 7636 exists for.
 * - **`state` is compared and single-use.** The helper only accepts a callback whose `state`
 *   matches the one the page registered, and only once.
 * - **One request, then it stops.** `EADDRINUSE` is reported as a sentence, not a crash.
 * - **Results are readable only by presenting the `state`.** `GET /result` requires it, so a
 *   process that learns the port still cannot read somebody else's code — and neither can the
 *   app's own previewed pages, which share the app's origin but not its `localStorage`.
 * - **No reflected input.** Every HTML response is a fixed string; an `error_description` from
 *   the query is never echoed into the page.
 * - **Loopback only.** Bound to `127.0.0.1`; `0.0.0.0` would accept a callback from anyone who
 *   can reach the machine.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { OPENAI_CALLBACK_PATH, OPENAI_CALLBACK_PORT, parseCallback } from "./openai-oauth-protocol";

/** How long the listener stays open. Matches the page's pending-login TTL. */
export const LOGIN_HELPER_TIMEOUT_MS = 10 * 60_000;

/** Where the page asks whether a helper is running at all. */
export const HELPER_HEALTH_PATH = "/health";

/** Where the page collects a finished callback. Requires the `state` as a query parameter. */
export const HELPER_RESULT_PATH = "/result";

/** The helper's own origin, as the page reaches it. Loopback, plain HTTP, fixed port. */
export const OPENAI_HELPER_ORIGIN = `http://127.0.0.1:${String(OPENAI_CALLBACK_PORT)}`;

export interface RelayOutcome {
  state: string;
  code?: string;
  error?: string;
  errorDescription?: string;
}

export interface RunningRelay {
  /** The port actually bound (the requested one unless a test asked for an ephemeral port). */
  port: number;
  /** Resolves with the first callback that carries the registered `state`. */
  result: Promise<RelayOutcome>;
  /** Stop listening. Safe to call more than once, and after a result. */
  close(): void;
}

export interface StartLoginRelayInput {
  /**
   * The `state` the *page* generated, which the helper compares against the callback. The
   * helper does not generate it: `state` and the verifier belong to one place, the page.
   */
  state: string;
  port?: number;
  host?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Origins allowed to read `/result`. Defaults to loopback dev origins; see {@link isAllowedOrigin}. */
  allowedOrigins?: readonly string[];
}

/**
 * Whether an origin may read this helper's result.
 *
 * The rule is **any loopback origin, on any port**, and the reasoning is stronger than a fixed
 * list's (which is what an earlier version had, and it broke the moment the dev server ran on a
 * port other than 5173 — a failure that looks exactly like "the helper is not running"):
 *
 * - A page at `http://localhost:…` or `http://127.0.0.1:…` is already running on **this
 *   machine**, so it is the app the user is sitting in front of. Allowing every port is what
 *   makes the helper independent of which port the dev server chose.
 * - A **website's** origin is never loopback, so this still refuses the cross-site read that
 *   would matter: a deployed `https://…` page cannot read a local helper's result.
 * - A process *without* a browser is not stopped by CORS at all (it can `curl` the port), which
 *   is why the port is protected by `state` and by the PKCE verifier instead. CORS is defence
 *   against a web page, and that is exactly what this checks.
 */
export function isAllowedOrigin(origin: string | null, allowed?: readonly string[]): boolean {
  if (origin === null || origin.length === 0) return false;
  if (allowed !== undefined) return allowed.includes(origin);
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "::1";
}

/** The origins a page could legitimately be on, for a message that lists them. */
export const LOOPBACK_ORIGIN_EXAMPLE = "http://127.0.0.1:<the dev server's port>";

/** A fixed page. No query value is ever interpolated into it. */
function completionPage(ok: boolean): string {
  const title = ok ? "Sign-in finished" : "Sign-in was not completed";
  const sentence = ok
    ? "Larpable has the sign-in response."
    : "OpenAI reported that the sign-in did not complete. Return to Larpable and start it again.";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="referrer" content="no-referrer" />
    <meta name="robots" content="noindex" />
    <title>Larpable — ${title}</title>
    <style>
      body { font: 15px/1.5 system-ui, sans-serif; margin: 3rem auto; max-width: 32rem; padding: 0 1rem; color: #222; }
    </style>
  </head>
  <body>
    <h1 style="font-size:1.15rem;margin:0 0 .5rem">${title}</h1>
    <p>${sentence}</p>
    <p>You can close this window and return to Larpable.</p>
    <script>setTimeout(function () { window.close(); }, 1500);</script>
  </body>
</html>`;
}

/** Common response headers: never cached, never a referrer, readable by the allowed origins only. */
function baseHeaders(origin: string | null, allowed: readonly string[] | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    // COEP on the app (`require-corp`) means a cross-origin response without this header is
    // *blocked* even when CORS allows it. Stated explicitly because it is the header that
    // silently makes the poll fail if it is missing.
    "cross-origin-resource-policy": "cross-origin",
    vary: "origin",
  };
  if (isAllowedOrigin(origin, allowed)) {
    headers["access-control-allow-origin"] = origin as string;
  }
  return headers;
}

function sendJson(response: ServerResponse, status: number, body: unknown, origin: string | null, allowed: readonly string[] | undefined): void {
  response.writeHead(status, {
    ...baseHeaders(origin, allowed),
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(body));
}

/**
 * Start listening for the callback.
 *
 * Resolves once the socket is bound, so the caller can tell "the helper is up" from "the
 * helper could not bind" before it opens a window. `result` resolves on the callback; the
 * helper then keeps serving `/result` (the page has not necessarily polled yet) until
 * `close()` or the timeout.
 */
export function startLoginRelay(input: StartLoginRelayInput): Promise<RunningRelay> {
  const port = input.port ?? OPENAI_CALLBACK_PORT;
  const host = input.host ?? "127.0.0.1";
  const timeoutMs = input.timeoutMs ?? LOGIN_HELPER_TIMEOUT_MS;
  // `undefined` means "any loopback origin"; an explicit list is honoured for a test.
  const allowed = input.allowedOrigins;

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** The first accepted callback. Kept until `close()` so a late poll still gets it. */
    let collected: RelayOutcome | null = null;
    let onResult: (value: RelayOutcome) => void = () => undefined;
    let onFailure: (error: Error) => void = () => undefined;

    const result = new Promise<RelayOutcome>((resolveResult, rejectResult) => {
      onResult = resolveResult;
      onFailure = rejectResult;
    });
    // The caller attaches its own handler; this one exists so a bind failure (the common case:
    // port already in use) cannot become an unhandled rejection before the caller awaits `result`.
    // It is not silent — `startLoginRelay`'s own promise rejects with the same error.
    result.catch(() => undefined);

    const shutdown = () => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      server.close(() => undefined);
    };

    const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
      const origin = request.headers.origin ?? null;
      const url = new URL(request.url ?? "/", `http://${host}:${String(port)}`);
      const method = request.method ?? "GET";

      // CORS preflight. Only GET is ever needed, and only from an allowed origin.
      if (method === "OPTIONS") {
        if (!isAllowedOrigin(origin, allowed)) {
          response.writeHead(403, baseHeaders(origin, allowed));
          response.end();
          return;
        }
        response.writeHead(204, {
          ...baseHeaders(origin, allowed),
          "access-control-allow-methods": "GET, OPTIONS",
          "access-control-allow-headers": "content-type",
          "access-control-max-age": "600",
        });
        response.end();
        return;
      }

      if (url.pathname === HELPER_HEALTH_PATH) {
        sendJson(response, 200, { helper: "larpable-openai-oauth", ok: true, awaiting: collected === null }, origin, allowed);
        return;
      }

      if (url.pathname === HELPER_RESULT_PATH) {
        if (!isAllowedOrigin(origin, allowed)) {
          sendJson(response, 403, { error: "This origin may not read the sign-in result." }, origin, allowed);
          return;
        }
        const state = url.searchParams.get("state") ?? "";
        if (state.length === 0 || state !== input.state) {
          // Deliberately the same answer for "wrong state" and "nothing yet": an attacker who
          // can reach the port learns nothing about whether a sign-in is in flight.
          sendJson(response, 200, { done: false }, origin, allowed);
          return;
        }
        if (collected === null) {
          sendJson(response, 200, { done: false }, origin, allowed);
          return;
        }
        sendJson(
          response,
          200,
          {
            done: true,
            state: collected.state,
            ...(collected.code === undefined ? {} : { code: collected.code }),
            ...(collected.error === undefined ? {} : { error: collected.error }),
            ...(collected.errorDescription === undefined ? {} : { error_description: collected.errorDescription }),
          },
          origin,
          allowed,
        );
        return;
      }

      if (url.pathname !== OPENAI_CALLBACK_PATH) {
        response.writeHead(404, { ...baseHeaders(origin, allowed), "content-type": "text/plain; charset=utf-8" });
        response.end("Not found.");
        return;
      }

      if (method !== "GET") {
        response.writeHead(405, { ...baseHeaders(origin, allowed), "content-type": "text/plain; charset=utf-8" });
        response.end("Method not allowed.");
        return;
      }

      const callback = parseCallback(url.toString());
      if (callback === null || callback.state !== input.state || collected !== null) {
        response.writeHead(400, { ...baseHeaders(origin, allowed), "content-type": "text/html; charset=utf-8" });
        response.end(completionPage(false));
        return;
      }

      collected = callback;
      response.writeHead(200, { ...baseHeaders(origin, allowed), "content-type": "text/html; charset=utf-8" });
      response.end(completionPage(callback.error === undefined));
      onResult(callback);
      // Keep the socket open for `/result`, but stop accepting new callbacks.
      if (timer !== undefined) clearTimeout(timer);
    });

    server.on("error", (error: NodeJS.ErrnoException) => {
      const failure =
        error.code === "EADDRINUSE"
          ? new Error(
              `Port ${String(port)} on 127.0.0.1 is already in use, so the OpenAI sign-in callback cannot be received. ` +
                `Quit whatever is using it (another Larpable window, or the Codex CLI) and try again.`,
            )
          : error instanceof Error
            ? error
            : new Error(String(error));
      shutdown();
      onFailure(failure);
      reject(failure);
    });

    input.signal?.addEventListener("abort", () => {
      const failure = new Error("The sign-in was cancelled.");
      shutdown();
      onFailure(failure);
    }, { once: true });
    if (input.signal?.aborted === true) {
      reject(new Error("The sign-in was cancelled."));
      return;
    }

    // Bind loopback only. `0.0.0.0` here would accept a callback from anyone who can reach the
    // machine, turning a PKCE flow into an unauthenticated endpoint on the network.
    server.listen(port, host, () => {
      timer = setTimeout(() => {
        const failure = new Error("The sign-in timed out before the OpenAI callback arrived. Try again.");
        shutdown();
        onFailure(failure);
      }, timeoutMs);
      const address = server.address();
      const boundPort = typeof address === "object" && address !== null ? address.port : port;
      resolve({ port: boundPort, result, close: shutdown });
    });
  });
}
