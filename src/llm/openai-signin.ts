/**
 * The sign-in and refresh operations: the half of OpenAI account support that touches the
 * network and this browser's storage.
 *
 * `src/llm/openai-oauth.ts` is pure (URLs, claims, taxonomies) and `src/llm/openai-codex.ts` is
 * the transport that spends a token. This module is the small piece in between, and it is
 * separate for one reason: **it is the only place that writes the session**, so "who can change
 * the credential" has one answer.
 *
 * ## Sign-in, end to end
 *
 * ```
 * page                         helper (:1455, loopback)          auth.openai.com
 *  │  buildAuthorizationRequest
 *  │  savePendingLogin (state + verifier)
 *  ├── open the authorize URL ─────────────────────────────────────▶  (human signs in)
 *  │                                 ◀── GET /auth/callback?code&state ─┘
 *  │  poll GET /result?state=…  ◀──┘
 *  ├── POST /api/openai-codex/oauth/token (code + verifier) ───────────────────────▶
 *  │  ◀──────────────────────────── {access_token, id_token, refresh_token} ────────
 *  │  sessionFromTokenResponse → saveOpenAISession
 * ```
 *
 * The verifier never leaves this module's caller. The helper only ever holds the `state` and
 * the code, and the code is useless without the verifier — which is the whole point of PKCE and
 * the reason a loopback listener being briefly open is acceptable.
 */

import { HELPER_RESULT_PATH } from "@/lib/openai-oauth-relay";
import { chooseCallbackStrategy, type CallbackStrategy, type LocationLike } from "@/lib/openai-oauth-protocol";
import {
  OPENAI_PENDING_LOGIN_KEY,
  OPENAI_TOKEN_PROXY_PATH,
  buildAuthorizationRequest,
  codeExchangeBody,
  interpretCodeExchange,
  interpretRefresh,
  parseCallback,
  refreshBody,
  sessionFromTokenResponse,
  type OpenAISession,
  type RefreshOutcome,
} from "@/llm/openai-oauth";
import {
  browserSessionStore,
  clearOpenAISession,
  clearPendingLogin,
  loadPendingLogin,
  loadOpenAISession,
  saveOpenAISession,
  savePendingLogin,
  type SessionStore,
} from "@/llm/openai-session";

/** How often the page asks the helper whether the callback has arrived. */
export const POLL_INTERVAL_MS = 700;

/** The dev server's route that starts the loopback listener. Mirrors `src/lib/openai-oauth-helper.ts`. */
export const HELPER_START_PATH = "/__openai_oauth/start";

export interface SignInDeps {
  fetch?: typeof fetch;
  store?: SessionStore | null;
  /** Injected for tests: the URL to open. Defaults to `window.open` in a popup. */
  openWindow?: (url: string) => void;
  now?: () => number;
  signal?: AbortSignal;
  /** The helper's origin, for tests that bind an ephemeral port. */
  helperOrigin?: string;
  /** Where the listener is registered. Same origin as the page by default (the dev server). */
  startUrl?: string;
  /** Where this page is served, for `chooseCallbackStrategy`. Defaults to `window.location`. */
  location?: LocationLike | null;
  /** Injected in tests to force one strategy. */
  strategy?: CallbackStrategy;
  random?: (array: Uint8Array) => Uint8Array;
  /** How long to wait for the callback before giving up. */
  timeoutMs?: number;
}

export type SignInResult =
  | { kind: "signed-in"; session: OpenAISession }
  /**
   * The page itself will receive the callback, so the flow continues after a navigation rather
   * than here. The panel should say so instead of showing a spinner that will never resolve.
   */
  | { kind: "redirecting"; state: string }
  | { kind: "unavailable"; message: string }
  | { kind: "cancelled"; message: string }
  | { kind: "failed"; message: string };

