/**
 * The account session, as the browser knows it.
 *
 * The service this talks to is `services/auth/` (deployed at
 * `https://larpable-auth-larpable.wasmer.app`). Reading its `server.js` is the whole reason this file
 * exists in this shape, so the rules it enforces are recorded here rather than discovered again
 * by whoever changes the client:
 *
 * 1. **The token never arrives in a URL.** The OAuth callback is a top-level navigation, so the
 *    service hands the browser a 60-second, single-use *code* in the query string and the app
 *    swaps it for a token over a `POST /auth/session` whose response nobody navigates to. That
 *    split is the reason this module has `parseAuthCallback` (read the code), `exchangeCode`
 *    (swap it) and a `strip` path in the hook: a code left in the address bar is still a
 *    credential, so it is removed from the URL as soon as it has been read.
 * 2. **Bearer header, no cookies.** The service is a different origin from the app; a cookie
 *    would be third-party and would need `SameSite=None`, so every call carries
 *    `authorization: Bearer <token>` instead. Nothing here uses `credentials: "include"`.
 * 3. **CORS is an origin allowlist.** When this app is served from an origin the service does
 *    not list, the browser refuses the response and the error surfaces as a network failure.
 *    That is why "the account service could not be reached" is a sentence the UI can really
 *    show, and why it does not pretend to know which of the many causes it was.
 * 4. **A session can be revoked.** `/auth/me` is the only authority on whether a stored token
 *    is still live. Nothing in this module treats a stored token as proof of sign-in; the hook
 *    verifies first. So `loadSession` is "what this browser remembers", not "who is signed in".
 *
 * WHY THE PURE PARTS ARE HERE AND THE EFFECTS ARE NOT
 * ---------------------------------------------------
 * Everything in this file is either a pure function or a `fetch` wrapper that takes its
 * dependencies as arguments. `useAuth` (React) owns lifetimes and state transitions; this file
 * owns the rules. The first consequence is that every sentence the user can be shown, and every
 * URL this app navigates to, is asserted in `tests/auth/session.test.ts` without a DOM.
 *
 * `import.meta.env` IS READ IN EXACTLY ONE PLACE
 * ----------------------------------------------
 * `authServiceUrl` is the only function that touches `import.meta.env`, and it tolerates the
 * property being missing (a node-flavoured test) or the whole object throwing. Everything else
 * takes the URL as an argument, which is why a test can point the client at a fake service
 * without touching the environment.
 *
 * STORAGE IS DEFENSIVE, NOT OPTIMISTIC
 * ------------------------------------
 * `localStorage` throws on access in some privacy modes and on write when the quota is full, so
 * a failed read is not "no session": it is "this browser will not tell me". `saveSession` keeps
 * an in-memory copy as well, and `loadSession` falls back to that copy **only** when the store
 * itself refused — so a session survives the page's own lifetime on a browser that cannot store
 * anything, and a store that is merely empty still reads as empty (a cleared `localStorage`
 * cannot be resurrected by the memory copy).
 *
 * The storage helpers are not re-implemented here: `browserStorage`, `readJson` and `writeJson`
 * already exist for the Composer (`src/composer/mentions.ts`) with exactly the degrade-don't-throw
 * contract this needs.
 */

import { browserStorage, type KeyValueStorage } from "@/composer/mentions";

/* ------------------------------------------------------------------ the service */

/**
 * Where the account service lives when nothing says otherwise.
 *
 * This is the deployed service, and the default is deliberate rather than a placeholder: a
 * contributor running `bun run dev` with no `.env` gets a working sign-in against the real
 * deployment, because that deployment's allowlist includes `http://127.0.0.1:5273`. Requiring an
 * `.env` for the common case would mean every fresh checkout shows "sign-in is not configured"
 * for a reason that is not true.
 *
 * `VITE_AUTH_URL` overrides it — set in `netlify.toml` for production, or in `.env.local` (NOT
 * `.env`, which this app never reads) to point at a service running on your machine.
 */
