/**
 * `/api/openai-codex`: the same-origin path that lets a signed-in ChatGPT account reach
 * OpenAI's Codex-backed inference from *this* app's origin.
 *
 * It exists for one measured reason. Probed from this machine:
 *
 *     OPTIONS chatgpt.com/backend-api/codex/responses  Origin: http://localhost:5173        → 200, ACAO echoed
 *     OPTIONS chatgpt.com/backend-api/codex/responses  Origin: https://larpable.netlify.app → 400, no ACAO
 *     OPTIONS chatgpt.com/backend-api/codex/responses  Origin: https://evil.example.com     → 400, no ACAO
 *
 * The origin is reflected only for some origins. Development on `localhost:5173` happens to be
 * one; a deployment on any other origin is not. So the browser calls its own origin and this
 * path forwards — and development takes the same path, so the code that ships is the code that
 * was exercised.
 *
 * **Unlike `/api/openrouter`, there is no deployment secret here.** The bearer and the
 * `chatgpt-account-id` header are the user's own, sent by their browser. The proxy adds
 * nothing to the credential and must never record it. Its whole job is:
 *
 * 1. **Put the request on an origin OpenAI accepts** (the CORS problem above).
 * 2. **Serve an allow-list, not a wildcard.** A proxy that forwards `…/anything` to
 *    `chatgpt.com` would let any page on this origin drive any backend path with a token it
 *    supplies. Three paths only: `/responses`, `/models`, `/oauth/token`.
 * 3. **Pass the stream through untouched.** The provider reads SSE and streams text into the
 *    UI as it arrives; buffering here would turn a token stream into a long silence.
 * 4. **Never leak the credential into a log, an error body or a response header.**
 *
 * The design is deliberately parallel to `src/lib/openrouter-proxy.ts`, because two proxies
 * with two shapes is how one of them gets forgotten in `netlify.toml`.
 */

/** Where the browser calls. Same origin, so no CORS, and one path for dev and production. */
export const OPENAI_CODEX_PROXY_PATH = "/api/openai-codex";

/** The Codex-backed inference origin. The `/codex` segment is part of the path. */
export const OPENAI_CODEX_ORIGIN = "https://chatgpt.com/backend-api/codex";

/** The OAuth token endpoint, which the browser could call directly (it allows `*`) but does not. */
export const OPENAI_TOKEN_ORIGIN = "https://auth.openai.com";

/**
 * What the proxy will forward, and where each goes.
 *
 * `"/oauth/token"` is here despite `auth.openai.com` allowing `access-control-allow-origin: *`,
 * so that a browser which cannot reach it directly (an extension, a hardened profile, a
 * corporate network that allow-lists only the app's own origin) has exactly one route. It is
 * **not** a secret-adding proxy: the code and the PKCE verifier travel from the page, and the
 * verifier is what makes the code safe to forward anywhere.
 */
export const OPENAI_CODEX_ROUTES: Readonly<Record<string, { origin: string; path: string }>> = {
  "/responses": { origin: OPENAI_CODEX_ORIGIN, path: "/responses" },
  "/models": { origin: OPENAI_CODEX_ORIGIN, path: "/models" },
  "/oauth/token": { origin: OPENAI_TOKEN_ORIGIN, path: "/oauth/token" },
};

/**
 * Headers the browser's page is allowed to *send* through to the inference origin.
 *
 * An allow-list, because the browser sends a same-origin request here and would otherwise be
 * able to smuggle anything (a `cookie`, a `host`, an `x-forwarded-for`) into a request to
 * `chatgpt.com`. Everything not named is dropped rather than forward-ed, and the ones that
 * carry the credential are copied explicitly so their handling is visible in one place.
 */
export const FORWARDED_REQUEST_HEADERS: readonly string[] = [
  "authorization",
  "chatgpt-account-id",
  "content-type",
  "accept",
  "openai-beta",
  "originator",
  "session_id",
  "conversation_id",
  "user-agent",
];

/** Response headers worth passing back. The body is streamed, so this is small on purpose. */
export const FORWARDED_RESPONSE_HEADERS: readonly string[] = [
  "content-type",
  "openai-processing-ms",
  "x-request-id",
];

/** Resolve a browser path (`/api/openai-codex/responses`) to where it must be forwarded. */
export function upstreamFor(pathname: string): { origin: string; path: string } | null {
  const prefix = OPENAI_CODEX_PROXY_PATH;
  if (!pathname.startsWith(`${prefix}/`)) return null;
  const rest = pathname.slice(prefix.length);
  return OPENAI_CODEX_ROUTES[rest] ?? null;
}

/**
 * The request headers to forward, from a browser request.
 *
 * Written as a function over a `Headers`-like object so the test can assert the allow-list
 * without a server: a header outside {@link FORWARDED_REQUEST_HEADERS} must be absent from the
 * result, which is the property that keeps this from being an open relay for request headers.
 */
export function forwardedRequestHeaders(source: { get(name: string): string | null }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = source.get(name);
    if (value !== null && value.length > 0) out[name] = value;
  }
  return out;
}

/** A Vite `server.proxy` rule per route, so the dev server and production agree by construction. */
export function openAICodexProxyRules(): Record<string, { target: string; changeOrigin: boolean; secure: boolean; rewrite: (path: string) => string }> {
  const rules: Record<string, { target: string; changeOrigin: boolean; secure: boolean; rewrite: (path: string) => string }> = {};
  for (const [route, destination] of Object.entries(OPENAI_CODEX_ROUTES)) {
    rules[`${OPENAI_CODEX_PROXY_PATH}${route}`] = {
      target: destination.origin,
      // The upstream is a virtual host that routes on the `Host` header, so it must be the
      // upstream's own host and not `localhost:5173`.
      changeOrigin: true,
      secure: true,
      // Vite appends nothing when the rewrite returns the destination path unchanged; the
      // browser's query string (`?client_version=…`) is preserved by the proxy itself.
      rewrite: () => destination.path,
    };
  }
  return rules;
}

/** One line for the dev server's startup log. Says what is configured, never a token. */
export function describeOpenAICodexProxy(): string {
  return `[vite] ${OPENAI_CODEX_PROXY_PATH} → ${OPENAI_CODEX_ORIGIN} (${Object.keys(OPENAI_CODEX_ROUTES).join(", ")}); credentials come from the browser, nothing is added server-side`;
}
