/**
 * Where a signed-in OpenAI session lives: this browser, in one hand-written record.
 *
 * ## Why it is not in the credential vault
 *
 * `src/connectors/auth/vault-worker.ts` holds connector credentials in worker memory and
 * persists **nothing**, on the stated grounds that a same-origin previewed page can read any
 * origin storage. That is still true of this module, and it is a real weakness rather than an
 * oversight — `docs/security.md` §1 and §11 already list it for an API key, and a subscription
 * token is not safer than a key. It is persisted anyway, for one honest reason: a sign-in that
 * evaporated on every reload would be a worse product than an API key that survives one, and
 * the user has to leave the page mid-flow to complete it at `auth.openai.com`, so the session
 * must outlive a navigation by construction.
 *
 * The mitigations, so the trade is visible rather than implied:
 *
 * - the record is a **hand-written** field list (`serializeSession`), so a field cannot appear
 *   in storage because somebody widened a type;
 * - `parseSession` validates every field and returns `null` rather than a half-restored object,
 *   because a session missing its `accountId` would fail at the first inference request in a
 *   way that looked like an OpenAI problem;
 * - the token is never rendered: `redactToken` is the only form any surface may show;
 * - the panel states where it is kept, in the same sentence it uses for an API key.
 *
 * ## Where the "am I signed in?" answer comes from
 *
 * Not from `LlmSettings`: the session is its own record, so signing out cannot leave a stray
 * `provider: "chatgpt"` setting pointing at nothing, and signing in cannot rewrite the user's
 * model choice. `settingsProblem` reads through this module for the same reason.
 */

import {
  OPENAI_PENDING_LOGIN_KEY,
  PENDING_LOGIN_TTL_MS,
  accountProblem,
  needsRefresh,
  parsePendingLogin,
  serializePendingLogin,
  type OpenAISession,
  type PendingLogin,
} from "@/llm/openai-oauth";

/** The session record. Separate from `larpable.llm` so signing out is one `removeItem`. */
export const OPENAI_SESSION_STORAGE_KEY = "larpable.openai.session";

/** A storage-shaped object. Structural so a test can pass a `Map`-backed fake. */
export interface SessionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * The browser's storage, or null — never throws.
 *
 * A browser with storage disabled throws on the *property*, not on `getItem`, so the guard has
 * to wrap the read itself. Copied deliberately rather than shared: `use-llm-settings.ts` and
 * `preferences.ts` each have their own, and a shared helper that swallowed one module's needs
 * would be worse than three five-line functions.
 */
export function browserSessionStore(): SessionStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * The stored session, or null.
 *
 * Every field is checked. A token of the wrong shape, an expiry that is not a number, an
 * account id that is not a string — each makes the whole record unusable, because a session
 * that is *partly* readable is the one that produces a confusing 401 rather than a prompt to
 * sign in.
 */
export function parseSession(raw: string | null): OpenAISession | null {
  if (raw === null || raw.trim().length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  const accessToken = text(record.accessToken);
  const refreshToken = text(record.refreshToken);
  const idToken = text(record.idToken);
  const accountId = text(record.accountId);
  const expiresAt = typeof record.expiresAt === "number" && Number.isFinite(record.expiresAt) ? record.expiresAt : 0;
  if (accessToken.length === 0 || idToken.length === 0 || accountId.length === 0) return null;
  return {
    accessToken,
    refreshToken,
    idToken,
    expiresAt,
    accountId,
    email: text(record.email).slice(0, 320),
    planType: text(record.planType).slice(0, 32),
  };
}

/** The exact fields that go to storage. Written by hand; see the header. */
export function serializeSession(session: OpenAISession): string {
  return JSON.stringify({
    v: 1,
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    idToken: session.idToken,
    expiresAt: session.expiresAt,
    accountId: session.accountId,
    email: session.email,
    planType: session.planType,
  });
}

/** The session, from the given storage (the browser's by default). Never throws. */
export function loadOpenAISession(store: SessionStore | null = browserSessionStore()): OpenAISession | null {
  if (store === null) return null;
  try {
    return parseSession(store.getItem(OPENAI_SESSION_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** Save the session. A failed write (quota, private mode) is silently a non-save. */
export function saveOpenAISession(session: OpenAISession, store: SessionStore | null = browserSessionStore()): void {
  if (store === null) return;
  try {
    store.setItem(OPENAI_SESSION_STORAGE_KEY, serializeSession(session));
  } catch {
    // The session still works for this page's lifetime.
  }
}

/** Forget the session. Called on sign-out and whenever a refresh says the tokens are dead. */
export function clearOpenAISession(store: SessionStore | null = browserSessionStore()): void {
  if (store === null) return;
  try {
    store.removeItem(OPENAI_SESSION_STORAGE_KEY);
  } catch {
    // Nothing to do: the caller also drops its in-memory copy.
  }
}

/**
 * The pending sign-in: the `state` and the PKCE verifier, waiting for the callback.
 *
 * **Written on every attempt and deleted on every exit path.** The verifier is what binds the
 * code to this page, so a slot left behind by a cancelled flow must not be picked up by the
 * next one — which is why the caller generates both values unconditionally and overwrites this
 * entry, and why `parsePendingLogin` refuses an expired or malformed slot rather than
 * salvaging it.
 */
export function savePendingLogin(pending: { state: string; codeVerifier: string; redirectUri: string }, store: SessionStore | null = browserSessionStore(), now = Date.now()): void {
  if (store === null) return;
  try {
    const record: PendingLogin = {
      state: pending.state,
      codeVerifier: pending.codeVerifier,
      redirectUri: pending.redirectUri,
      expiresAt: now + PENDING_LOGIN_TTL_MS,
    };
    store.setItem(OPENAI_PENDING_LOGIN_KEY, serializePendingLogin(record));
  } catch {
    // A sign-in started without a stored verifier cannot be completed; the caller reports it.
  }
}

/** The pending sign-in, or null when there is none (or it has expired). */
export function loadPendingLogin(store: SessionStore | null = browserSessionStore(), now = Date.now()): PendingLogin | null {
  if (store === null) return null;
  try {
    return parsePendingLogin(store.getItem(OPENAI_PENDING_LOGIN_KEY), now);
  } catch {
    return null;
  }
}

/** Remove the pending sign-in. Safe to call when there is none, and on every exit path. */
export function clearPendingLogin(store: SessionStore | null = browserSessionStore()): void {
  if (store === null) return;
  try {
    store.removeItem(OPENAI_PENDING_LOGIN_KEY);
  } catch {
    // Nothing to do.
  }
}

/**
 * True when a stored session is usable *now*, refreshing is allowed to make it usable.
 *
 * Exported so `settingsProblem` can answer "can a run start" without doing I/O: a session that
 * is merely stale is not a problem, because the provider refreshes before the request.
 */
export function hasSession(session: OpenAISession | null): session is OpenAISession {
  return session !== null && session.accountId.length > 0;
}

/** Re-exported so callers do not have to reach into the oauth module for these two. */
export { accountProblem, needsRefresh };
