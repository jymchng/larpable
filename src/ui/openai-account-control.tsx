/**
 * The ChatGPT account control: sign in, see who is signed in, sign out.
 *
 * This is the one surface that can *change* the account, so it is where the honesty about what
 * the feature is lives. Three sentences matter and are not decoration:
 *
 * - **What it does**: uses the inference the user's ChatGPT Plus/Pro subscription already pays
 *   for, instead of a per-token API key.
 * - **What it is not**: an OpenAI-sanctioned integration. It signs in through the Codex CLI's
 *   own OAuth client — the only one whose redirect URI an endpoint accepts — so it can stop
 *   working without notice, and the panel says so rather than implying a partnership.
 * - **Where the token goes**: this browser's storage, sent to OpenAI and to nothing else. It is
 *   the same sentence the API-key field uses, because a subscription token is not safer than a
 *   key and pretending otherwise would be the lie.
 *
 * The plan type is shown as *information*. It comes from the id_token the browser holds, so it
 * is editable by the person reading it; nothing here gates a capability on it.
 *
 * Test hooks follow the panel's conventions (`settings-sign-in`, `settings-sign-out`,
 * `settings-account-note`) so the existing settings tests extend rather than fork.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { KeyRound, LogOut, RefreshCw, UserRound } from "lucide-react";

import { IconButton } from "@/ui/components/icon-button";
import { Button } from "@/ui/components/button";
import { cn } from "@/lib/utils";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";
import type { OpenAISession } from "@/llm/openai-oauth";
import {
  OPENAI_CODEX_MODELS_PATH,
  redactToken,
} from "@/llm/openai-oauth";
import {
  clearOpenAISession,
  loadOpenAISession,
  saveOpenAISession,
  type SessionStore,
} from "@/llm/openai-session";
import { refreshOpenAISession, signInWithOpenAI, signOutOfOpenAI, type SignInResult } from "@/llm/openai-signin";
import type { ModelCatalog } from "@/llm/settings";

/** The state the control paints. Modelled as one value so an impossible pair cannot be shown. */
type AccountState =
  | { kind: "anonymous" }
  | { kind: "signed-in"; session: OpenAISession }
  /** A sign-in or refresh is in flight. `message` is what is happening, not an error. */
  | { kind: "working"; message: string }
  | { kind: "error"; message: string; session: OpenAISession | null };

export interface OpenAIAccountControlProps {
  /** Notified when the session changes, so the model catalogue can be re-read. */
  onSessionChange?: (session: OpenAISession | null) => void;
  /** Injected for tests. */
  store?: SessionStore | null;
  className?: string;
}

/**
 * The models this account may use, from the endpoint that knows.
 *
 * Asked with the same bearer and account id the provider uses, because the catalogue is
 * **per account**: measured, a ChatGPT Plus account is offered twelve ids, none of which are the
 * per-token API's `gpt-4o-mini`. Offering a stale hard-coded list would produce "model_not_found"
 * on the first turn, which reads as an app bug.
 */
