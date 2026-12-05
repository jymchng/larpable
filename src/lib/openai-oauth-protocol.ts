/**
 * The parts of the OpenAI sign-in that both a Node process and a browser page must agree on.
 *
 * This file exists for a mechanical reason worth stating, because it constrains what may ever be
 * added to it: **`vite.config.ts` loads it through a module graph that Node resolves, not Vite.**
 * The dev-server plugin (`src/lib/openai-oauth-helper.ts` → `openai-oauth-relay.ts`) runs inside
 * the config process, where the `@/` alias does not exist and a browser-only import fails at load
 * time with `ERR_MODULE_NOT_FOUND`. That is a real failure this repository hit, so this file has
 * **no imports at all**, and `src/llm/openai-oauth.ts` re-exports from it.
 *
 * Everything below is a value the callback's two ends must not disagree about: the path, the
 * port, and where the callback lives.
 */

/**
 * The port the loopback helper listens on.
 *
 * **Not** the only port the authorization endpoint accepts — see {@link chooseCallbackStrategy}
 * and `docs/openai-oauth.md` §1. 1455 is what the Codex CLI uses and the one `localhost` was
 * observed to allow, so the *fallback* helper takes it; it is not a registration requirement.
 */
export const OPENAI_CALLBACK_PORT = 1455;

/** The path, which **is** an exact requirement: a trailing slash or another path both fail. */
export const OPENAI_CALLBACK_PATH = "/auth/callback";

/** The helper's redirect URI: `localhost`, the host a browser page may be served from. */
export const OPENAI_REDIRECT_URI = `http://localhost:${String(OPENAI_CALLBACK_PORT)}${OPENAI_CALLBACK_PATH}`;

/** Where the helper listens, as a page reaches it: same port, the literal loopback address. */
export const HELPER_ORIGIN = `http://127.0.0.1:${String(OPENAI_CALLBACK_PORT)}`;

/** The in-app route that receives the callback when the app itself is on loopback. */
export const APP_CALLBACK_PATH = "/auth/callback";

/** The most a callback field may be, so a hostile URL cannot become a large string. */
export const CALLBACK_FIELD_LIMIT = 4096;

export interface LocationLike {
  protocol: string;
  hostname: string;
  port: string;
}

/**
 * Which callback the page should ask OpenAI to redirect to.
 *
 * Measured (`docs/openai-oauth.md` §1), and the method matters more than the result: this
 * endpoint answers `400` to a *throttled* request exactly as it does to a bad one, so only an
 * observed `302` is evidence. With that rule:
 *
 * - on **`127.0.0.1` the port is free** (1455, 1457, 4173, 5173 and 38000 were each accepted), so
 *   the app's own origin can be the callback — no second process, no handoff;
 * - `localhost` was only observed accepted on 1455 and 1457, and a deployed origin cannot serve a
 *   loopback callback at all, so those fall back to the helper on `localhost:1455`.
 *
 * Returning a discriminated value rather than a bare URL is deliberate: the two paths behave
 * differently, and the UI should be able to say which one is in use instead of a developer
 * discovering it from a failed sign-in.
 */
export type CallbackStrategy =
  | { kind: "same-origin"; redirectUri: string; callbackPath: string }
  | { kind: "helper"; redirectUri: string; helperOrigin: string }
  | { kind: "unsupported"; reason: string };

export function isLoopbackName(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}

export function chooseCallbackStrategy(location: LocationLike | null): CallbackStrategy {
  if (location === null) {
    // No `location` means Node: assume the helper, which is what a script or a test can drive.
    return { kind: "helper", redirectUri: OPENAI_REDIRECT_URI, helperOrigin: HELPER_ORIGIN };
  }
  const port = location.port.length > 0 ? location.port : location.protocol === "https:" ? "443" : "80";

  if (location.hostname === "127.0.0.1" && location.protocol === "http:") {
    // The measured, port-flexible case: the app's own origin *is* the callback.
    return {
      kind: "same-origin",
      redirectUri: `http://127.0.0.1:${port}${APP_CALLBACK_PATH}`,
      callbackPath: APP_CALLBACK_PATH,
    };
  }
  if (isLoopbackName(location.hostname) || location.protocol === "https:") {
    // `localhost` (pinned ports) or a deployment (cannot serve a loopback callback but can run the
    // helper on the machine). Both use the helper; the sentence differs, so it is not silent.
    if (!isLoopbackName(location.hostname) && location.protocol !== "https:") {
      return {
        kind: "unsupported",
        reason:
          "Signing in with a ChatGPT account needs the page on 127.0.0.1, or a local helper on localhost:1455. Neither is the case here. The Default provider needs no account.",
      };
    }
    return { kind: "helper", redirectUri: OPENAI_REDIRECT_URI, helperOrigin: HELPER_ORIGIN };
  }
  return {
    kind: "unsupported",
    reason:
      "Signing in with a ChatGPT account needs the page on 127.0.0.1, or a local helper on localhost:1455. Neither is the case here. The Default provider needs no account.",
  };
}

/** The `state`/`code`/`error` a callback carries, from a query string or a channel message. */
export interface CallbackResult {
  state: string;
  code?: string;
  error?: string;
  errorDescription?: string;
}

function field(value: unknown, limit = CALLBACK_FIELD_LIMIT): string {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

/**
 * A callback from a URL or a message object, or null when it is not one.
 *
 * Both shapes are accepted because the code arrives either as the callback's own query string
 * (the same-origin strategy) or as the helper's JSON `GET /result` answer (the helper strategy).
 * A callback with no `state` is not a callback: `state` is the only thing tying a response to the
 * sign-in that asked for it, so both ends refuse one without it.
 */
export function parseCallback(input: unknown): CallbackResult | null {
  if (typeof input === "string") {
    let url: URL;
    try {
      url = new URL(input, "http://127.0.0.1");
    } catch {
      return null;
    }
    const state = field(url.searchParams.get("state"));
    if (state.length === 0) return null;
    const code = field(url.searchParams.get("code"));
    const error = field(url.searchParams.get("error"));
    const errorDescription = field(url.searchParams.get("error_description"));
    return {
      state,
      ...(code.length === 0 ? {} : { code }),
      ...(error.length === 0 ? {} : { error }),
      ...(errorDescription.length === 0 ? {} : { errorDescription }),
    };
  }
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  const state = field(record.state);
  if (state.length === 0) return null;
  const code = field(record.code);
  const error = field(record.error);
  // Both spellings: the helper's JSON uses `error_description`, a message object may use either.
  const errorDescription = field(record.error_description) || field(record.errorDescription);
  return {
    state,
    ...(code.length === 0 ? {} : { code }),
    ...(error.length === 0 ? {} : { error }),
    ...(errorDescription.length === 0 ? {} : { errorDescription }),
  };
}
