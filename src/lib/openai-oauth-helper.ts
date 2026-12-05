/**
 * The dev server's half of the OpenAI sign-in: it runs the loopback listener the callback needs.
 *
 * ## Why the page tells the helper the `state`, and not the other way round
 *
 * The PKCE verifier must never leave the page that will exchange the code — that is the entire
 * security argument for a loopback listener being briefly open. A helper that *generated* the
 * `state` would also have to generate the verifier, or the page would have to be handed one, so
 * the sequence is inverted deliberately:
 *
 * 1. the page builds the authorization URL, the `state` and the verifier itself, and stores the
 *    verifier in its own storage (`src/llm/openai-signin.ts`);
 * 2. the page `POST`s `{state, authorizationUrl}` to `/__openai_oauth/start`;
 * 3. the helper binds `127.0.0.1:1455` and answers **only after the socket is listening**, so a
 *    window opened from that response cannot race a port that is not up;
 * 4. the page opens the URL and polls `http://127.0.0.1:1455/result?state=…`;
 * 5. the helper accepts exactly one callback carrying that `state` and stops listening.
 *
 * The helper therefore holds two things, and neither is a secret: a `state` it compares, and a
 * code that is worthless without the verifier it was never given.
 *
 * ## Why a Vite plugin rather than only a script
 *
 * `bun run dev` is what a developer runs, and a feature that needs a second terminal is a
 * feature that reports "unavailable" to everyone who did not read the docs. The standalone
 * script (`scripts/openai-oauth-login.ts`) exists for `bun run preview` and for a page that is
 * not served by a dev server at all.
 *
 * This file is loaded only by `vite.config.ts` (Node), never by the browser bundle.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";

import { startLoginRelay, type RunningRelay } from "./openai-oauth-relay";
import { DEFAULT_ALLOWED_ORIGINS, isAllowedOrigin } from "./openai-oauth-relay";

/** The plugin's two routes, exported so a test and the docs name one string. */
export const OPENAI_OAUTH_START_PATH = "/__openai_oauth/start";
export const OPENAI_OAUTH_STATUS_PATH = "/__openai_oauth/status";

function readBody(request: IncomingMessage, limit = 8 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

/** The RFC 7636 §4.1 verifier alphabet — the only shape a `state` is accepted in here. */
const STATE_PATTERN = /^[A-Za-z0-9\-._~]{16,256}$/;

/**
 * The dev-server plugin.
 *
 * It refuses any request whose `Origin` is not a loopback dev origin. These routes change which
 * `state` a sign-in listener is comparing against — and a page the developer merely *visits*
 * could otherwise prime it, which is the same class of mistake as a dev server bound to
 * `0.0.0.0` (`src/lib/dev-server.ts` records that incident).
 */
export function openAIOAuthHelperPlugin(): Plugin {
  /** One listener at a time: a second attempt replaces the first, whose state is now dead. */
  let relay: RunningRelay | null = null;

  return {
    name: "larpable:openai-oauth-helper",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = (request.url ?? "").split("?")[0] ?? "";
        if (pathname !== OPENAI_OAUTH_START_PATH && pathname !== OPENAI_OAUTH_STATUS_PATH) {
          next();
          return;
        }
        void (async () => {
          const origin = request.headers.origin ?? null;
          if (!isAllowedOrigin(origin, DEFAULT_ALLOWED_ORIGINS)) {
            json(response, 403, { error: "This origin may not start an OpenAI sign-in." });
            return;
          }
          if (pathname === OPENAI_OAUTH_STATUS_PATH) {
            json(response, 200, { helper: "larpable-openai-oauth", running: relay !== null });
            return;
          }
          if ((request.method ?? "GET") !== "POST") {
            json(response, 405, { error: "Use POST to start a sign-in." });
            return;
          }
          const body = await readBody(request);
          let state = "";
          try {
            const parsed = JSON.parse(body) as { state?: unknown };
            state = typeof parsed.state === "string" ? parsed.state : "";
          } catch {
            state = "";
          }
          if (!STATE_PATTERN.test(state)) {
            json(response, 400, { error: "A sign-in needs the state the page generated." });
            return;
          }
          // A new attempt always replaces the listener: the old one is comparing against a
          // state the page has already forgotten, and the port must be free for the new flow.
          relay?.close();
          relay = null;
          try {
            relay = await startLoginRelay({ state });
            json(response, 200, { listening: true, port: relay.port });
          } catch (cause) {
            json(response, 503, {
              error: cause instanceof Error ? cause.message : String(cause),
            });
          }
        })().catch((cause: unknown) => {
          json(response, 500, { error: cause instanceof Error ? cause.message : String(cause) });
        });
      });
    },
    buildEnd() {
      relay?.close();
      relay = null;
    },
  };
}