export async function discoverChatGPTModels(session: OpenAISession, fetcher: typeof fetch = fetch): Promise<ModelCatalog> {
  try {
    const response = await fetcher(`${OPENAI_CODEX_MODELS_PATH}?client_version=larpable`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        "chatgpt-account-id": session.accountId,
        originator: "larpable",
        accept: "application/json",
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return { ids: [], fallback: true };
    const payload: unknown = await response.json();
    if (typeof payload !== "object" || payload === null || !Array.isArray((payload as { models?: unknown }).models)) {
      return { ids: [], fallback: true };
    }
    const ids = [
      ...new Set(
        (payload as { models: unknown[] }).models.flatMap((item) => {
          if (typeof item !== "object" || item === null) return [];
          const slug = (item as { slug?: unknown }).slug;
          return typeof slug === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(slug) ? [slug] : [];
        }),
      ),
    ];
    return ids.length > 0 ? { ids, fallback: false } : { ids: [], fallback: true };
  } catch {
    return { ids: [], fallback: true };
  }
}

export function OpenAIAccountControl({ onSessionChange, store, className }: OpenAIAccountControlProps): ReactNode {
  const [state, setState] = useState<AccountState>(() => {
    const session = loadOpenAISession(store === undefined ? undefined : store);
    return session === null ? { kind: "anonymous" } : { kind: "signed-in", session };
  });

  /**
   * The return leg lives in `App`, not here, and this control reads rather than exchanges.
   *
   * The flow navigates the page to OpenAI and back, so it returns on `/auth/callback` — a surface
   * where this panel is very likely **not** mounted, because nothing has asked for Settings yet.
   * A hook mounted here would therefore miss the one navigation it exists for and leave the code
   * sitting in the address bar unexchanged. `App` mounts it once, spends the code and raises the
   * outcome as a toast; this control's `useState` initialiser then reads the session that
   * resulted, which happens when the user opens Settings → AI to see it.
   */

  // Report the initial session once, so the panel can fetch the catalogue without the user
  // having to sign in again on every mount.
  useEffect(() => {
    onSessionChange?.(state.kind === "signed-in" ? state.session : null);
    // Only on mount and when the session identity changes; a `working` state must not re-fire.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.kind === "signed-in" ? state.session.accountId : null]);

  const signIn = useCallback(() => {
    setState({ kind: "working", message: "Waiting for the OpenAI sign-in window…" });
    void signInWithOpenAI(store === undefined ? {} : { store }).then(
      (result: SignInResult) => {
        switch (result.kind) {
          case "signed-in":
            setState({ kind: "signed-in", session: result.session });
            onSessionChange?.(result.session);
            return;
          case "redirecting":
            // The callback comes back to this page (`/auth/callback`), which finishes the flow
            // and remounts the panel with a session. Saying so is better than a spinner that
            // would never resolve.
            setState({
              kind: "working",
              message: "Finish signing in in the window that opened, and you will come back here signed in.",
            });
            return;
          default:
            setState({ kind: "error", message: result.message, session: loadOpenAISession(store === undefined ? undefined : store) });
        }
      },
      (cause: unknown) => {
        setState({
          kind: "error",
          message: cause instanceof Error ? cause.message : String(cause),
          session: loadOpenAISession(store === undefined ? undefined : store),
        });
      },
    );
  }, [onSessionChange, store]);

  const signOut = useCallback(() => {
    signOutOfOpenAI(store === undefined ? undefined : store);
    setState({ kind: "anonymous" });
    onSessionChange?.(null);
  }, [onSessionChange, store]);

  const refresh = useCallback(() => {
    const session = loadOpenAISession(store === undefined ? undefined : store);
    if (session === null) {
      setState({ kind: "anonymous" });
      return;
    }
    setState({ kind: "working", message: "Renewing the OpenAI session…" });
    void refreshOpenAISession(session, store === undefined ? null : store).then((outcome) => {
      if (outcome.kind === "refreshed") {
        saveOpenAISession(outcome.session, store === undefined ? undefined : store);
        setState({ kind: "signed-in", session: outcome.session });
        onSessionChange?.(outcome.session);
        return;
      }
      if (outcome.kind === "reauthenticate") {
        // The session was already cleared by `refreshOpenAISession`, so the state must follow.
        clearOpenAISession(store === undefined ? null : store);
        setState({
          kind: "error",
          message: `${outcome.reason} Sign in again.`,
          session: null,
        });
        onSessionChange?.(null);
        return;
      }
      setState({ kind: "error", message: `${outcome.reason} You can try renewing again.`, session });
    });
  }, [onSessionChange, store]);

  const session = state.kind === "signed-in" ? state.session : state.kind === "error" ? state.session : null;

  return (
    <div data-testid="settings-openai-account" className={cn("space-y-1 border-t pt-1.5", className)}>
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-muted-foreground text-[10px] max-lg:text-xs font-semibold tracking-[0.1em] uppercase">
          ChatGPT account
        </span>
        {session === null ? (
          <Button
            type="button"
            data-testid="settings-sign-in"
            onClick={signIn}
            disabled={state.kind === "working"}
            className={cn("h-8 gap-1 px-2 text-[11px] max-lg:text-xs", TOUCH_TARGET_BLOCK)}
          >
            <KeyRound aria-hidden="true" className="size-3.5" />
            {state.kind === "working" ? "Signing in…" : "Sign in"}
          </Button>
        ) : (
          <div className="flex items-center gap-1">
            <IconButton
              testId="settings-account-refresh"
              label="Renew the OpenAI session"
              hint="Refresh the access token before it expires"
              tone="muted"
              onClick={refresh}
              disabled={state.kind === "working"}
            >
              <RefreshCw aria-hidden="true" />
            </IconButton>
            <Button
              type="button"
              data-testid="settings-sign-out"
              onClick={signOut}
              className={cn("h-8 gap-1 px-2 text-[11px] max-lg:text-xs", TOUCH_TARGET_BLOCK)}
            >
              <LogOut aria-hidden="true" className="size-3.5" />
              Sign out
            </Button>
          </div>
        )}
      </div>

      {session === null ? (
        <p data-testid="settings-account-note" className="text-muted-foreground text-[11px] max-lg:text-xs">
          {state.kind === "error"
            ? state.message
            : state.kind === "working"
              ? state.message
              : "Use the inference your ChatGPT Plus or Pro subscription already pays for, instead of a per-token API key. Sign-in happens through OpenAI's own page; Larpable never sees your password. Needs a local helper on 127.0.0.1:1455 — `bun run dev` starts it."}
        </p>
      ) : (
        <>
          <p data-testid="settings-account-note" className="text-muted-foreground text-[11px] max-lg:text-xs">
            <UserRound aria-hidden="true" className="mr-1 inline size-3" />
            Signed in as <span className="text-foreground font-medium">{session.email.length > 0 ? session.email : "your OpenAI account"}</span>
            {session.planType.length > 0 ? ` · ${session.planType} plan` : ""}
            {" · token "}
            <span className="font-mono">{redactToken(session.accessToken)}</span>
            {". Kept in this browser only, sent to OpenAI and to nothing else."}
          </p>
          {state.kind === "working" ? (
            <p data-testid="settings-account-status" className="text-muted-foreground text-[11px] max-lg:text-xs">
              {state.message}
            </p>
          ) : null}
          {state.kind === "error" ? (
            <p data-testid="settings-account-problem" className="text-destructive text-[11.5px] max-lg:text-xs">
              {state.message}
            </p>
          ) : null}
        </>
      )}

      {/* Said every time, because it is the part a user would otherwise discover by being
          surprised: this is not an OpenAI feature, and it can break. */}
      <p data-testid="settings-account-caveat" className="text-muted-foreground text-[10.5px] max-lg:text-xs">
        Not an OpenAI-sanctioned integration: it uses the Codex client&apos;s sign-in, which only accepts a
        fixed localhost callback, so it needs the helper and can stop working without notice. The Default
        provider needs no account.
      </p>
    </div>
  );
}