export const DEFAULT_AUTH_URL = "https://larpable-auth-larpable.wasmer.app";

/** How long any single call to the account service may take before it is abandoned. */
export const AUTH_TIMEOUT_MS = 8_000;

/**
 * Read `VITE_AUTH_URL` without assuming it exists.
 *
 * `import.meta.env` is a Vite build-time replacement. A node-flavoured test runs this module
 * with the object present-but-empty, an older toolchain might not define it at all, and a
 * sandboxed realm could throw on access. All three mean the same thing: nothing is configured.
 */
function configuredAuthUrl(): string | undefined {
  try {
    const meta: unknown = import.meta;
    if (typeof meta !== "object" || meta === null) return undefined;
    const env = (meta as { env?: unknown }).env;
    if (typeof env !== "object" || env === null) return undefined;
    const value = (env as Record<string, unknown>)["VITE_AUTH_URL"];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The account service's base URL, with no trailing slash.
 *
 * One variable (`VITE_AUTH_URL`) so a staging deploy can point at its own service without a
 * code change; the default is production because that is what a build with no environment is
 * (and what a developer expects when they run `vite` in the repo).
 */
export function authServiceUrl(): string {
  return normaliseAuthUrl(configuredAuthUrl() ?? DEFAULT_AUTH_URL);
}

/** Trim, drop trailing slashes, fall back to the default for an empty value. */
export function normaliseAuthUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  return trimmed === "" ? DEFAULT_AUTH_URL : trimmed;
}

/* ------------------------------------------------------------------ the session */

/** A person, as `/auth/me` and `/auth/session` describe them. */
export interface AuthUser {
  id: string;
  email: string;
  /** Google may share no name at all; null is a real answer, not a missing field. */
  name: string | null;
  picture: string | null;
  provider: string;
}

/** What this browser remembers between page loads. */
export interface AuthSession {
  token: string;
  /** The service's own expiry, ISO 8601. Compared as a date, never parsed by hand. */
  expiresAt: string;
  user: AuthUser;
}

/**
 * The storage key. Versioned because a stored session is a shape this app wrote and might
 * rewrite: bumping the suffix retires every older record instead of mis-reading one.
 */
export const SESSION_STORAGE_KEY = "larpable.auth.session.v1";

function isAuthUser(value: unknown): value is AuthUser {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate["id"] === "string" &&
    typeof candidate["email"] === "string" &&
    typeof candidate["provider"] === "string" &&
    (candidate["name"] === null || typeof candidate["name"] === "string") &&
    (candidate["picture"] === null || typeof candidate["picture"] === "string")
  );
}

function toSession(value: unknown): AuthSession | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  const token = candidate["token"];
  const expiresAt = candidate["expiresAt"];
  const user = candidate["user"];
  if (typeof token !== "string" || token === "") return null;
  if (typeof expiresAt !== "string" || !Number.isFinite(Date.parse(expiresAt))) return null;
  if (!isAuthUser(user)) return null;
  return { token, expiresAt, user };
}

/**
 * The session this page has most recently written, used only when the browser's own store
 * refused to answer. Module-scoped on purpose: it is this tab's memory, not a second store.
 */
let inMemorySession: AuthSession | null = null;

/** What a read of the store concluded — a refusal is not an empty store. */
interface StoredRead {
  /** True when the store answered at all (including "nothing stored"). */
  answered: boolean;
  session: AuthSession | null;
}

function readStored(storage: KeyValueStorage | null): StoredRead {
  if (storage === null) return { answered: false, session: null };
  try {
    const raw = storage.getItem(SESSION_STORAGE_KEY);
    if (raw === null) return { answered: true, session: null };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // A corrupt record is the store answering badly: treat it as nothing stored, and let
      // `saveSession` overwrite it. Falling back to memory here would keep a stale user alive.
      return { answered: true, session: null };
    }
    return { answered: true, session: toSession(parsed) };
  } catch {
    return { answered: false, session: null };
  }
}