/**
 * Start a sign-in and wait for it to finish.
 *
 * Order matters and is the reason this is one function: the listener must be up **before** the
 * window opens (or the callback arrives at a closed port), and the verifier must be stored
 * **before** the window opens (or a browser that discards page state on the way out loses it).
 * Both are therefore done first.
 *
 * A second concurrent attempt is refused rather than overwriting the first one's verifier: two
 * flows sharing one storage slot produce a code that fails to exchange, which is an opaque error
 * where a clear one is available.
 */
export async function signInWithOpenAI(deps: SignInDeps = {}): Promise<SignInResult> {
  // `store` absent means "the browser's own storage"; the session module owns that default, so
  // a test passes a fake and production passes nothing rather than this file guessing.
  const store = deps.store === undefined ? browserSessionStore() : deps.store;
  const now = deps.now ?? Date.now;
  const fetcher = deps.fetch ?? (typeof fetch === "function" ? fetch : undefined);
  if (fetcher === undefined) return { kind: "failed", message: "This environment cannot make HTTP requests." };

  if (loadPendingLogin(store, now()) !== null) {
    return {
      kind: "failed",
      message:
        "A sign-in is already in progress. Finish it in the window that opened, or wait for it to expire, then try again.",
    };
  }

  const strategy = deps.strategy ?? chooseCallbackStrategy(deps.location ?? null);
  if (strategy.kind === "unsupported") return { kind: "unavailable", message: strategy.reason };

  const authorization = await buildAuthorizationRequest({
    redirectUri: strategy.redirectUri,
    ...(deps.random === undefined ? {} : { random: deps.random }),
  });
  savePendingLogin(
    { state: authorization.state, codeVerifier: authorization.codeVerifier, redirectUri: strategy.redirectUri },
    store,
    now(),
  );

  try {
    if (strategy.kind === "same-origin") {
      // The page itself will receive the callback, so there is nothing to poll and nothing to
      // keep alive: open the window and let the app's own route finish it
      // (`src/ui/openai-callback.ts`). The pending record is the handoff.
      (deps.openWindow ?? defaultOpenWindow)(authorization.url);
      return { kind: "redirecting", state: authorization.state };
    }

    const listening = await registerListener({
      fetch: fetcher,
      state: authorization.state,
      startUrl: deps.startUrl ?? HELPER_START_PATH,
    });
    if (!listening.ok) {
      // The helper is not running, and the window must not open: a sign-in that completes and
      // lands nowhere reads as a broken app.
      clearPendingLogin(store);
      return { kind: "unavailable", message: listening.message };
    }

    (deps.openWindow ?? defaultOpenWindow)(authorization.url);

    const callback = await pollForCallback({
      state: authorization.state,
      helperOrigin: strategy.helperOrigin,
      deadline: now() + (deps.timeoutMs ?? 10 * 60_000),
      now,
      fetch: fetcher,
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    });
    if (callback.error !== undefined) {
      return {
        kind: "failed",
        message: callback.errorDescription ?? `OpenAI reported "${callback.error}", so the sign-in did not complete.`,
      };
    }
    if (callback.code === undefined) {
      return { kind: "failed", message: "The sign-in callback carried no code, so there was nothing to exchange." };
    }
    return await exchangeAuthorizationCode({
      code: callback.code,
      codeVerifier: authorization.codeVerifier,
      store,
      now,
      fetch: fetcher,
    });
  } catch (cause) {
    if (deps.signal?.aborted === true) return { kind: "cancelled", message: "The sign-in was cancelled." };
    return { kind: "failed", message: cause instanceof Error ? cause.message : String(cause) };
  } finally {
    // Every exit path except the same-origin handoff, which *needs* the verifier to survive the
    // navigation: that one returns above, before this runs.
    if (strategy.kind !== "same-origin") clearPendingLogin(store);
  }
}

/**
 * Ask the helper to open its listener, and wait until it says the socket is bound.
 *
 * The response is the readiness signal. Opening the window on a "request accepted" would race the
 * bind, and the failure would be a callback delivered to nothing — silent, and impossible to
 * distinguish from a user who gave up.
 */
