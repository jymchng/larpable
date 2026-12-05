/**
 * Signing in with an OpenAI account (the OAuth half), and keeping the session alive.
 *
 * This module is pure: it builds a URL, parses a response and decodes a JWT, and it never
 * touches `fetch`, `localStorage`, `window` or a clock it was not given. Everything that can
 * be reasoned about in a Node test is here; `src/ui/use-openai-account.ts` does the wiring and
 * `src/llm/openai-codex.ts` spends the token.
 *
 * The mechanism was measured, not guessed — `docs/openai-oauth.md` records every endpoint,
 * header, claim and status code quoted below, with how it was obtained. Four of those facts
 * shape this file:
 *
 * 1. **The client is Codex CLI's, and its registered redirect URI is the whole game.** The
 *    authorization endpoint accepts `http://localhost:1455/auth/callback` (or the same on
 *    `127.0.0.1`) and answers `400 invalid_authorize_request` to anything else. A page cannot
 *    listen on a port, so the callback is received by the loopback helper
 *    (`scripts/openai-oauth-login.ts`) and handed over the same-origin channel the connector
 *    flow already uses. That is also why there is no `client_secret`: a public client with
 *    PKCE is the only option, and the token endpoint's `access-control-allow-origin: *` means
 *    the exchange can happen here rather than on a server we would have to run.
 * 2. **Only the documented query parameters are sent.** The endpoint rejects unknown ones, so
 *    "harmless extra parameter" is not harmless: the minimal accepted set is exactly the four
 *    below plus PKCE and `state`. `id_token_add_organizations` and
 *    `codex_cli_simplified_flow`, which the CLI does send, answered `400` when probed from
 *    here and are therefore omitted — with the measurement recorded rather than a guess.
 * 3. **The account id lives in the id_token, not the access token.** Inference needs it as its
 *    own header (`chatgpt-account-id`), so it is kept with the session — and after a refresh it
 *    is re-derived and compared, because a refresh that returned a token for a different
 *    account would point the user's requests at somebody else's subscription.
 * 4. **A dead refresh token is a distinct state from a flaky network.** `invalid_refresh_token_*`
 *    and `refresh_token_*` mean "sign in again" and must clear the session; a timeout or a
 *    `500` must not, because throwing away a working session over a dropped packet is a bug
 *    the user pays for by signing in again.
 *
 * Nothing here is sanctioned by OpenAI. `docs/openai-oauth.md` says so, the UI says so, and
 * the failure path is one sentence rather than a broken app.
 */

import { base64UrlEncode, codeChallengeS256, generateCodeVerifier, generateState } from "@/connectors/auth/pkce";

/** The Codex CLI's public OAuth client. Not registered for Larpable — see the header. */
export const OPENAI_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";

export const OPENAI_AUTH_ORIGIN = "https://auth.openai.com";
export const OPENAI_AUTHORIZE_URL = `${OPENAI_AUTH_ORIGIN}/oauth/authorize`;
export const OPENAI_TOKEN_URL = `${OPENAI_AUTH_ORIGIN}/oauth/token`;

/**
 * The scope the CLI requests. `offline_access` is what makes a refresh token exist at all;
 * without it the session dies with the access token.
 */
export const OPENAI_SCOPE = "openid profile email offline_access";

/**
 * The only redirect URI the client registration accepts, measured. Port 1455 is not a
 * preference and must not be made configurable: the registration is the value.
 */
export const OPENAI_CALLBACK_PORT = 1455;
export const OPENAI_CALLBACK_PATH = "/auth/callback";
export const OPENAI_REDIRECT_URI = `http://localhost:${String(OPENAI_CALLBACK_PORT)}${OPENAI_CALLBACK_PATH}`;

/** Where the browser-visible token exchange is proxied, so production has one code path. */
export const OPENAI_CODEX_PROXY_PATH = "/api/openai-codex";

