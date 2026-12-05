/**
 * The app's account state, and the four things a page can do about it.
 *
 * The rules live in `src/auth/session.ts` (pure, tested without a DOM). This file owns what a
 * pure function cannot: *when* they run, and the one state value the UI renders. It is written
 * around three decisions that are easy to get wrong and expensive to get wrong:
 *
 * 1. **A stored token is not a session.** `signed-in` is only ever reached through
 *    `GET /auth/me`. The optimistic alternative — paint the stored user, then correct — puts a
 *    revoked session on screen as a live one for as long as the request takes, and on a flaky
 *    connection that is indefinitely. So a stored token goes through `verifying` first, and
 *    401 means signed-out with the stored record deleted.
 * 2. **The callback code is spent the moment it is read.** The service's hand-off code lives
 *    60 seconds and works once. Two mounts of this hook in that window (React StrictMode mounts
 *    effects twice) would POST it twice, and the second POST would fail with `code_invalid` and
 *    paint an error over a sign-in that had actually worked. A module-level latch spends the
 *    code once, for the whole page.
 * 3. **The code and the error leave the URL.** `?auth_code=…` is a credential in the address
 *    bar, and it is 60 seconds and one use — but it is also a copied link, a browser history
 *    entry and a `Referer`. `history.replaceState` removes it as soon as it has been read, and
 *    keeps every other parameter (the workspace's `?surface=`/`?pane=` deep links).
 *
 * NOT DOING: a session refresh. The service's tokens are long-lived and it has no refresh
 * endpoint; when one expires, `/auth/me` says 401 and the user signs in again. That is the
 * honest behaviour and it is visible rather than a background renewal nobody can observe.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { browserStorage, type KeyValueStorage } from "@/composer/mentions";
import {
  SERVICE_UNREACHABLE_MESSAGE,
  authServiceUrl,
  clearSession,
  endSession,
  exchangeCode,
  fetchProviders,
  loadSession,
  parseAuthCallback,
  saveSession,
  sessionIsFresh,
  signInErrorMessage,
  startSignIn,
  stripAuthParams,
  verifySession,
  workspaceReturnTo,
  type AuthDeps,
  type AuthProvider,
  type AuthUser,
  type FetchLike,
  type ProvidersOutcome,
} from "@/auth/session";

/** What the UI is showing. Four states, because the "we do not know yet" one is real. */
export type AuthState =
  | { status: "signed-out" }
  | { status: "signing-in" }
  | { status: "signed-in"; user: AuthUser; token: string }
  | { status: "error"; message: string };

/** The provider list as the sign-in screen draws it. */
export type ProviderState =
  | { status: "loading" }
  | { status: "ready"; providers: AuthProvider[]; configured: boolean }
  | { status: "failed"; message: string };

export interface UseAuthOptions {
  /** Defaults to `authServiceUrl()` (`VITE_AUTH_URL`, else production). */
  authUrl?: string;
  /** Defaults to the global `fetch`. A test passes a stub. */
  fetch?: FetchLike;
  /** Per-call deadline for the account service. Defaults to `AUTH_TIMEOUT_MS`. */
  timeoutMs?: number;
  /**
   * Where the session is kept. Defaults to this browser's `localStorage` (through the
   * degrade-don't-throw helpers). Injectable because the tests must be hermetic: the process's
   * `localStorage` is shared between test files running at once, so a seed written by one is
   * something another file's `clear()` can take away mid-test — a flake that has nothing to do
   * with the code under test.
   */
  storage?: KeyValueStorage | null;
  /** Where "sign in" navigates back to. Defaults to this page, landing on the workspace. */
  returnTo?: string;
  /** How the callback is read and removed. Defaults to `window.location` + `history`. */
  location?: {
    origin: string;
    pathname: string;
    search: string;
    assign(url: string): void;
  };
  history?: { replaceState(data: unknown, unused: string, url?: string | null): void };
}

export interface UseAuth {
  state: AuthState;
  /** The signed-in user, or null in every other state. */
  user: AuthUser | null;
  /** The bearer token, or null. Only meaningful while signed in. */
  token: string | null;
  /** The last failure, in words. Null while there is nothing wrong. */
  error: string | null;
  /** The provider list the sign-in screen draws. */
  providers: ProviderState;
  /** Navigate to the account service (a full page load; there is no in-page round trip). */
  signIn(): void;
  /** Forget the session here, then ask the service to revoke it. */
  signOut(): void;
  /** Re-read the provider list (the sign-in screen does this once by itself). */
  refreshProviders(): void;
}

