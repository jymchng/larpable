/**
 * The production half of `/api/openai-codex`: the same routes the dev server installs, as a
 * Netlify Function.
 *
 * `vite.config.ts` proxies these paths for `bun run dev` and `bun run preview`, which is all a
 * developer sees. A Netlify deploy is **static files** — there is no Vite server — so without
 * this function the path does not exist in production and the browser gets the host's own
 * 404. That is not hypothetical here: it is exactly what happened to `/api/openrouter`, where a
 * POST to the proxy path was answered by Netlify's `404 text/html` page and the app printed
 * that page as "the model could not be reached" (see `netlify/functions/openrouter.ts`, which
 * quotes the measurement). The SPA fallback only catches GET, so a chat request falls through.
 *
 * What this function is **not**: a secret-holding proxy. The bearer and `chatgpt-account-id`
 * are the user's own and arrive in the request. Nothing is added, nothing is logged. Its job is
 * §"1. put the request on an origin OpenAI accepts" of `src/lib/openai-codex-proxy.ts` plus an
 * allow-list.
 *
 * The route is wired in `netlify.toml` (`/api/openai-codex/*` → this function, `force = true`)
 * because a function that is deployed but unreachable is the bug this file exists to prevent.
 */

import {
  FORWARDED_REQUEST_HEADERS,
  FORWARDED_RESPONSE_HEADERS,
  OPENAI_CODEX_PROXY_PATH,
  upstreamFor,
} from "../../src/lib/openai-codex-proxy";

/** Where Netlify invokes this function, accepted because a rewrite may or may not have run. */
const FUNCTION_PREFIX = "/.netlify/functions/openai-codex";

/** The upstream route, resolving either the browser path or the already-rewritten one. */
export function resolveUpstream(pathname: string): { origin: string; path: string } | null {
  const direct = upstreamFor(pathname);
  if (direct !== null) return direct;
  if (pathname.startsWith(`${FUNCTION_PREFIX}/`)) {
    return upstreamFor(`${OPENAI_CODEX_PROXY_PATH}${pathname.slice(FUNCTION_PREFIX.length)}`);
  }
  return null;
}

/** An OpenAI-shaped error, so the app's own failure reader shows the sentence, not raw JSON. */
function failure(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: { message, type: "proxy_error" } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export default async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const upstream = resolveUpstream(url.pathname);
  if (upstream === null) {
    return failure(
      404,
      `${url.pathname} is not part of this proxy; it serves ${OPENAI_CODEX_PROXY_PATH}/responses, ` +
        `${OPENAI_CODEX_PROXY_PATH}/models and ${OPENAI_CODEX_PROXY_PATH}/oauth/token only.`,
    );
  }

  // The allow-list is applied here as well as in the browser: this function is reachable from
  // any page on the deployment, so it must not forward a header the list does not name.
  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null && value.length > 0) headers.set(name, value);
  }
  if (!headers.has("content-type")) headers.set("content-type", "application/json");

  const init: RequestInit = { method: request.method, headers };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.arrayBuffer();
  }

  let response: Response;
  try {
    response = await fetch(`${upstream.origin}${upstream.path}${url.search}`, init);
  } catch (cause) {
    return failure(502, `The proxy could not reach ${upstream.origin}: ${messageOf(cause)}`);
  }

  const out = new Headers();
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) out.set(name, value);
  }
  // A streamed answer must not be cached by the CDN, and a per-user response never should be.
  out.set("cache-control", "no-store");
  // `response.body` is passed through unbuffered so SSE chunks reach the browser as they arrive.
  return new Response(response.body, { status: response.status, headers: out });
}