/**
 * The session this browser remembers, or null.
 *
 * Null means "nothing usable is stored", which is *not* "signed out" — only `/auth/me` can say
 * that. A store that throws degrades to this page's memory copy.
 */
export function loadSession(storage: KeyValueStorage | null = browserStorage()): AuthSession | null {
  const read = readStored(storage);
  if (read.session !== null) return read.session;
  return read.answered ? null : inMemorySession;
}

/** Persist a session. Never throws: a refused write degrades to memory. */
export function saveSession(
  session: AuthSession,
  storage: KeyValueStorage | null = browserStorage(),
): void {
  inMemorySession = session;
  if (storage === null) return;
  try {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    /* quota or privacy mode: the page keeps working from memory */
  }
}

/** Forget the session, everywhere this module remembers it. */
export function clearSession(storage: KeyValueStorage | null = browserStorage()): void {
  inMemorySession = null;
  if (storage === null) return;
  try {
    storage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    /* the store is already refusing to cooperate; memory is cleared */
  }
}

/**
 * Is the stored expiry still in the future?
 *
 * Only a cheap pre-check: it saves a doomed round trip for a token that is obviously dead. It
 * is never a substitute for `/auth/me`, because a revoked session is fresh right up until it
 * is asked about.
 */
export function sessionIsFresh(session: AuthSession, now: number = Date.now()): boolean {
  const expires = Date.parse(session.expiresAt);
  return Number.isFinite(expires) && expires > now;
}

/* ------------------------------------------------------------------ the callback */

/** Everything the service's callback can say. `auth_code` or `auth_error`, never both. */
export type AuthCallback = { code: string } | { error: string } | null;

function searchParams(search: string): URLSearchParams {
  return new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
}

/**
 * What the page's query string is carrying back from the account service.
 *
 * `{code}` is the 60-second hand-off token; `{error}` is the service's reason for refusing.
 * `null` is the ordinary case: a page that was not reached by a sign-in at all. An empty
 * `auth_code=` counts as absent — a parameter with no value cannot be exchanged, and treating it
 * as a code would POST an empty string to the service.
 *
 * When both are somehow present the **error** wins. The error is the service explaining itself;
 * a code alongside it is either stale (a URL that was edited, or a redirect that kept an old
 * query) or unusable, and guessing that it is usable would turn a clear refusal into "this
 * sign-in expired".
 */
export function parseAuthCallback(search: string): AuthCallback {
  const params = searchParams(search);
  const error = params.get("auth_error");
  if (typeof error === "string" && error !== "") return { error };
  const code = params.get("auth_code");
  if (typeof code === "string" && code !== "") return { code };
  return null;
}

/**
 * The same query string with `auth_code` and `auth_error` removed.
 *
 * Returned as a search string (`""` or `"?..."`) so the caller can rebuild the URL. Every other
 * parameter is kept and its order is preserved: `?surface=workspace&pane=preview` is a deep link
 * this app honours, and a sign-in must not be a reason for it to be forgotten.
 */
export function stripAuthParams(search: string): string {
  const params = searchParams(search);
  params.delete("auth_code");
  params.delete("auth_error");
  const remaining = params.toString();
  return remaining === "" ? "" : `?${remaining}`;
}

/* ------------------------------------------------------------------ the sentences */

/**
 * The service's refusal reasons, exactly as `services/auth/server.js` can send them.
 *
 * They are listed rather than described as `string` so the mapping below can be checked for
 * coverage: a reason added to the service and not to this list is a sign-in failure the user
 * reads in words nobody wrote for them.
 */
export const SIGN_IN_REASONS = [
  "cancelled",
  "not_configured",
  "email_unverified",
  "bad_id_token",
  "unknown_or_expired_state",
  "redirect_not_allowed",
  "incomplete_callback",
  "no_identity",
] as const;