/**
 * Codes this page has already spent. Module scope, because the page load is the lifetime that
 * matters: an effect running twice (StrictMode) or a remount must not redeem the same code.
 * A `Set` rather than one string, because a page could in principle see a second sign-in.
 */
const spentCodes = new Set<string>();

/** Resolved dependencies for one hook instance. */
function depsFor(authUrl: string, fetchImpl: FetchLike | undefined, timeoutMs: number | undefined): AuthDeps {
  return {
    authUrl,
    fetch: fetchImpl ?? ((url, init) => fetch(url, init)),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

function defaultLocation(): UseAuthOptions["location"] {
  if (typeof window === "undefined") return undefined;
  return window.location;
}

function defaultHistory(): UseAuthOptions["history"] {
  if (typeof window === "undefined") return undefined;
  return window.history;
}

/**
 * The account state and the actions around it.
 *
 * Every async path in here is written so that it cannot leave the UI in `signing-in`: each
 * branch either lands in `signed-in`, `signed-out` or `error`. That is not defensive styling —
 * the state is what draws the app's gate, so a stuck `signing-in` is a page that never finishes
 * loading.
 */
export function useAuth(options: UseAuthOptions = {}): UseAuth {
  const authUrl = options.authUrl ?? authServiceUrl();
  const deps = useMemo(
    () => depsFor(authUrl, options.fetch, options.timeoutMs),
    [authUrl, options.fetch, options.timeoutMs],
  );
  const location = options.location ?? defaultLocation();
  const history = options.history ?? defaultHistory();
  // Memoised: the effect below lists it as a dependency, and a fresh object per render would
  // re-run that effect (and re-verify the session) on every render.
  const storage = useMemo(
    () => (options.storage === undefined ? browserStorage() : options.storage),
    [options.storage],
  );

  /**
   * The first paint's state.
   *
   * A signed-out visitor has nothing to verify, and showing them "checking your session" for a
   * frame is a promise the page cannot keep — it is the same defect as a spinner over a failed
   * boot, in miniature. So the decision that needs no network (a callback is present, or a
   * session is stored and not obviously expired) is made *during* the first render, and only
   * those two cases start in `signing-in`.
   *
   * Reading storage in a render is safe here for the same reason it is everywhere else in this
   * codebase: the helpers never throw, and the value decides only which branch paints.
   */
  const [state, setState] = useState<AuthState>(() => {
    if (location === undefined) return { status: "signed-out" };
    if (parseAuthCallback(location.search) !== null) return { status: "signing-in" };
    const stored = loadSession(storage);
    return stored !== null && sessionIsFresh(stored) ? { status: "signing-in" } : { status: "signed-out" };
  });
  const [providers, setProviders] = useState<ProviderState>({ status: "loading" });
  const [providerEpoch, setProviderEpoch] = useState(0);

  // Live only while this hook is mounted: a `setState` after unmount is a no-op warning in some
  // React versions and a leak in others, and the fetch cannot be cancelled by the state anyway.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /**
   * Remove `auth_code`/`auth_error` from the address bar without adding a history entry.
   *
   * `replaceState`, not `pushState`: this is not a navigation the user made, and a Back press
   * must not walk back into a URL that replays a spent code.
   */
  const stripCallbackParams = useCallback(() => {
    if (location === undefined || history === undefined) return;
    const next = stripAuthParams(location.search);
    if (next === location.search) return;
    try {
      history.replaceState(null, "", `${location.pathname}${next}`);
    } catch {
      // A sandboxed document can refuse `replaceState`. The URL keeps the code, which the
      // service will refuse on any replay — the failure is contained rather than silent, and
      // there is nothing else this code can do about it.
    }
  }, [history, location]);

  // ---------------------------------------------------------------------------------------
  // On mount: the callback, then a stored session. One effect, because they are alternatives
  // and both end in the same three states.
  // ---------------------------------------------------------------------------------------
  useEffect(() => {
    if (location === undefined) {
      // No browser (a node render, a server render): there is no URL to read and no session to
      // restore, so the only honest answer is that nobody is signed in.
      setState({ status: "signed-out" });
      return;
    }

    const callback = parseAuthCallback(location.search);

    if (callback !== null && "error" in callback) {
      stripCallbackParams();
      setState({ status: "error", message: signInErrorMessage(callback.error) });
      return;
    }

    if (callback !== null && "code" in callback) {
      const code = callback.code;
      // Read the URL *before* the round trip, so the code leaves the address bar in the same
      // tick it was read — a 60-second window is not a licence to keep a credential in the
      // history for the length of a request.
      stripCallbackParams();
      if (!spentCodes.has(code)) {
        spentCodes.add(code);
        setState({ status: "signing-in" });
        void exchangeCode(deps, code).then((outcome) => {
          if (!alive.current) return;
          if (outcome.kind === "session") {
            saveSession(outcome.session, storage);
            setState({ status: "signed-in", user: outcome.session.user, token: outcome.session.token });
            return;
          }
          setState({ status: "error", message: outcome.message });
        });
        return;
      }
      // This page already spent it — a second mount inside the StrictMode double-render, or a
      // remount. Re-POSTing would report `code_invalid` for a sign-in that worked, so the code
      // is not touched again and the session the first exchange stored is what gets verified.
      // (Falling through rather than returning matters: `return` here would leave the initial
      // `signing-in` state on screen forever.)
    }

    // No callback, or one this page already spent: restore what this browser remembers, and
    // verify it before believing it.
    const stored = loadSession(storage);
    if (stored === null) {
      setState({ status: "signed-out" });
      return;
    }
    if (!sessionIsFresh(stored)) {
      // Expired on paper: the service would answer 401, so skip the round trip and forget it.
      clearSession(storage);
      setState({ status: "signed-out" });
      return;
    }
    setState({ status: "signing-in" });
    void verifySession(deps, stored).then((outcome) => {
      if (!alive.current) return;
      if (outcome.kind === "valid") {
        saveSession(outcome.session, storage);
        setState({ status: "signed-in", user: outcome.session.user, token: outcome.session.token });
        return;
      }
      if (outcome.kind === "revoked") {
        clearSession(storage);
        setState({ status: "signed-out" });
        return;
      }
      // "Could not ask" is neither. Signing the user out on a network blip would lose a live
      // session; claiming signed-in would show a session nobody verified. The gate shows the
      // error and offers to try again, which is the one truthful option.
      setState({ status: "error", message: outcome.message });
    });
  }, [deps, location, storage, stripCallbackParams]);

  // ---------------------------------------------------------------------------------------
  // Providers: one read per mount (and per explicit refresh). The sign-in screen needs it and
  // nothing else does, so it is not on the critical path of a signed-in page's first paint.
  // ---------------------------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    setProviders((current) => (current.status === "ready" ? current : { status: "loading" }));
    void fetchProviders(deps).then((outcome: ProvidersOutcome) => {
      if (cancelled) return;
      setProviders(
        outcome.kind === "ready"
          ? { status: "ready", providers: outcome.providers, configured: outcome.configured }
          : { status: "failed", message: outcome.message },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [deps, providerEpoch]);

  const refreshProviders = useCallback(() => setProviderEpoch((epoch) => epoch + 1), []);

  /**
   * Go to the account service.
   *
   * A full page load, not a popup and not a `fetch`: the consent screen has to be the top-level
   * document, and popups are blocked by default. The return address is built from the *current*
   * URL plus `surface=workspace`, because this app navigates between surfaces without rewriting
   * the address bar — "where I was" is not in a plain URL.
   */
  const signIn = useCallback(() => {
    if (location === undefined) {
      setState({ status: "error", message: SERVICE_UNREACHABLE_MESSAGE });
      return;
    }
    const returnTo = options.returnTo ?? workspaceReturnTo(location);
    setState({ status: "signing-in" });
    startSignIn(authUrl, returnTo, location);
  }, [authUrl, location, options.returnTo]);

  /**
   * Forget this browser's session first, then ask the service to revoke the token.
   *
   * The order matters and is not an optimisation: the user pressed "sign out" and the local
   * session is what the UI reads, so it goes **whatever** the network does. The revocation is
   * best effort (`endSession` never rejects), and it is sent with the token that was just
   * cleared — captured before the clear, because after it there is nothing to send.
   */
  const signOut = useCallback(() => {
    const session = loadSession(storage);
    clearSession(storage);
    setState({ status: "signed-out" });
    if (session !== null) void endSession(deps, session.token);
  }, [deps, storage]);

  const user = state.status === "signed-in" ? state.user : null;
  const token = state.status === "signed-in" ? state.token : null;
  const error = state.status === "error" ? state.message : null;

  return { state, user, token, error, providers, signIn, signOut, refreshProviders };
}