/** The path the code exchange and refresh are posted to. */
export const OPENAI_TOKEN_PROXY_PATH = `${OPENAI_CODEX_PROXY_PATH}/oauth/token`;

/** Where the catalogue of models this account may use is read. */
export const OPENAI_CODEX_MODELS_PATH = `${OPENAI_CODEX_PROXY_PATH}/models`;

/**
 * The inference endpoint, on the browser's own origin.
 *
 * Measured: `chatgpt.com` reflects CORS only for some origins (`localhost:5173` yes,
 * `https://larpable.netlify.app` no), so a deployment cannot call it directly. Same-origin
 * proxy both in `vite.config.ts` and in `netlify/functions/openai-codex.ts`.
 */
export const OPENAI_CODEX_RESPONSES_PATH = `${OPENAI_CODEX_PROXY_PATH}/responses`;

/** Refresh this long before the token expires, so a slow request cannot start on a dead one. */
export const REFRESH_SKEW_MS = 60_000;

/** How long a started sign-in stays good. `state` and the verifier expire together. */
export const PENDING_LOGIN_TTL_MS = 10 * 60_000;

/**
 * What a signed-in session is. A plain object so it can be serialized by hand — no class
 * instance that a stored snapshot could half-restore.
 */
export interface OpenAISession {
  /** Bearer for the inference and models endpoints. */
  accessToken: string;
  /** The opaque `rt.1.…` token. Present because `offline_access` was requested. */
  refreshToken: string;
  /** The JWT whose `https://api.openai.com/auth` claim is the source of truth for the account. */
  idToken: string;
  /** Absolute epoch ms, computed from `expires_in` at the moment of issue. */
  expiresAt: number;
  /** `chatgpt_account_id` from the id_token; sent as `chatgpt-account-id`. */
  accountId: string;
  /** Shown in the panel. `""` when the id_token had no email claim. */
  email: string;
  /** `chatgpt_plan_type` as reported. Informational only: it comes from the user's own browser. */
  planType: string;
}

/** The token endpoint's success shape, as returned. */
export interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  id_token?: unknown;
  expires_in?: unknown;
  token_type?: unknown;
  scope?: unknown;
  error?: unknown;
  error_description?: unknown;
  error_code?: unknown;
}

export type RefreshOutcome =
  /** A new session, with the account id re-derived and checked against the old one. */
  | { kind: "refreshed"; session: OpenAISession }
  /** The refresh token is dead. The caller must clear the session and ask for a sign-in. */
  | { kind: "reauthenticate"; reason: string }
  /** A transport or server problem. The caller keeps the session and may retry later. */
  | { kind: "retry"; reason: string };

/**
 * The authorization URL to open, plus the two secrets that must not travel with it.
 *
 * `state` is returned because it is checked against the callback; the verifier is returned
 * because the exchange needs it. Neither belongs in the URL.
 */
export interface AuthorizationRequest {
  url: string;
  state: string;
  codeVerifier: string;
}

export interface BuildAuthorizationInput {
  /** Injected in tests; defaults to the Web Crypto source `pkce.ts` already uses. */
  random?: (array: Uint8Array) => Uint8Array;
  redirectUri?: string;
  scope?: string;
}

/**
 * A fresh authorization request. **A new verifier and a new `state` every call** — reusing
 * either across attempts is how a stale slot gets picked up by the next sign-in.
 */
export async function buildAuthorizationRequest(input: BuildAuthorizationInput = {}): Promise<AuthorizationRequest> {
  const codeVerifier = generateCodeVerifier(input.random);
  const state = generateState(input.random);
  const challenge = await codeChallengeS256(codeVerifier);
  const url = new URL(OPENAI_AUTHORIZE_URL);
  url.searchParams.set("client_id", OPENAI_CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", input.redirectUri ?? OPENAI_REDIRECT_URI);
  url.searchParams.set("scope", input.scope ?? OPENAI_SCOPE);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  return { url: url.toString(), state, codeVerifier };
}

/** The form body of a code exchange. `URLSearchParams` because the token endpoint is form-first. */
export function codeExchangeBody(code: string, codeVerifier: string, redirectUri = OPENAI_REDIRECT_URI): URLSearchParams {
  return new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: OPENAI_CLIENT_ID,
    code_verifier: codeVerifier,
  });
}

