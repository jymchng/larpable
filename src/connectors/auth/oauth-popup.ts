/**
 * Runs the OAuth authorization step in a popup (PRD 05 §6.2).
 *
 * The vault does everything secret (discovery, PKCE, token exchange); this module only opens a
 * window at the authorization URL and carries the callback's `{ state, code }` back to the vault.
 * That pair is useless without the PKCE verifier, which never leaves the vault.
 *
 * **Two return channels, because of COOP.** Larpable is served with
 * `Cross-Origin-Opener-Policy: same-origin` (+ COEP; needed for `SharedArrayBuffer`, see
 * `netlify.toml` and `src/lib/dev-server.ts`). When the popup navigates to the provider (a
 * different origin, usually without that header) the browser moves it to a new browsing-context
 * group, and again when the provider redirects back to our callback page. After that,
 * `window.opener` is `null` in the callback page and this window's handle reports
 * `popup.closed === true` even though the popup is open. So:
 *
 * 1. `window.postMessage` from `opener` is used when it still works (no COOP, e.g. some dev
 *    setups). It is accepted only with `event.origin === location.origin` **and**
 *    `event.source === popup`.
 * 2. `BroadcastChannel("larpable-oauth")` is the fallback that works under COOP. It is
 *    same-origin only, but any same-origin context can listen — including the same-origin
 *    preview iframe. That is why only `{ state, code, error, iss }` is sent: the code is bound to
 *    the PKCE verifier held in the vault, and the `state` is single-use, so a listener learns
 *    nothing it can redeem. A BroadcastChannel message has no `source` to check, so validation
 *    rests on the single-use `state` (checked here and again, authoritatively, in the vault).
 *
 * Because `popup.closed` is unreliable under COOP, "the user closed the popup" is detected only
 * when the page is *not* cross-origin isolated; otherwise the flow ends on success, the timeout
 * (default 5 min) or the caller's `AbortSignal` (the UI's Cancel button).
 */

import { ConnectorError } from "../core/errors";
import type { OAuthVault } from "../core/types";

export const OAUTH_CALLBACK_MESSAGE_TYPE = "larpable-oauth-callback";
export const OAUTH_BROADCAST_CHANNEL = "larpable-oauth";
export const DEFAULT_POPUP_TIMEOUT_MS = 5 * 60_000;
const CLOSED_POLL_MS = 500;
const MAX_FIELD_LENGTH = 4096;

/** The callback page served from `public/oauth/callback.html`. */
export function defaultRedirectUri(): string {
  return `${location.origin}/oauth/callback.html`;
}

export interface PopupHandle {
  closed: boolean;
  close(): void;
  location: { href: string } | Location;
}

export interface AuthorizeInPopupInput {
  vault: OAuthVault;
  connectionId: string;
  serverUrl: string;
  scopes?: readonly string[];
  clientId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  openWindow?: (url: string) => Window | PopupHandle | null;
  redirectUri?: string;
  /**
   * Treat `popup.closed` as "the user closed the popup". Defaults to `!crossOriginIsolated`,
   * because under COOP the handle reports closed as soon as the popup leaves our origin.
   */
  detectClose?: boolean;
}

interface CallbackPayload {
  state: string;
  code?: string;
  error?: string;
  errorDescription?: string;
  iss?: string;
}

function field(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value.slice(0, MAX_FIELD_LENGTH) : undefined;
}

/** Parse a callback message, or `undefined` if it is not one. */
export function parseCallbackMessage(data: unknown): CallbackPayload | undefined {
  if (data === null || typeof data !== "object") return undefined;
  const record = data as Record<string, unknown>;
  if (record.type !== OAUTH_CALLBACK_MESSAGE_TYPE) return undefined;
  const state = field(record.state);
  if (state === undefined) return undefined;
  const code = field(record.code);
  const error = field(record.error);
  const errorDescription = field(record.error_description);
  const iss = field(record.iss);
  return {
    state,
    ...(code === undefined ? {} : { code }),
    ...(error === undefined ? {} : { error }),
    ...(errorDescription === undefined ? {} : { errorDescription }),
    ...(iss === undefined ? {} : { iss }),
  };
}

function defaultOpen(url: string): Window | null {
  return window.open(url, "larpable-oauth", "popup,width=520,height=720");
}

/**
 * Authorize a connection in a popup. Call it directly from a click handler: the popup is opened
 * synchronously, before any `await`, so the browser attributes it to the user's gesture.
 */
