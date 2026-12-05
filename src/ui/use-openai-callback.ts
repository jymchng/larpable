/**
 * The OpenAI sign-in's return leg, as a hook the app root mounts once.
 *
 * Modelled on `src/ui/use-auth.ts` because it solves the same three problems the hard way, and
 * they are worth restating for this flow specifically:
 *
 * 1. **The code is spent the moment it is read.** A refresh, a double mount under StrictMode, or
 *    a second tab would each POST the same code, and the second POST fails with a code that
 *    reads as "this sign-in expired" over one that actually worked. A module-level latch spends
 *    it once per code, for the whole page.
 * 2. **The code and the `state` leave the URL.** `?code=…` is a credential in the address bar and
 *    in history; `replaceState` removes it as soon as it is read and keeps every other parameter
 *    (`?surface=settings&section=ai` is a deep link this app honours).
 * 3. **A stored pending-login is the handoff.** The same-origin strategy navigates the page away
 *    and back, so the PKCE verifier cannot live in React state. `loadPendingLogin` reads it, and
 *    **its absence is a clear failure** — a code with no verifier cannot be exchanged, and saying
 *    so beats sending it and printing the endpoint's `invalid_grant`.
 *
 * What it deliberately does *not* do: show anything. The result is published as state and `App`
 * turns it into one toast; the callback page is the ordinary app, and a dedicated "signing in…"
 * screen would be a flash of nothing on a flow that takes one request.
 *
 * **It must be mounted at the app root, not in the settings panel.** The flow navigates the whole
 * page to OpenAI, so it returns on `/auth/callback` with no surface chosen — a hook living in the
 * panel that offers the button would never run on the one navigation it exists for, and the code
 * would stay in the address bar. `src/ui/App.tsx` mounts it; the panel only reads the session.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { callbackFromLocation, completeOpenAISignIn, stripCallbackParams } from "@/ui/openai-callback";
import { clearPendingLogin, loadPendingLogin, saveOpenAISession } from "@/llm/openai-session";

/** One code, one exchange, for the life of the page. */
let spentCode: string | null = null;

/** Test-only: forget that a code was spent. */
export function resetOpenAICallbackLatch(): void {
  spentCode = null;
}

export type OpenAICallbackState =
  | { status: "idle" }
  | { status: "exchanging" }
  | { status: "signed-in"; email: string }
  | { status: "failed"; message: string };

export interface UseOpenAICallbackOptions {
  /** Read instead of `window.location`, for tests. */
  location?: { pathname: string; search: string };
  /** Called after a success or a failure, so a caller can react (App raises a toast). */
  onSettled?: (state: OpenAICallbackState) => void;
  /** Injected for tests. */
  fetch?: typeof fetch;
  now?: () => number;
}

export interface OpenAICallbackControl {
  state: OpenAICallbackState;
  /** Dismiss the sentence once it has been read. */
  acknowledge: () => void;
  /** Re-read the session after a sign-in started elsewhere (a helper window, another tab). */
  refresh: () => void;
}

/**
 * Remove the callback parameters from the address bar without a history entry.
 *
 * Exported and pure so the behaviour is testable: a lost deep link is silent otherwise.
 */
export function stripCallbackFromAddress(history: { replaceState(data: unknown, unused: string, url?: string): void }, location: { pathname: string; search: string; hash: string }): void {
  const next = stripCallbackParams(location.search);
  if (next === location.search) return;
  try {
    history.replaceState(null, "", `${location.pathname}${next}${location.hash}`);
  } catch {
    // A browser that refuses `replaceState` still has a working session; the address bar keeps
    // the code until the next navigation, which is a smaller problem than a crash here.
  }
}

export function useOpenAICallback(options: UseOpenAICallbackOptions = {}): OpenAICallbackControl {
  const [state, setState] = useState<OpenAICallbackState>({ status: "idle" });
  const started = useRef(false);

  const settle = useCallback(
    (next: OpenAICallbackState) => {
      setState(next);
      options.onSettled?.(next);
    },
    // `onSettled` is read through a ref-like closure; the effect below runs once by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    if (started.current) return;
    const location =
      options.location ?? (typeof window === "undefined" ? null : { pathname: window.location.pathname, search: window.location.search });
    if (location === null) return;
    const callback = callbackFromLocation(location);
    if (callback === null) return;
    started.current = true;

    // Spent before the exchange, so a second mount in the same page cannot repeat it.
    const key = `${callback.state}:${callback.code ?? callback.error ?? ""}`;
    if (spentCode === key) return;
    spentCode = key;

    if (typeof window !== "undefined") {
      stripCallbackFromAddress(window.history, { ...location, hash: window.location.hash });
    }

    if (callback.error !== undefined) {
      clearPendingLogin();
      settle({
        status: "failed",
        message: callback.errorDescription ?? `OpenAI reported "${callback.error}", so the sign-in did not complete.`,
      });
      return;
    }

    const pending = loadPendingLogin();
    if (pending === null) {
      // The verifier is what makes the code usable, and there is none: either the flow was
      // started on a different origin (a deployed page, an `127.0.0.1` page opened from a
      // `localhost` link) or it expired. Refusing here is the clear error.
      settle({
        status: "failed",
        message:
          "This sign-in came back without the request that started it, so it cannot be completed. Start the sign-in again from Settings → AI, from the same address you are on now.",
      });
      return;
    }
    if (pending.state !== callback.state) {
      // A callback for a different attempt: refuse rather than exchange a code we do not hold
      // the verifier for. The slot is left alone so the *right* callback can still finish.
      settle({
        status: "failed",
        message: "This sign-in does not match the one in progress, so it was ignored. Start it again from Settings → AI.",
      });
      return;
    }

    settle({ status: "exchanging" });
    void completeOpenAISignIn(callback, {
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.now === undefined ? {} : { now: options.now }),
    }).then((result) => {
      clearPendingLogin();
      if (result.kind === "signed-in") {
        saveOpenAISession(result.session);
        settle({ status: "signed-in", email: result.session.email });
        return;
      }
      settle({
        status: "failed",
        message: result.kind === "redirecting" ? "The sign-in is still in progress." : result.message,
      });
    });
    // Once per page: `started.current` and the latch both guard it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const acknowledge = useCallback(() => setState({ status: "idle" }), []);

  const refresh = useCallback(() => {
    setState({ status: "idle" });
  }, []);

  return { state, acknowledge, refresh };
}