async function registerListener(input: {
  fetch: typeof fetch;
  state: string;
  startUrl: string;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  let response: Response;
  try {
    response = await input.fetch(input.startUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: input.state }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, message: helperUnavailableMessage() };
  }
  if (response.ok) return { ok: true };
  const body: unknown = await response.json().catch(() => null);
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const error = typeof record.error === "string" && record.error.length > 0 ? record.error : "";
  if (response.status === 403) {
    return {
      ok: false,
      message:
        "This page's origin is not allowed to start a local OpenAI sign-in. Open Larpable at http://localhost:5173 (the dev server) and try again.",
    };
  }
  return { ok: false, message: error.length > 0 ? `${error} ${helperUnavailableMessage()}` : helperUnavailableMessage() };
}

/**
 * The sentence for "no helper".
 *
 * Names the command, because the user cannot guess it, and says what still works, because
 * "sign-in failed" would read as the whole product being broken.
 */
export function helperUnavailableMessage(): string {
  return (
    "The local sign-in helper is not answering on 127.0.0.1:1455, so the OpenAI sign-in cannot be finished. " +
    "Run `bun run dev` in the Larpable checkout (the dev server starts it), or `bun scripts/openai-oauth-login.ts` in another terminal, then try again. " +
    "The Default provider needs no account."
  );
}

function defaultOpenWindow(url: string): void {
  const opened = typeof window === "undefined" ? null : window.open(url, "larpable-openai-oauth", "popup,width=520,height=720");
  if (opened === null && typeof window !== "undefined") {
    // A blocked popup is not fatal: the helper's page and the callback still work if the user
    // opens the URL themselves, so the flow falls through to the poll rather than failing.
    window.open(url, "_blank");
  }
}

interface PollInput {
  state: string;
  helperOrigin: string;
  deadline: number;
  now: () => number;
  fetch: typeof fetch;
  signal?: AbortSignal;
}

/**
 * Ask the helper for the callback until it has one, the deadline passes, or the caller aborts.
 *
 * A helper that stops answering mid-flow is *not* treated as "unavailable": the listener closes
 * itself the moment the callback arrives, so a refused connection after a successful callback is
 * the normal end of the flow, not a failure.
 */
async function pollForCallback(input: PollInput): Promise<{ state: string; code?: string; error?: string; errorDescription?: string }> {
  const fetcher = input.fetch;
  while (input.now() < input.deadline) {
    if (input.signal?.aborted === true) throw new Error("The sign-in was cancelled.");
    let response: Response;
    try {
      response = await fetcher(`${input.helperOrigin}${HELPER_RESULT_PATH}?state=${encodeURIComponent(input.state)}`, {
        method: "GET",
        mode: "cors",
        signal: AbortSignal.timeout(2000),
      });
    } catch {
      // Not listening any more. One more attempt after a short pause, then give up: the listener
      // closes on delivery, so this is reached when the flow ended without reaching us.
      await sleep(POLL_INTERVAL_MS * 2);
      continue;
    }
    if (!response.ok) {
      await sleep(POLL_INTERVAL_MS);
      continue;
    }
    const body: unknown = await response.json().catch(() => null);
    if (typeof body !== "object" || body === null) {
      await sleep(POLL_INTERVAL_MS);
      continue;
    }
    const record = body as Record<string, unknown>;
    if (record.done !== true) {
      await sleep(POLL_INTERVAL_MS);
      continue;
    }
    const parsed = parseCallback(mapRelayBody(record));
    if (parsed === null) throw new Error("The sign-in helper answered with a result this page could not read.");
    return parsed;
  }
  throw new Error("The sign-in timed out before the OpenAI callback arrived. Try again.");
}

