/**
 * The in-app route that receives OpenAI's sign-in callback when this page is on `127.0.0.1`.
 *
 * ## Why this works, and why it is the primary path
 *
 * Measured (`docs/openai-oauth.md` §1): the authorization endpoint accepts
 * `http://127.0.0.1:<any port>/auth/callback`. So a page served from `http://127.0.0.1:5173` can
 * be its own callback — no second process, no port to free, no cross-context handoff, and
 * therefore no way for the PKCE verifier and the code to end up in different browsing contexts.
 *
 * That is strictly better than the helper whenever it is available, so it is tried first and the
 * helper only covers what it cannot: a page on `localhost:` (whose ports are not known to be
 * flexible) or a deployed origin (which cannot serve a loopback callback at all).
 * `chooseCallbackStrategy` in `src/lib/openai-oauth-protocol.ts` makes that choice from
 * `location`, and it is tested directly.
 *
 * ## The shape of the page
 *
 * There is no separate callback document. The dev server serves the SPA for any path, so
 * `/auth/callback?code=…&state=…` boots the ordinary app, and this module — mounted by the app
 * root — reads the query string, hands `{code, state}` to {@link completeOpenAISignIn} and then
 * **strips the parameters with `replaceState`**. That strip matters for two reasons beyond
 * tidiness: the authorization code must not survive in the address bar, history or a shared
 * link, and a reload must not re-submit a code that has already been exchanged (which the token
 * endpoint would refuse, and which would look like a broken sign-in).
 */

import { OPENAI_CALLBACK_PATH, parseCallback } from "@/lib/openai-oauth-protocol";
import { exchangeAuthorizationCode, type SignInResult } from "@/llm/openai-signin";

/** The parameters the callback carries, which must not outlive the exchange. */
export const CALLBACK_PARAMS: readonly string[] = ["code", "state", "error", "error_description"];

/**
 * The same search string with the callback's parameters removed.
 *
 * Returned as `""` or `"?..."`. Every other parameter is kept and its order preserved: this app
 * honours deep links like `?surface=settings&section=ai`, and arriving back from a sign-in must
 * not be a reason to forget one.
 */
export function stripCallbackParams(search: string): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  for (const name of CALLBACK_PARAMS) params.delete(name);
  const remaining = params.toString();
  return remaining === "" ? "" : `?${remaining}`;
}

/**
 * Whether this location is OpenAI's callback, and which one it would be.
 *
 * Deliberately strict about the path: `/auth/callback` exactly. A looser match would let a deep
 * link that happened to carry a `code` parameter be exchanged as if it were a callback.
 */
export function callbackFromLocation(location: { pathname: string; search: string }): { state: string; code?: string; error?: string; errorDescription?: string } | null {
  if (location.pathname !== OPENAI_CALLBACK_PATH) return null;
  return parseCallback(`/auth/callback${location.search}`);
}

export interface CompleteSignInDeps {
  fetch?: typeof fetch;
  storage?: Parameters<typeof exchangeAuthorizationCode>[0]["store"];
  now?: () => number;
}

/**
 * Exchange the callback's code for a session, then leave the page in a state the user can use.
 *
 * `onDone` receives the outcome rather than an exception, because every failure here has a
 * sentence the panel shows (an expired code, a cancelled consent, a helper that is not running)
 * and none of them is a programming error.
 */
export async function completeOpenAISignIn(
  callback: { state: string; code?: string; error?: string; errorDescription?: string },
  deps: CompleteSignInDeps = {},
): Promise<SignInResult> {
  if (callback.error !== undefined) {
    return {
      kind: "failed",
      message: callback.errorDescription ?? `OpenAI reported "${callback.error}", so the sign-in did not complete.`,
    };
  }
  if (callback.code === undefined) {
    return { kind: "failed", message: "The sign-in callback carried no code, so there was nothing to exchange." };
  }
  return exchangeAuthorizationCode({
    code: callback.code,
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    ...(deps.storage === undefined ? {} : { store: deps.storage }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
}