export type SignInReason = (typeof SIGN_IN_REASONS)[number];

/** What to say when the exchange itself was refused: the code is expired or already used. */
export const CODE_INVALID_MESSAGE =
  "That sign-in has already been used or has expired. Start again from this page.";

/** What to say when the service could not be reached at all. */
export const SERVICE_UNREACHABLE_MESSAGE =
  "The app could not reach the account service. Check your connection, then try again.";

const PROVIDER_UNREACHABLE_MESSAGE =
  "Google's side of the sign-in answered with an error, so the sign-in could not finish. Nothing was changed on your account here; try again in a moment.";

/**
 * A refusal reason in a sentence a person can act on.
 *
 * Three rules, each with a failure the user has actually seen in other products:
 *
 * - **Do not invent a cause.** "Something went wrong" is what a mapping produces when nobody
 *   wrote the case; it is printed here only for a reason this build does not know, and then it
 *   repeats the service's own token so the failure is diagnosable rather than mysterious.
 * - **Say what to do where there is something to do.** Cancelling and expiring are both fixed
 *   by starting again; an unverified email is fixed in Google; a misconfigured deployment is
 *   fixed by whoever runs it, and telling the visitor to "try again" would be a lie.
 * - **Never claim the account was changed** by a failure. Only `email_unverified` and
 *   `no_identity` are about the person's own account, and neither of them is this app's doing.
 */
export function signInErrorMessage(reason: string): string {
  if (reason.startsWith("provider_")) return PROVIDER_UNREACHABLE_MESSAGE;
  switch (reason) {
    case "cancelled":
      return "You cancelled the sign-in before it finished. Nothing has changed — you can start again.";
    case "not_configured":
      return "Sign-in is not set up on this deployment yet, so no account can be used here. Whoever runs this site has to finish configuring it.";
    case "email_unverified":
      return "Google has not verified the email address on that account, and this app only signs in verified addresses. Verify the address with Google, then try again.";
    case "bad_id_token":
      return "Google's confirmation did not check out, so the sign-in was refused. Try again; if it keeps happening, the deployment's Google credentials need attention.";
    case "unknown_or_expired_state":
      return "This sign-in took too long or was started somewhere else, so it expired. Start again from this page.";
    case "redirect_not_allowed":
      return "This address is not one the account service signs people in to. Open the app at its usual address (https://larpable.netlify.app) and try again.";
    case "incomplete_callback":
      return "Google did not send back everything the sign-in needed, so it could not finish. Try again.";
    case "no_identity":
      return "Google signed you in but did not share an email address, which this app needs to make an account. Try again and let it share your email.";
    default:
      return `The sign-in did not finish, and this build does not recognise the reason the account service gave (${reason.slice(0, 60)}). Try again.`;
  }
}

/* ------------------------------------------------------------------ navigation */

/** The bits of a `Location` this module reads or drives. A test can pass its own. */
export interface AuthLocation {
  origin: string;
  pathname: string;
  search: string;
  assign(url: string): void;
}

/**
 * Where to come back to after signing in, for a link that lands on the workspace.
 *
 * Absolute (the service validates it against its origin allowlist, so a relative path would be
 * a 400 `redirect_not_allowed`), no hash (the callback's own query string is what carries the
 * hand-off, and a fragment is not sent to a server), and with `surface=workspace` set — the app
 * navigates between surfaces without rewriting the address bar, so "where I was" is *not* in
 * the URL when the user presses the button. Signing in from the workspace therefore returns to
 * the workspace rather than to the landing page.
 *
 * Any `auth_code`/`auth_error` already in the URL is dropped: a return address that still
 * carries a used code would replay it on the way back.
 */
export function workspaceReturnTo(location: Pick<AuthLocation, "origin" | "pathname" | "search">): string {
  const params = searchParams(location.search);
  params.delete("auth_code");
  params.delete("auth_error");
  params.set("surface", "workspace");
  const query = params.toString();
  return `${location.origin}${location.pathname}${query === "" ? "" : `?${query}`}`;
}