/** The helper's JSON uses snake_case for `error_description`; `parseCallback` accepts both. */
function mapRelayBody(record: Record<string, unknown>): Record<string, unknown> {
  return {
    state: record.state,
    ...(record.code === undefined ? {} : { code: record.code }),
    ...(record.error === undefined ? {} : { error: record.error }),
    ...(record.error_description === undefined ? {} : { error_description: record.error_description }),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Exchange a code for a session and store it.
 *
 * The token request goes to the app's own `/api/openai-codex/oauth/token` rather than to
 * `auth.openai.com` directly. That endpoint does allow `*`, so a direct call would work, but one
 * route for development and production is worth more than one saved hop — and a deployment
 * behind a network that allow-lists only its own origin still works.
 */
export async function exchangeAuthorizationCode(input: {
  code: string;
  /** Absent for the same-origin flow, where the code is bound by `state` and the stored verifier. */
  codeVerifier?: string;
  fetch?: typeof fetch;
  store?: SessionStore | null;
  now?: () => number;
}): Promise<SignInResult> {
  const fetcher = input.fetch ?? (typeof fetch === "function" ? fetch : undefined);
  if (fetcher === undefined) return { kind: "failed", message: "This environment cannot make HTTP requests." };
  let response: Response;
  try {
    response = await fetcher(OPENAI_TOKEN_PROXY_PATH, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: codeExchangeBody(input.code, input.codeVerifier ?? "").toString(),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (cause) {
    return { kind: "failed", message: `The sign-in could not be completed (${cause instanceof Error ? cause.message : String(cause)}).` };
  }
  const body: unknown = await response.json().catch(() => null);
  const verdict = interpretCodeExchange(response.status, body);
  if (!verdict.ok) return { kind: "failed", message: verdict.message };
  let session: OpenAISession;
  try {
    session = sessionFromTokenResponse(body as Parameters<typeof sessionFromTokenResponse>[0], input.now?.() ?? Date.now());
  } catch (cause) {
    return { kind: "failed", message: cause instanceof Error ? cause.message : String(cause) };
  }
  saveOpenAISession(session, input.store ?? browserSessionStore());
  return { kind: "signed-in", session };
}

/**
 * Refresh a session, store the result when it worked, and report what happened.
 *
 * The taxonomy is decided by `interpretRefresh` (pure, tested); this function only does the I/O
 * and the storage. On `reauthenticate` the session is cleared here rather than by every caller,
 * so a dead refresh token cannot survive in one code path that forgot.
 */
export async function refreshOpenAISession(
  previous: OpenAISession,
  store: SessionStore | null,
  deps: { fetch?: typeof fetch; now?: () => number } = {},
): Promise<RefreshOutcome> {
  const fetcher = deps.fetch ?? (typeof fetch === "function" ? fetch : undefined);
  if (fetcher === undefined) return { kind: "retry", reason: "This environment cannot make HTTP requests." };
  if (previous.refreshToken.length === 0) {
    clearOpenAISession(store);
    return { kind: "reauthenticate", reason: "The session has no refresh token, so it cannot be renewed." };
  }
  let response: Response;
  try {
    response = await fetcher(OPENAI_TOKEN_PROXY_PATH, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: refreshBody(previous.refreshToken).toString(),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (cause) {
    return { kind: "retry", reason: cause instanceof Error ? cause.message : String(cause) };
  }
  const body: unknown = await response.json().catch(() => null);
  const outcome = interpretRefresh({
    status: response.status,
    body,
    previous,
    ...(deps.now === undefined ? {} : { now: deps.now() }),
  });
  if (outcome.kind === "refreshed") saveOpenAISession(outcome.session, store);
  if (outcome.kind === "reauthenticate") clearOpenAISession(store);
  return outcome;
}

/**
 * Sign out: forget the session locally.
 *
 * The refresh token is **not** revoked server-side, and that is stated rather than silent: the
 * revoke endpoint exists (`/oauth/revoke`) but using it would send a token to `auth.openai.com`
 * during a sign-out, and a failure there would leave the user signed in locally after being
 * told they were signed out. Deleting the only copy is the honest, verifiable action; the
 * sentence in the UI says the session ended *in this browser*.
 */
export function signOutOfOpenAI(store: SessionStore | null = browserSessionStore()): void {
  clearOpenAISession(store);
  clearPendingLogin(store);
}

/** Re-exported so the panel can show where a session is kept without importing two modules. */
export { OPENAI_PENDING_LOGIN_KEY, loadOpenAISession, loadPendingLogin };