/** The form body of a refresh. The scope is repeated because the CLI does. */
export function refreshBody(refreshToken: string, scope = OPENAI_SCOPE): URLSearchParams {
  return new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: OPENAI_CLIENT_ID,
    scope,
  });
}

/**
 * Decode a JWT's payload without verifying it.
 *
 * **Deliberately unverified.** The signature cannot be checked here — the key is OpenAI's and
 * the audience is a client we do not own — so the claims are used only for *display* (email,
 * plan) and for routing (`accountId`). Every claim is treated as user-editable text: it is
 * never used to grant a capability, and the server that matters (OpenAI) checks the token
 * itself. Returns null rather than throwing, because a malformed id_token from a proxy error
 * page must not crash a sign-in that otherwise succeeded.
 */
export function decodeJwtClaims(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length < 2) return null;
  const payload = parts[1] ?? "";
  if (payload.length === 0) return null;
  try {
    const padded = payload.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The `https://api.openai.com/auth` claim, or an empty object when it is absent. */
export function authClaim(token: string): Record<string, unknown> {
  const claims = decodeJwtClaims(token);
  const auth = claims?.["https://api.openai.com/auth"];
  return typeof auth === "object" && auth !== null ? (auth as Record<string, unknown>) : {};
}

function text(value: unknown, max = 4096): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

/**
 * A session from a token endpoint body.
 *
 * Throws with a sentence the UI can show when a required field is missing — an `access_token`
 * with no `id_token` has no account id, and inference cannot be attempted without one, so
 * accepting it would move the failure to a worse place.
 */
export function sessionFromTokenResponse(body: TokenResponse, now = Date.now()): OpenAISession {
  const accessToken = text(body.access_token);
  const idToken = text(body.id_token);
  const refreshToken = text(body.refresh_token);
  if (accessToken.length === 0 || idToken.length === 0) {
    throw new Error("OpenAI returned a token response without an access token or an id token, so no account could be identified.");
  }
  const auth = authClaim(idToken);
  const accountId = text(auth.chatgpt_account_id, 128);
  if (accountId.length === 0) {
    throw new Error(
      "OpenAI's id token carried no chatgpt_account_id, so this account cannot be used for inference here. Sign in again; if it repeats, this account may not have ChatGPT access.",
    );
  }
  const claims = decodeJwtClaims(idToken) ?? {};
  const seconds = typeof body.expires_in === "number" && Number.isFinite(body.expires_in) && body.expires_in > 0 ? body.expires_in : 600;
  return {
    accessToken,
    refreshToken,
    idToken,
    expiresAt: now + Math.round(seconds * 1000),
    accountId,
    email: text(claims.email, 320),
    planType: text(auth.chatgpt_plan_type, 32),
  };
}

/** True when the token is close enough to expiry that the next request should refresh first. */
export function needsRefresh(session: OpenAISession, now = Date.now()): boolean {
  return session.expiresAt - REFRESH_SKEW_MS <= now;
}

/**
 * The refresh error codes that mean "these tokens are dead", measured from the endpoint
 * (`invalid_refresh_token_encoding` for a malformed one; the rest are the CLI's own strings).
 *
 * Anything else — a timeout, a 5xx, an HTML page from a misconfigured proxy — is `retry`.
 */
const DEAD_REFRESH_CODES: readonly string[] = [
  "invalid_refresh_token_encoding",
  "invalid_refresh_token",
  "refresh_token_expired",
  "refresh_token_reused",
  "refresh_token_invalidated",
  "refresh_token_not_found",
];

/** The `code`/`error` a token endpoint failure carries, from either nesting OpenAI uses. */
export function errorCodeOf(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const record = body as Record<string, unknown>;
  const fromTop = text(record.error_code) || text(record.error);
  if (fromTop.length > 0 && fromTop !== "invalid_request_error") return fromTop;
  const inner = record.error;
  if (typeof inner === "object" && inner !== null) {
    const nested = inner as Record<string, unknown>;
    return text(nested.code) || text(nested.type);
  }
  return fromTop;
}

/** The human sentence a token endpoint failure carries, or a fallback. */
export function errorMessageOf(body: unknown, fallback: string): string {
  if (typeof body !== "object" || body === null) return fallback;
  const record = body as Record<string, unknown>;
  const direct = text(record.error_description) || text(record.message);
  if (direct.length > 0) return direct;
  const inner = record.error;
  if (typeof inner === "object" && inner !== null) {
    const message = text((inner as Record<string, unknown>).message);
    if (message.length > 0) return message;
  }
  if (typeof inner === "string" && inner.length > 0 && inner !== "invalid_request_error") return inner;
  return fallback;
}

/** Decide what a refresh response means. Pure, so the taxonomy is testable without a network. */
export function interpretRefresh(params: {
  status: number;
  body: unknown;
  previous: OpenAISession;
  now?: number;
}): RefreshOutcome {
  const { status, body, previous } = params;
  if (status >= 200 && status < 300) {
    let session: OpenAISession;
    try {
      session = sessionFromTokenResponse(body as TokenResponse, params.now ?? Date.now());
    } catch (cause) {
      return { kind: "reauthenticate", reason: cause instanceof Error ? cause.message : String(cause) };
    }
    // The check that keeps a subscription honest: same account or it is not our session.
    if (session.accountId !== previous.accountId) {
      return {
        kind: "reauthenticate",
        reason:
          "The refreshed OpenAI token is for a different account than the one you signed in with, so the session was ended. Sign in again.",
      };
    }
    // A refresh response may omit the refresh token; the old one stays valid in that case.
    return {
      kind: "refreshed",
      session: { ...session, refreshToken: session.refreshToken.length > 0 ? session.refreshToken : previous.refreshToken },
    };
  }

  const code = errorCodeOf(body);
  const message = errorMessageOf(body, `the OpenAI token endpoint answered HTTP ${String(status)}`);
  if (DEAD_REFRESH_CODES.includes(code)) return { kind: "reauthenticate", reason: message };
  // A 4xx that is not a known dead-token code is still a refusal we cannot retry into.
  if (status >= 400 && status < 500 && code.length > 0) return { kind: "reauthenticate", reason: message };
  return { kind: "retry", reason: message };
}

/**
 * What a *sign-in* failure means, which is simpler: any failure is a failure, and the sentence
 * matters more than the taxonomy, because there is no session to preserve yet.
 */
export function interpretCodeExchange(status: number, body: unknown): { ok: true } | { ok: false; message: string } {
  if (status >= 200 && status < 300) return { ok: true };
  return { ok: false, message: errorMessageOf(body, `the OpenAI token endpoint answered HTTP ${String(status)}`) };
}

/** The `state`/`code`/`error` a callback carries, from a query string or a channel message. */
export interface CallbackResult {
  state: string;
  code?: string;
  error?: string;
  errorDescription?: string;
}

/**
 * A callback from a URL or a message, or null when it is not one.
 *
 * Both shapes are accepted because the code arrives either as the loopback helper's query
 * string (when the helper redirects) or as a `BroadcastChannel` message (when it posts).
 */
export function parseCallback(input: unknown): CallbackResult | null {
  if (typeof input === "string") {
    let url: URL;
    try {
      url = new URL(input, "http://localhost");
    } catch {
      return null;
    }
    const state = url.searchParams.get("state");
    if (state === null || state.length === 0) return null;
    const code = url.searchParams.get("code");
    const error = url.searchParams.get("error");
    const errorDescription = url.searchParams.get("error_description");
    return {
      state: state.slice(0, 4096),
      ...(code === null || code === "" ? {} : { code: code.slice(0, 4096) }),
      ...(error === null || error === "" ? {} : { error: error.slice(0, 4096) }),
      ...(errorDescription === null || errorDescription === "" ? {} : { errorDescription: errorDescription.slice(0, 4096) }),
    };
  }
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  const state = text(record.state);
  if (state.length === 0) return null;
  const code = text(record.code);
  const error = text(record.error);
  const errorDescription = text(record.error_description) || text(record.errorDescription);
  return {
    state,
    ...(code.length === 0 ? {} : { code }),
    ...(error.length === 0 ? {} : { error }),
    ...(errorDescription.length === 0 ? {} : { errorDescription }),
  };
}

/** The channel `src/connectors/auth/oauth-popup.ts` and `public/oauth/callback.html` already use. */
export const OPENAI_OAUTH_BROADCAST_CHANNEL = "larpable-oauth";

/**
 * The channel message the loopback helper posts, and the page listens for.
 *
 * `source: "openai"` distinguishes it from a connector callback on the same channel, so a
 * connector sign-in that happens to be in flight cannot satisfy this flow.
 */
export const OPENAI_OAUTH_MESSAGE_TYPE = "larpable-openai-oauth-callback";

/** The PKCE verifier slot. One entry, single-use, TTL-bounded — see the module header. */
export const OPENAI_PENDING_LOGIN_KEY = "larpable.openai.pending-login";

export interface PendingLogin {
  state: string;
  codeVerifier: string;
  /** Epoch ms. A slot older than this is discarded, never reused. */
  expiresAt: number;
  redirectUri: string;
}

export function serializePendingLogin(pending: PendingLogin): string {
  return JSON.stringify({
    v: 1,
    state: pending.state,
    codeVerifier: pending.codeVerifier,
    expiresAt: pending.expiresAt,
    redirectUri: pending.redirectUri,
  });
}

/**
 * A pending login from storage. Never throws and never returns a usable slot without a
 * verifier of the right shape: a corrupt slot is discarded, which is what makes the next
 * attempt generate a fresh verifier instead of trying to salvage one.
 */
export function parsePendingLogin(raw: string | null, now = Date.now()): PendingLogin | null {
  if (raw === null || raw.trim().length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const state = text(record.state);
  const codeVerifier = text(record.codeVerifier);
  const expiresAt = typeof record.expiresAt === "number" ? record.expiresAt : 0;
  const redirectUri = text(record.redirectUri) || OPENAI_REDIRECT_URI;
  if (state.length === 0 || !/^[A-Za-z0-9\-._~]{43,128}$/.test(codeVerifier)) return null;
  if (expiresAt <= now) return null;
  return { state, codeVerifier, expiresAt, redirectUri };
}

/**
 * A sign-in that completed: the session and the plain sentence the panel shows for it.
 *
 * `redactToken` is used everywhere a token could reach a log, an error or the transcript —
 * the same rule the API key follows. It keeps the prefix and the last four characters, which
 * is enough to tell two sessions apart and useless to anyone who reads it.
 */
export function redactToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.length <= 12) return "…";
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

/**
 * The sentence that stops a run when the account is the provider but something is wrong with
 * it. Kept here rather than in the settings module so the words live beside the mechanism.
 */
export function accountProblem(session: OpenAISession | null): string | null {
  if (session === null) {
    return "Sign in with your ChatGPT account to use it, or switch to Default, which needs no account.";
  }
  if (session.accountId.length === 0) {
    return "This session has no account id, which OpenAI requires. Sign in again.";
  }
  return null;
}

/** Base64url of a random byte string, used only by tests that need a deterministic verifier. */
export function deterministicVerifier(fill: number): string {
  return base64UrlEncode(new Uint8Array(32).fill(fill));
}