/** The `/auth/google/start` URL for a given return address. */
export function signInUrl(authUrl: string, returnTo: string): string {
  return `${normaliseAuthUrl(authUrl)}/auth/google/start?redirect=${encodeURIComponent(returnTo)}`;
}

/**
 * Send the browser to Google (through the account service).
 *
 * The navigation is a full page load, not a popup and not a `fetch`: the OAuth consent screen
 * has to be the top-level document, and a popup is blocked by default in every current browser.
 * Returns the URL it navigated to, which is what a test asserts on — the real call site's
 * `location.assign` is the only effect.
 */
export function startSignIn(authUrl: string, returnTo: string, location: Pick<AuthLocation, "assign">): string {
  const url = signInUrl(authUrl, returnTo);
  location.assign(url);
  return url;
}

/* ------------------------------------------------------------------ the wire */

/** A `fetch`-shaped function. Passed in so a test never has to touch the network. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface AuthDeps {
  authUrl: string;
  fetch: FetchLike;
  /** Per-call timeout; `AUTH_TIMEOUT_MS` unless a caller (a test, a slow proxy) says otherwise. */
  timeoutMs?: number;
}

/**
 * An abort signal that fires after `ms`, or `undefined` where nothing can make one.
 *
 * `AbortSignal.timeout` is available in every browser this app supports, but it is feature
 * detected rather than assumed: a call that cannot be cancelled must still work, and a UI that
 * waited forever on a hung service would be the same bug as no timeout at all. The manual
 * fallback is the documented recipe (`AbortController` + `setTimeout`).
 */
export function timeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(ms);
  }
  if (typeof AbortController !== "undefined") {
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, ms);
    return controller.signal;
  }
  return undefined;
}

/**
 * A request's init with the timeout attached when the platform can make one.
 *
 * One call, not a spread of `signalFor(deps)` at every call site: building the signal twice
 * would arm two timers, and the first call site that forgot the spread would be a request with
 * no timeout at all — the failure this is here to prevent.
 */
function initFor(deps: AuthDeps, init: Omit<RequestInit, "signal">): RequestInit {
  const signal = timeoutSignal(deps.timeoutMs ?? AUTH_TIMEOUT_MS);
  return signal === undefined ? init : { ...init, signal };
}

/** Read a JSON body without trusting it to be JSON. */
async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

function errorCodeOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const value = (body as Record<string, unknown>)["error"];
  return typeof value === "string" ? value : null;
}

/** Read a provider list. What the sign-in screen draws its buttons from. */
export interface AuthProvider {
  id: string;
  label: string;
  available: boolean;
}

export type ProvidersOutcome =
  | { kind: "ready"; providers: AuthProvider[]; configured: boolean }
  | { kind: "failed"; message: string };

/**
 * `GET /auth/providers` — which ways in the service can actually offer right now.
 *
 * A disabled button that says why is better than an enabled one that lands on Google's error
 * page: the service reports `available: false` for a provider with no credentials configured,
 * and that is the state a fresh deployment is in.
 */
export async function fetchProviders(deps: AuthDeps): Promise<ProvidersOutcome> {
  let response: Response;
  try {
    response = await deps.fetch(
      `${normaliseAuthUrl(deps.authUrl)}/auth/providers`,
      initFor(deps, { method: "GET", headers: { accept: "application/json" } }),
    );
  } catch {
    return { kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE };
  }
  if (!response.ok) return { kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE };
  const body = await readJsonBody(response);
  if (typeof body !== "object" || body === null) return { kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE };
  const list = (body as Record<string, unknown>)["providers"];
  if (!Array.isArray(list)) return { kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE };
  const providers: AuthProvider[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const candidate = entry as Record<string, unknown>;
    if (typeof candidate["id"] !== "string") continue;
    providers.push({
      id: candidate["id"],
      label: typeof candidate["label"] === "string" ? candidate["label"] : candidate["id"],
      available: candidate["available"] === true,
    });
  }
  const configured = (body as Record<string, unknown>)["configured"];
  return { kind: "ready", providers, configured: configured === true };
}