export function authorizeInPopup(input: AuthorizeInPopupInput): Promise<{ expiresAt?: number; scopes?: readonly string[] }> {
  // Synchronously, first: anything after an await is no longer a user gesture.
  const popup = (input.openWindow ?? defaultOpen)("about:blank");
  if (popup === null || popup === undefined) {
    return Promise.reject(
      new ConnectorError(
        "AUTH_REQUIRED",
        "The sign-in window was blocked. Allow popups for this site in your browser, then try connecting again.",
      ),
    );
  }

  return new Promise((resolve, reject) => {
    const { vault, signal } = input;
    const timeoutMs = input.timeoutMs ?? DEFAULT_POPUP_TIMEOUT_MS;
    const detectClose =
      input.detectClose ?? (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated !== true;
    let state: string | undefined;
    let settled = false;
    let completing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    let channel: BroadcastChannel | undefined;

    const closePopup = () => {
      try {
        popup.close();
      } catch {
        // Already gone or severed by COOP.
      }
    };

    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (poll !== undefined) clearInterval(poll);
      signal?.removeEventListener("abort", onAbort);
      if (typeof window !== "undefined") window.removeEventListener("message", onWindowMessage);
      channel?.close();
      channel = undefined;
    };

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (state !== undefined && !completing) vault.abandonOAuth(state);
      closePopup();
      reject(error);
    };

    const complete = (payload: CallbackPayload) => {
      if (settled || completing || state === undefined || payload.state !== state) return;
      completing = true;
      cleanup();
      closePopup();
      vault
        .completeOAuth({
          state: payload.state,
          ...(payload.code === undefined ? {} : { code: payload.code }),
          ...(payload.error === undefined ? {} : { error: payload.error }),
          ...(payload.errorDescription === undefined ? {} : { errorDescription: payload.errorDescription }),
          ...(payload.iss === undefined ? {} : { iss: payload.iss }),
        })
        .then(
          (result) => {
            settled = true;
            resolve({
              ...(result.expiresAt === undefined ? {} : { expiresAt: result.expiresAt }),
              ...(result.scopes === undefined ? {} : { scopes: result.scopes }),
            });
          },
          (error: unknown) => {
            settled = true;
            reject(error instanceof Error ? error : new ConnectorError("AUTH_REQUIRED"));
          },
        );
    };

    function onWindowMessage(event: MessageEvent) {
      if (event.origin !== location.origin) return;
      if (event.source !== (popup as unknown)) return;
      const payload = parseCallbackMessage(event.data);
      if (payload !== undefined) complete(payload);
    }

    function onAbort() {
      fail(new ConnectorError("CANCELLED", "The sign-in was cancelled."));
    }

    if (signal?.aborted === true) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      fail(new ConnectorError("TIMEOUT", "The sign-in took too long. Try connecting again."));
    }, timeoutMs);

    const redirectUri = input.redirectUri ?? defaultRedirectUri();
    vault
      .beginOAuth({
        connectionId: input.connectionId,
        serverUrl: input.serverUrl,
        redirectUri,
        ...(input.scopes === undefined ? {} : { scopes: input.scopes }),
        ...(input.clientId === undefined ? {} : { clientId: input.clientId }),
        ...(signal === undefined ? {} : { signal }),
      })
      .then(
        ({ authorizationUrl, state: begun }) => {
          if (settled) {
            vault.abandonOAuth(begun);
            return;
          }
          state = begun;
          const target = new URL(authorizationUrl);
          if (target.protocol !== "https:" && target.protocol !== "http:") {
            fail(new ConnectorError("AUTH_REQUIRED", "The authorization server returned an unusable sign-in address."));
            return;
          }
          if (typeof window !== "undefined") window.addEventListener("message", onWindowMessage);
          if (typeof BroadcastChannel !== "undefined") {
            channel = new BroadcastChannel(OAUTH_BROADCAST_CHANNEL);
            channel.onmessage = (event: MessageEvent) => {
              const payload = parseCallbackMessage(event.data);
              if (payload !== undefined) complete(payload);
            };
          }
          try {
            popup.location.href = target.href;
          } catch {
            fail(new ConnectorError("AUTH_REQUIRED", "The sign-in window could not be opened. Try connecting again."));
            return;
          }
          if (detectClose) {
            poll = setInterval(() => {
              if (popup.closed) fail(new ConnectorError("CANCELLED", "The sign-in window was closed before authorization finished."));
            }, CLOSED_POLL_MS);
          }
        },
        (error: unknown) => {
          fail(error instanceof Error ? error : new ConnectorError("AUTH_REQUIRED"));
        },
      );
  });
}