/**
 * `POST /auth/session` — swap the callback's one-time code for a session token.
 *
 * `POST`, so a code cannot be turned into a token by an `<img src>` or a link preview. The
 * response body is the only place the token ever appears; nothing about it is logged, and the
 * caller stores it through `saveSession`.
 */
export type ExchangeOutcome =
  | { kind: "session"; session: AuthSession }
  | { kind: "invalid"; message: string }
  | { kind: "failed"; message: string };

export async function exchangeCode(deps: AuthDeps, code: string): Promise<ExchangeOutcome> {
  let response: Response;
  try {
    response = await deps.fetch(
      `${normaliseAuthUrl(deps.authUrl)}/auth/session`,
      initFor(deps, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ code }),
      }),
    );
  } catch {
    return { kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE };
  }
  const body = await readJsonBody(response);
  if (!response.ok) {
    // `code_invalid` is the one refusal worth its own sentence: it means the 60 seconds ran out
    // or the code was already redeemed, and pressing the button again is the fix. Anything else
    // is the service failing, which the user cannot fix and must not be told they caused.
    if (errorCodeOf(body) === "code_invalid") return { kind: "invalid", message: CODE_INVALID_MESSAGE };
    return { kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE };
  }
  const session = toSession(body);
  if (session === null) return { kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE };
  return { kind: "session", session };
}

/**
 * `GET /auth/me` — the only authority on whether a stored token is still live.
 *
 * Three outcomes, and the distinction is the point: `revoked` (401) is a fact the UI acts on by
 * forgetting the session; `failed` is not knowing, which must not be reported as either
 * signed-in or signed-out. Reporting `failed` as signed-in is how a revoked session keeps
 * looking live; reporting it as `revoked` would sign people out whenever the network blinks.
 */
export type VerifyOutcome =
  | { kind: "valid"; session: AuthSession }
  | { kind: "revoked" }
  | { kind: "failed"; message: string };

export async function verifySession(deps: AuthDeps, session: AuthSession): Promise<VerifyOutcome> {
  let response: Response;
  try {
    response = await deps.fetch(
      `${normaliseAuthUrl(deps.authUrl)}/auth/me`,
      initFor(deps, {
        method: "GET",
        headers: { authorization: `Bearer ${session.token}`, accept: "application/json" },
      }),
    );
  } catch {
    return { kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE };
  }
  if (response.status === 401) return { kind: "revoked" };
  if (!response.ok) return { kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE };
  const body = await readJsonBody(response);
  if (typeof body !== "object" || body === null) return { kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE };
  const user = (body as Record<string, unknown>)["user"];
  if (!isAuthUser(user)) return { kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE };
  // The name, picture and email are the service's freshest copy, so the stored session is
  // rewritten with them; the token and its expiry stay exactly as issued.
  return { kind: "valid", session: { token: session.token, expiresAt: session.expiresAt, user } };
}

/**
 * `POST /auth/logout` — revoke the token server-side.
 *
 * Always resolves: the caller has already forgotten the session locally, and a sign-out that
 * failed because the network was down must not look like a sign-out that did not happen. The
 * token is not retried either — it is gone from this browser, which is what the user asked for,
 * and the service expires it regardless.
 */
export async function endSession(deps: AuthDeps, token: string): Promise<void> {
  try {
    await deps.fetch(
      `${normaliseAuthUrl(deps.authUrl)}/auth/logout`,
      initFor(deps, { method: "POST", headers: { authorization: `Bearer ${token}` } }),
    );
  } catch {
    /* the local session is already gone; a failed revoke is logged nowhere and retried never */
  }
}
