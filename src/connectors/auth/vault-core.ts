/**
 * The credential vault's logic (PRD 05 §6.2, §12), independent of how it is hosted.
 *
 * In the app this runs inside a dedicated Web Worker (`vault-worker.ts`); tests and non-worker
 * environments run it in-process (`createInProcessVault`). Either way it is the only code that
 * ever holds a {@link ConnectorCredential}:
 *
 * - An API key is handed in once (`store`) and never handed back.
 * - OAuth tokens are *created* here (code exchange) and refreshed here; they never exist on the
 *   main thread.
 * - Every use goes through {@link VaultCore.request}, which enforces the URL policy, attaches the
 *   credential only for the origins it was issued for, strips caller-supplied credential
 *   headers, refuses redirects, and bounds time and response size.
 *
 * **Nothing is persisted.** The default store is a `Map`. A same-origin preview iframe (see
 * `docs/security.md`) can read localStorage, sessionStorage, IndexedDB, Cache Storage and window
 * globals, so persistence would hand credentials to generated code. The cost is that
 * connections must be re-authorized after a reload. PRD §12.2 forbids pretending otherwise.
 */

import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  registerClient,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { checkResourceAllowed } from "@modelcontextprotocol/sdk/shared/auth-utils.js";

import { ConnectorError, isAbortError, normalizeError, recoveryFor, sanitizeText } from "../core/errors";
import type {
  ConnectorCredential,
  CredentialStatus,
  CredentialStore,
  OAuthVault,
  RequestLimits,
} from "../core/types";
import { validateServerUrl } from "../net/url-policy";
import { buildAuthorizationHeaderValue, isHeaderToken } from "./api-key";
import { codeChallengeS256, generateCodeVerifier, generateState, type RandomFill } from "./pkce";

export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
/** Refresh this long before the access token's stated expiry. */
export const REFRESH_SKEW_MS = 60_000;
/** How long an authorization started by `beginOAuth` may stay pending. */
export const PENDING_AUTHORIZATION_TTL_MS = 10 * 60_000;
const MAX_PENDING_AUTHORIZATIONS = 16;
const OAUTH_TIMEOUT_MS = 30_000;
const OAUTH_MAX_BYTES = 1024 * 1024;
const REVOKE_TIMEOUT_MS = 10_000;

/** Response headers a connector client may see. Everything else is dropped. */
export const RESPONSE_HEADER_ALLOWLIST: readonly string[] = [
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
  "retry-after",
  "www-authenticate",
  "content-length",
  "last-event-id",
];

/** Request headers that carry credentials; a caller can never set them. */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];

/** Header names an API key may not be attached as (they would break or subvert the request). */
const FORBIDDEN_CREDENTIAL_HEADER_NAMES = new Set([
  "cookie",
  "set-cookie",
  "host",
  "origin",
  "referer",
  "content-length",
  "content-type",
  "transfer-encoding",
  "connection",
  "mcp-session-id",
  "mcp-protocol-version",
]);

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

export type OAuthBeginInput = Parameters<OAuthVault["beginOAuth"]>[0];
export type OAuthCompleteInput = Parameters<OAuthVault["completeOAuth"]>[0];
export type OAuthCompleteResult = Awaited<ReturnType<OAuthVault["completeOAuth"]>>;
export type VaultRequestInit = RequestInit & RequestLimits;

/** The vault's operations, minus worker plumbing. `request` is what `fetchFor(id)` calls. */
export interface VaultCore {
  store(connectionId: string, credential: ConnectorCredential): Promise<void>;
  status(connectionId: string): Promise<CredentialStatus>;
  request(connectionId: string, url: string, init?: VaultRequestInit): Promise<Response>;
  refresh(connectionId: string): Promise<CredentialStatus>;
  revoke(connectionId: string): Promise<void>;
  delete(connectionId: string): Promise<void>;
  rename(fromConnectionId: string, toConnectionId: string): Promise<void>;
  beginOAuth(input: OAuthBeginInput): Promise<{ authorizationUrl: string; state: string }>;
  completeOAuth(input: OAuthCompleteInput): Promise<OAuthCompleteResult>;
  abandonOAuth(state: string): void;
}

export interface VaultCoreOptions {
  fetch: typeof fetch;
  now?: () => number;
  allowLocalNetwork?: boolean;
  store?: CredentialStore;
  /** Random source for PKCE verifiers and `state` (tests make it deterministic). */
  random?: RandomFill;
}

/** The default — and, in the app, only — credential store: process memory. */
export function createMemoryCredentialStore(): CredentialStore {
  const map = new Map<string, ConnectorCredential>();
  return {
    get: (id) => Promise.resolve(map.get(id) ?? null),
    set: (id, credential) => {
      map.set(id, credential);
      return Promise.resolve();
    },
    delete: (id) => {
      map.delete(id);
      return Promise.resolve();
    },
  };
}

type OAuthCredential = Extract<ConnectorCredential, { kind: "oauth" }>;

interface AuthServerInfo {
  /** RFC 8414 issuer, when metadata was found. */
  issuer?: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  revocationEndpoint?: string;
  authMethods?: readonly string[];
  issParameterSupported: boolean;
}

interface PendingAuthorization {
  connectionId: string;
  verifier: string;
  redirectUri: string;
  expiresAt: number;
  clientId: string;
  server: AuthServerInfo;
  resource: string;
  serverOrigin: string;
}

interface TokenResponse {
  accessToken: string;
  tokenType: string;
  expiresIn?: number;
  refreshToken?: string;
  scope?: string;
}

function trimSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

function oauthTokenError(error: string, description: string | undefined, status: number): Error {
  const e = new Error(description === undefined ? error : `${error}: ${description}`);
  (e as Error & { oauthError?: string; status?: number }).oauthError = error;
  (e as Error & { status?: number }).status = status;
  return e;
}

function oauthErrorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const own = (error as { oauthError?: unknown }).oauthError;
  if (typeof own === "string") return own;
  // The SDK's OAuthError subclasses expose `errorCode`.
  const sdk = (error as { errorCode?: unknown }).errorCode;
  return typeof sdk === "string" ? sdk : undefined;
}

export function createVaultCore(options: VaultCoreOptions): VaultCore {
  const baseFetch = options.fetch;
  const now = options.now ?? (() => Date.now());
  const allowLocalNetwork = options.allowLocalNetwork === true;
  const store = options.store ?? createMemoryCredentialStore();
  const random = options.random;

  /** Every secret the vault holds, for exact-value redaction of diagnostics. */
  const knownSecrets = new Map<string, readonly string[]>();
  /** Bumped on every write to a connection's slot, so a late refresh cannot resurrect it. */
  const generations = new Map<string, number>();
  const refreshes = new Map<string, Promise<OAuthCredential>>();
  const pending = new Map<string, PendingAuthorization>();
  /** Dynamically registered clients, per (authorization server, redirect URI). Memory only. */
  const registeredClients = new Map<string, string>();

  const allSecrets = (extra: readonly string[] = []): string[] => {
    const out: string[] = [...extra];
    for (const secrets of knownSecrets.values()) out.push(...secrets);
    return out;
  };

  const secretsOf = (credential: ConnectorCredential): string[] =>
    credential.kind === "api_key"
      ? [credential.secret]
      : [credential.accessToken, ...(credential.refreshToken === undefined ? [] : [credential.refreshToken])];

  /** Normalize any failure to a ConnectorError whose text cannot contain a known secret. */
  const scrub = (error: unknown, extra: readonly string[] = [], fallback?: ConnectorError["code"]): ConnectorError => {
    const secrets = allSecrets(extra);
    let input = error;
    if (error instanceof Error && !(error instanceof ConnectorError) && !isAbortError(error)) {
      const message = sanitizeText(error.message, secrets);
      input = error instanceof TypeError ? new TypeError(message) : new Error(message);
      if (error.name === "TimeoutError") (input as Error).name = "TimeoutError";
    }
    const c = normalizeError(input, fallback);
    return new ConnectorError(c.code, sanitizeText(c.message, secrets), {
      ...(c.details === undefined ? {} : { details: sanitizeText(c.details, secrets) }),
      ...(c.recovery === undefined ? {} : { recovery: c.recovery }),
      ...(c.retryAfterMs === undefined ? {} : { retryAfterMs: c.retryAfterMs }),
      ...(c.status === undefined ? {} : { status: c.status }),
    });
  };

  const bump = (id: string): number => {
    const next = (generations.get(id) ?? 0) + 1;
    generations.set(id, next);
    return next;
  };

  const write = async (id: string, credential: ConnectorCredential): Promise<void> => {
    bump(id);
    await store.set(id, credential);
    knownSecrets.set(id, secretsOf(credential));
  };

  const erase = async (id: string): Promise<void> => {
    bump(id);
    await store.delete(id);
    knownSecrets.delete(id);
  };

  const checkUrl = (raw: string): URL => {
    const result = validateServerUrl(raw, { allowLocalNetwork });
    if (!result.ok) {
      throw new ConnectorError("CONNECTION_FAILED", `This address cannot be used: ${result.reason}`);
    }
    return result.url;
  };

  // -------------------------------------------------------------------------------------------
  // Guarded network exchange: policy, no ambient credentials, no redirects, time and size bounds
  // -------------------------------------------------------------------------------------------

  interface Exchange {
    signal: AbortSignal;
    done: () => void;
    abort: () => void;
    mapError: (error: unknown) => unknown;
  }

  const startExchange = (callerSignal: AbortSignal | null | undefined, timeoutMs: number): Exchange => {
    if (callerSignal?.aborted === true) throw abortError();
    const controller = new AbortController();
    let timedOut = false;
    let finished = false;
    const onAbort = () => controller.abort(abortError());
    callerSignal?.addEventListener("abort", onAbort, { once: true });
    const timer =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort(new DOMException("The request timed out.", "TimeoutError"));
          }, timeoutMs)
        : undefined;
    const done = () => {
      if (finished) return;
      finished = true;
      if (timer !== undefined) clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onAbort);
    };
    return {
      signal: controller.signal,
      done,
      abort: () => {
        done();
        controller.abort(abortError());
      },
      mapError: (error) => {
        if (timedOut) {
          return new ConnectorError("TIMEOUT", `The service did not respond within ${String(Math.round(timeoutMs / 1000))} s.`, {
            recovery: { kind: "retry" },
          });
        }
        if (callerSignal?.aborted === true || isAbortError(error)) return abortError();
        return error;
      },
    };
  };

  /** Wrap a response's body so it streams incrementally but errors past `maxBytes`. */
  const limitBody = (response: Response, maxBytes: number, exchange: Exchange, filterHeaders: boolean): Response => {
    const headers = filterHeaders ? new Headers() : new Headers(response.headers);
    if (filterHeaders) {
      for (const name of RESPONSE_HEADER_ALLOWLIST) {
        const value = response.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
    }
    const init = { status: response.status, statusText: response.statusText, headers };
    if (NULL_BODY_STATUSES.has(response.status) || response.body === null) {
      exchange.done();
      void response.body?.cancel().catch(() => undefined);
      return new Response(null, init);
    }
    const reader = response.body.getReader();
    let total = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              exchange.done();
              controller.close();
              return;
            }
            total += value.byteLength;
            if (total > maxBytes) {
              controller.error(
                new ConnectorError("INVALID_RESPONSE", `The response is larger than the ${formatBytes(maxBytes)} limit.`),
              );
              exchange.abort();
              void reader.cancel().catch(() => undefined);
              return;
            }
            controller.enqueue(value);
          } catch (error) {
            const mapped = exchange.mapError(error);
            exchange.done();
            controller.error(isAbortError(mapped) ? mapped : scrub(mapped, [], "CONNECTION_FAILED"));
          }
        },
        cancel(reason) {
          exchange.abort();
          return reader.cancel(reason).catch(() => undefined);
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(stream, init);
  };

  const preCheckLength = (response: Response, maxBytes: number, exchange: Exchange): void => {
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > maxBytes) {
      exchange.abort();
      void response.body?.cancel().catch(() => undefined);
      throw new ConnectorError("INVALID_RESPONSE", `The response is larger than the ${formatBytes(maxBytes)} limit.`);
    }
  };

  const isRedirect = (response: Response): boolean =>
    response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400);

  /**
   * The fetch used for OAuth endpoints (discovery, registration, token, revocation): URL policy,
   * no ambient credentials, bounded time and size. Redirect responses are returned unfollowed.
   */
  const oauthFetch =
    (signal?: AbortSignal) =>
    async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const url = checkUrl(typeof input === "string" ? input : input.href);
      const exchange = startExchange(signal, OAUTH_TIMEOUT_MS);
      try {
        const response = await baseFetch(url.href, {
          ...init,
          redirect: "manual",
          credentials: "omit",
          referrerPolicy: "no-referrer",
          signal: exchange.signal,
        });
        preCheckLength(response, OAUTH_MAX_BYTES, exchange);
        return limitBody(response, OAUTH_MAX_BYTES, exchange, false);
      } catch (error) {
        exchange.done();
        const mapped = exchange.mapError(error);
        if (mapped instanceof ConnectorError || isAbortError(mapped)) throw mapped;
        // Keep network/CORS failures as TypeErrors: the SDK's discovery retries without its
        // custom header on a TypeError, and normalizeError maps one to CONNECTION_FAILED.
        if (mapped instanceof TypeError) throw new TypeError(sanitizeText(mapped.message, allSecrets()));
        throw scrub(mapped, [], "CONNECTION_FAILED");
      }
    };

  // -------------------------------------------------------------------------------------------
  // Token endpoint (RFC 6749 §4.1.3, §6) — public client: client_id in the body, no secret
  // -------------------------------------------------------------------------------------------

  const tokenRequest = async (
    endpoint: string,
    params: URLSearchParams,
    extraSecrets: readonly string[],
  ): Promise<TokenResponse> => {
    const response = await oauthFetch()(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: params.toString(),
    });
    if (isRedirect(response)) {
      await response.body?.cancel().catch(() => undefined);
      throw new ConnectorError("CONNECTION_FAILED", "The token endpoint redirected; redirect refused.");
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (error instanceof ConnectorError) throw error;
      throw new ConnectorError("INVALID_RESPONSE", "The token endpoint did not return JSON.", {
        status: response.status,
      });
    }
    const record = body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
    if (!response.ok) {
      const error = typeof record.error === "string" ? record.error : `http_${String(response.status)}`;
      const description = typeof record.error_description === "string" ? record.error_description : undefined;
      throw oauthTokenError(error, description === undefined ? undefined : sanitizeText(description, allSecrets(extraSecrets)), response.status);
    }
    if (typeof record.access_token !== "string" || record.access_token === "") {
      throw new ConnectorError("INVALID_RESPONSE", "The token endpoint returned no access token.");
    }
    const tokenType = typeof record.token_type === "string" ? record.token_type : "";
    if (tokenType.toLowerCase() !== "bearer") {
      throw new ConnectorError("INVALID_RESPONSE", "The authorization server issued an unsupported token type (only Bearer tokens are supported).");
    }
    const expiresIn = typeof record.expires_in === "number" ? record.expires_in : typeof record.expires_in === "string" ? Number(record.expires_in) : undefined;
    return {
      accessToken: record.access_token,
      tokenType: "Bearer",
      ...(expiresIn !== undefined && Number.isFinite(expiresIn) && expiresIn > 0 ? { expiresIn } : {}),
      ...(typeof record.refresh_token === "string" && record.refresh_token !== "" ? { refreshToken: record.refresh_token } : {}),
      ...(typeof record.scope === "string" ? { scope: record.scope } : {}),
    };
  };

  // -------------------------------------------------------------------------------------------
  // Credentials
  // -------------------------------------------------------------------------------------------

  const validateOrigins = (origins: unknown): readonly string[] => {
    if (!Array.isArray(origins) || origins.length === 0) {
      throw new ConnectorError("INVALID_ARGUMENTS", "A credential must name the origins it may be sent to.");
    }
    return origins.map((origin) => {
      if (typeof origin !== "string") throw new ConnectorError("INVALID_ARGUMENTS", "Invalid credential origin.");
      const url = checkUrl(origin);
      if (url.origin !== origin) {
        throw new ConnectorError("INVALID_ARGUMENTS", "A credential origin must be a bare origin such as https://api.example.com.");
      }
      return origin;
    });
  };

  const validateCredential = (credential: ConnectorCredential): ConnectorCredential => {
    // eslint-disable-next-line no-control-regex
    const headerSafe = (value: unknown) => typeof value === "string" && value !== "" && !/[\x00-\x1f\x7f\s]/.test(value);
    if (credential === null || typeof credential !== "object") {
      throw new ConnectorError("INVALID_ARGUMENTS", "Invalid credential.");
    }
    if (credential.kind === "api_key") {
      if (!headerSafe(credential.secret)) throw new ConnectorError("INVALID_ARGUMENTS", "The key is empty or contains invalid characters.");
      const name = credential.header?.name ?? "";
      if (!isHeaderToken(name) || FORBIDDEN_CREDENTIAL_HEADER_NAMES.has(name.toLowerCase())) {
        throw new ConnectorError("INVALID_ARGUMENTS", "That header cannot carry a credential.");
      }
      const scheme = credential.header.scheme;
      if (scheme !== undefined && scheme !== "" && !isHeaderToken(scheme)) {
        throw new ConnectorError("INVALID_ARGUMENTS", "Invalid authentication scheme.");
      }
      return {
        kind: "api_key",
        secret: credential.secret,
        header: { name, ...(scheme === undefined ? {} : { scheme }) },
        allowedOrigins: validateOrigins(credential.allowedOrigins),
      };
    }
    if (credential.kind === "oauth") {
      if (!headerSafe(credential.accessToken)) throw new ConnectorError("INVALID_ARGUMENTS", "Invalid access token.");
      return { ...credential, allowedOrigins: validateOrigins(credential.allowedOrigins) };
    }
    throw new ConnectorError("INVALID_ARGUMENTS", "Unknown credential kind.");
  };

  const statusOf = (credential: ConnectorCredential | null): CredentialStatus => {
    if (credential === null) return { present: false, refreshable: false };
    return {
      present: true,
      kind: credential.kind,
      ...(credential.kind === "oauth" && credential.expiresAt !== undefined ? { expiresAt: credential.expiresAt } : {}),
      refreshable: isRefreshable(credential),
    };
  };

  const isRefreshable = (credential: ConnectorCredential): credential is OAuthCredential =>
    credential.kind === "oauth" && credential.refreshToken !== undefined && credential.refresh !== undefined;

  const reauthError = (connectionId: string, message?: string) =>
    new ConnectorError("AUTH_EXPIRED", message, { recovery: { kind: "reauthenticate", connectionId } });

  /** Single-flight refresh. Concurrent callers share one token-endpoint request. */
  const refreshCredential = (connectionId: string): Promise<OAuthCredential> => {
    const inFlight = refreshes.get(connectionId);
    if (inFlight !== undefined) return inFlight;
    const run = (async (): Promise<OAuthCredential> => {
      const generation = generations.get(connectionId) ?? 0;
      const credential = await store.get(connectionId);
      if (credential === null) throw new ConnectorError("AUTH_REQUIRED", undefined, { recovery: { kind: "reauthenticate", connectionId } });
      if (!isRefreshable(credential)) {
        throw reauthError(connectionId, "The connection's authorization cannot be refreshed. Reconnect to continue.");
      }
      const config = credential.refresh as NonNullable<OAuthCredential["refresh"]>;
      const params = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: credential.refreshToken as string,
        client_id: config.clientId,
      });
      if (config.resource !== undefined) params.set("resource", config.resource);
      let tokens: TokenResponse;
      try {
        tokens = await tokenRequest(config.tokenEndpoint, params, secretsOf(credential));
      } catch (error) {
        const code = oauthErrorCode(error);
        if (code === "invalid_grant") {
          // The refresh token is dead (revoked, expired or already rotated). Forget everything.
          if ((generations.get(connectionId) ?? 0) === generation) await erase(connectionId);
          throw new ConnectorError(
            "AUTH_REVOKED",
            "The authorization is no longer valid (the provider rejected the refresh token). Reconnect to continue.",
            { recovery: { kind: "reconnect", connectionId } },
          );
        }
        if (code === "invalid_client" || code === "unauthorized_client") {
          throw new ConnectorError("AUTH_REVOKED", "The authorization server no longer accepts this client. Reconnect to continue.", {
            recovery: { kind: "reconnect", connectionId },
          });
        }
        throw scrub(error, secretsOf(credential), "CONNECTION_FAILED");
      }
      const updated: OAuthCredential = {
        ...credential,
        accessToken: tokens.accessToken,
        tokenType: tokens.tokenType,
        // Rotation: keep the new refresh token when one is issued, otherwise the old one.
        refreshToken: tokens.refreshToken ?? credential.refreshToken,
        ...(tokens.scope === undefined ? {} : { scope: tokens.scope }),
      };
      if (tokens.expiresIn !== undefined) updated.expiresAt = now() + tokens.expiresIn * 1000;
      else delete updated.expiresAt;
      if ((generations.get(connectionId) ?? 0) !== generation) {
        // Deleted, replaced or renamed while we were refreshing: do not resurrect it.
        throw new ConnectorError("AUTH_REQUIRED", "The connection changed while its authorization was being refreshed.", {
          recovery: { kind: "reauthenticate", connectionId },
        });
      }
      await write(connectionId, updated);
      return updated;
    })();
    refreshes.set(connectionId, run);
    const clear = () => {
      if (refreshes.get(connectionId) === run) refreshes.delete(connectionId);
    };
    run.then(clear, clear);
    return run;
  };

  const needsRefresh = (credential: OAuthCredential): boolean =>
    credential.expiresAt !== undefined && credential.expiresAt - now() <= REFRESH_SKEW_MS;

  const isExpired = (credential: OAuthCredential): boolean =>
    credential.expiresAt !== undefined && credential.expiresAt <= now();

  /** The credential to use now, refreshed first when it is about to expire. */
  const usableCredential = async (connectionId: string): Promise<ConnectorCredential | null> => {
    const credential = await store.get(connectionId);
    if (credential === null || credential.kind !== "oauth" || !needsRefresh(credential)) return credential;
    if (!isRefreshable(credential)) {
      if (isExpired(credential)) throw reauthError(connectionId);
      return credential;
    }
    try {
      return await refreshCredential(connectionId);
    } catch (error) {
      // A transient refresh failure is tolerable while the old token is still valid.
      if (error instanceof ConnectorError && error.code.startsWith("AUTH_")) throw error;
      if (!isExpired(credential)) return credential;
      throw error;
    }
  };

  const headerFor = (credential: ConnectorCredential): [string, string] =>
    credential.kind === "api_key"
      ? [credential.header.name, buildAuthorizationHeaderValue(credential.header.scheme, credential.secret)]
      : ["Authorization", `Bearer ${credential.accessToken}`];

  const request = async (connectionId: string, rawUrl: string, init: VaultRequestInit = {}): Promise<Response> => {
    const { timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES, signal, ...rest } = init;
    const url = checkUrl(rawUrl);
    let credential = await usableCredential(connectionId);
    if (credential !== null && !credential.allowedOrigins.includes(url.origin)) {
      throw new ConnectorError(
        "PERMISSION_DENIED",
        "The connection's credential may not be sent to that address (it was issued for a different server).",
      );
    }
    const baseHeaders = new Headers(rest.headers);
    for (const name of CREDENTIAL_HEADERS) baseHeaders.delete(name);
    if (credential?.kind === "api_key") baseHeaders.delete(credential.header.name);
    const body = rest.body;
    const replayable = body === undefined || body === null || !(body instanceof ReadableStream);

    const attempt = async (current: ConnectorCredential | null): Promise<Response> => {
      const headers = new Headers(baseHeaders);
      if (current !== null) {
        const [name, value] = headerFor(current);
        headers.set(name, value);
      }
      const exchange = startExchange(signal, timeoutMs);
      let response: Response;
      try {
        response = await baseFetch(url.href, {
          ...rest,
          headers,
          redirect: "manual",
          credentials: "omit",
          referrerPolicy: "no-referrer",
          signal: exchange.signal,
        });
      } catch (error) {
        exchange.done();
        const mapped = exchange.mapError(error);
        if (isAbortError(mapped)) throw mapped;
        throw scrub(mapped, [], "CONNECTION_FAILED");
      }
      if (isRedirect(response)) {
        exchange.abort();
        void response.body?.cancel().catch(() => undefined);
        throw new ConnectorError("CONNECTION_FAILED", "The server answered with a redirect; redirect refused (credentials are never forwarded).", {
          details: `HTTP ${String(response.status)}`,
          ...(response.status === 0 ? {} : { status: response.status }),
        });
      }
      preCheckLength(response, maxBytes, exchange);
      return limitBody(response, maxBytes, exchange, true);
    };

    let response = await attempt(credential);
    if (response.status === 401 && credential !== null && isRefreshable(credential) && replayable) {
      await response.body?.cancel().catch(() => undefined);
      credential = await refreshCredential(connectionId);
      if (!credential.allowedOrigins.includes(url.origin)) {
        throw new ConnectorError("PERMISSION_DENIED", "The refreshed credential may not be sent to that address.");
      }
      response = await attempt(credential);
    }
    return response;
  };

  // -------------------------------------------------------------------------------------------
  // OAuth: discovery, registration, PKCE, exchange
  // -------------------------------------------------------------------------------------------

  const discoverAuthServer = async (
    serverUrl: URL,
    signal: AbortSignal | undefined,
  ): Promise<{ server: AuthServerInfo; resource: string; scopes?: readonly string[] }> => {
    const fetchFn = oauthFetch(signal);
    let resource = serverUrl.href;
    let authServerUrl: string | undefined;
    let scopes: readonly string[] | undefined;
    let prmFound = false;
    try {
      const prm = await discoverOAuthProtectedResourceMetadata(serverUrl, undefined, fetchFn);
      prmFound = true;
      if (!checkResourceAllowed({ requestedResource: serverUrl, configuredResource: prm.resource })) {
        throw new ConnectorError(
          "AUTH_REQUIRED",
          "The server's protected-resource metadata names a different resource than this server URL; refusing to authorize.",
        );
      }
      resource = prm.resource;
      authServerUrl = prm.authorization_servers?.[0];
      if (prm.scopes_supported !== undefined && prm.scopes_supported.length > 0) scopes = prm.scopes_supported;
    } catch (error) {
      // RFC 9728 metadata is optional for older servers (MCP 2025-03-26): fall back to the
      // server's own origin as the authorization server. Policy, timeout and abort still fail.
      if (error instanceof ConnectorError || isAbortError(error)) throw error;
      prmFound = false;
    }
    const asUrl = checkUrl(authServerUrl ?? serverUrl.origin);
    let metadata: Awaited<ReturnType<typeof discoverAuthorizationServerMetadata>>;
    try {
      metadata = await discoverAuthorizationServerMetadata(asUrl, { fetchFn });
    } catch (error) {
      if (error instanceof ConnectorError || isAbortError(error)) throw error;
      throw new ConnectorError("INVALID_RESPONSE", "The authorization server's metadata could not be read.", {
        details: error instanceof Error ? error.message : String(error),
      });
    }
    if (metadata === undefined) {
      if (prmFound) {
        throw new ConnectorError("CONNECTION_FAILED", "The server's authorization server does not publish OAuth metadata.");
      }
      // MCP 2025-03-26 §2.3.3 default endpoints, relative to the authorization base URL.
      return {
        server: {
          authorizationEndpoint: checkUrl(new URL("/authorize", asUrl).href).href,
          tokenEndpoint: checkUrl(new URL("/token", asUrl).href).href,
          registrationEndpoint: checkUrl(new URL("/register", asUrl).href).href,
          issParameterSupported: false,
        },
        resource,
        ...(scopes === undefined ? {} : { scopes }),
      };
    }
    if (trimSlash(metadata.issuer) !== trimSlash(asUrl.href)) {
      throw new ConnectorError("AUTH_REQUIRED", "The authorization server's metadata names a different issuer; refusing to authorize.");
    }
    const methods = metadata.code_challenge_methods_supported;
    if (methods !== undefined && !methods.includes("S256")) {
      throw new ConnectorError("AUTH_REQUIRED", "The authorization server does not support PKCE with S256, which is required.");
    }
    const record = metadata as Record<string, unknown>;
    const revocation = typeof record.revocation_endpoint === "string" ? record.revocation_endpoint : undefined;
    return {
      server: {
        issuer: metadata.issuer,
        authorizationEndpoint: checkUrl(metadata.authorization_endpoint).href,
        tokenEndpoint: checkUrl(metadata.token_endpoint).href,
        ...(metadata.registration_endpoint === undefined ? {} : { registrationEndpoint: checkUrl(metadata.registration_endpoint).href }),
        ...(revocation === undefined ? {} : { revocationEndpoint: checkUrl(revocation).href }),
        ...(metadata.token_endpoint_auth_methods_supported === undefined ? {} : { authMethods: metadata.token_endpoint_auth_methods_supported }),
        issParameterSupported: record.authorization_response_iss_parameter_supported === true,
      },
      resource,
      ...(scopes === undefined ? {} : { scopes }),
    };
  };

  const confidentialError = () =>
    new ConnectorError(
      "AUTH_REQUIRED",
      "This server's authorization server only accepts confidential OAuth clients (it requires a client secret). Larpable runs entirely in your browser and cannot keep a client secret, so it cannot connect with OAuth. Use an API key if the server offers one.",
    );

  const resolveClientId = async (
    server: AuthServerInfo,
    redirectUri: string,
    clientId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<string> => {
    const publicAllowed = server.authMethods === undefined || server.authMethods.includes("none");
    if (clientId !== undefined && clientId.trim() !== "") {
      if (!publicAllowed) throw confidentialError();
      return clientId.trim();
    }
    if (server.registrationEndpoint === undefined) {
      if (!publicAllowed) throw confidentialError();
      throw new ConnectorError(
        "AUTH_REQUIRED",
        "This server does not support automatic client registration. Enter the OAuth client ID its provider issued for Larpable.",
      );
    }
    const key = `${server.issuer ?? server.tokenEndpoint}|${redirectUri}`;
    const cached = registeredClients.get(key);
    if (cached !== undefined) return cached;
    let registered: Awaited<ReturnType<typeof registerClient>>;
    try {
      registered = await registerClient(server.issuer ?? server.registrationEndpoint, {
        metadata: {
          issuer: server.issuer ?? server.registrationEndpoint,
          authorization_endpoint: server.authorizationEndpoint,
          token_endpoint: server.tokenEndpoint,
          registration_endpoint: server.registrationEndpoint,
          response_types_supported: ["code"],
        },
        clientMetadata: {
          client_name: "Larpable",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        },
        fetchFn: oauthFetch(signal),
      });
    } catch (error) {
      if (error instanceof ConnectorError || isAbortError(error)) throw error;
      const code = oauthErrorCode(error);
      if (!publicAllowed || code === "invalid_client_metadata") throw confidentialError();
      throw new ConnectorError("AUTH_REQUIRED", "The authorization server refused to register Larpable as a client.", {
        details: error instanceof Error ? error.message : String(error),
      });
    }
    // A public client: if the server insists on a secret-based method, we cannot proceed.
    const method = registered.token_endpoint_auth_method;
    if ((method !== undefined && method !== "none") || (method === undefined && registered.client_secret !== undefined)) {
      throw confidentialError();
    }
    registeredClients.set(key, registered.client_id);
    return registered.client_id;
  };

  const purgePending = () => {
    const t = now();
    for (const [state, entry] of pending) if (entry.expiresAt <= t) pending.delete(state);
  };

  const stateMismatch = () =>
    new ConnectorError("AUTH_REQUIRED", "OAuth state mismatch: this authorization response is unknown, expired or already used. Start the connection again.");

  const beginOAuth = async (input: OAuthBeginInput): Promise<{ authorizationUrl: string; state: string }> => {
    try {
      if (input.signal?.aborted === true) throw abortError();
      const serverUrl = checkUrl(input.serverUrl);
      const redirect = new URL(input.redirectUri);
      if (redirect.protocol !== "https:" && !(redirect.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(redirect.hostname))) {
        throw new ConnectorError("INVALID_ARGUMENTS", "The OAuth redirect URI must use https:// (or http://localhost).");
      }
      redirect.hash = "";
      const redirectUri = redirect.href;
      const { server, resource, scopes: advertised } = await discoverAuthServer(serverUrl, input.signal);
      const clientId = await resolveClientId(server, redirectUri, input.clientId, input.signal);
      // Re-read after the awaits above.
      if (isAborted(input.signal)) throw abortError();
      const verifier = generateCodeVerifier(random);
      const challenge = await codeChallengeS256(verifier);
      const state = generateState(random);
      const scopes = input.scopes !== undefined && input.scopes.length > 0 ? input.scopes : advertised;
      const authorizationUrl = new URL(server.authorizationEndpoint);
      authorizationUrl.searchParams.set("response_type", "code");
      authorizationUrl.searchParams.set("client_id", clientId);
      authorizationUrl.searchParams.set("redirect_uri", redirectUri);
      authorizationUrl.searchParams.set("code_challenge", challenge);
      authorizationUrl.searchParams.set("code_challenge_method", "S256");
      authorizationUrl.searchParams.set("state", state);
      authorizationUrl.searchParams.set("resource", resource);
      if (scopes !== undefined && scopes.length > 0) authorizationUrl.searchParams.set("scope", scopes.join(" "));
      purgePending();
      while (pending.size >= MAX_PENDING_AUTHORIZATIONS) {
        const oldest = pending.keys().next().value as string;
        pending.delete(oldest);
      }
      pending.set(state, {
        connectionId: input.connectionId,
        verifier,
        redirectUri,
        expiresAt: now() + PENDING_AUTHORIZATION_TTL_MS,
        clientId,
        server,
        resource,
        serverOrigin: serverUrl.origin,
      });
      return { authorizationUrl: authorizationUrl.href, state };
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw scrub(error, [], "AUTH_REQUIRED");
    }
  };

  const completeOAuth = async (input: OAuthCompleteInput): Promise<OAuthCompleteResult> => {
    purgePending();
    const entry = typeof input.state === "string" ? pending.get(input.state) : undefined;
    // Single use: whatever happens next, this state can never be completed again.
    if (entry !== undefined) pending.delete(input.state);
    if (entry === undefined || entry.expiresAt <= now()) throw stateMismatch();
    const extra = [entry.verifier, ...(input.code === undefined ? [] : [input.code])];
    try {
      if (entry.server.issuer !== undefined && (entry.server.issParameterSupported || input.iss !== undefined)) {
        if (input.iss === undefined || trimSlash(input.iss) !== trimSlash(entry.server.issuer)) {
          throw new ConnectorError("AUTH_REQUIRED", "OAuth issuer mismatch: the authorization response did not come from the expected server.");
        }
      }
      if (input.error !== undefined && input.error !== "") {
        const description = input.errorDescription === undefined ? "" : ` (${input.errorDescription})`;
        if (input.error === "access_denied") {
          throw new ConnectorError("CANCELLED", `Authorization was denied${description}.`);
        }
        throw new ConnectorError("AUTH_REQUIRED", `The authorization server returned an error: ${input.error}${description}.`);
      }
      if (input.code === undefined || input.code === "") {
        throw new ConnectorError("INVALID_RESPONSE", "The authorization response contained no code.");
      }
      const params = new URLSearchParams({
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: entry.redirectUri,
        code_verifier: entry.verifier,
        client_id: entry.clientId,
        resource: entry.resource,
      });
      let tokens: TokenResponse;
      try {
        tokens = await tokenRequest(entry.server.tokenEndpoint, params, extra);
      } catch (error) {
        const code = oauthErrorCode(error);
        if (code === "invalid_client" || code === "unauthorized_client") throw confidentialError();
        if (code !== undefined) {
          throw new ConnectorError("AUTH_REQUIRED", `The authorization code could not be exchanged (${code}). Start the connection again.`, {
            details: error instanceof Error ? error.message : undefined,
          });
        }
        throw error;
      }
      const credential: OAuthCredential = {
        kind: "oauth",
        accessToken: tokens.accessToken,
        tokenType: tokens.tokenType,
        allowedOrigins: [entry.serverOrigin],
        clientId: entry.clientId,
        ...(tokens.refreshToken === undefined ? {} : { refreshToken: tokens.refreshToken }),
        ...(tokens.expiresIn === undefined ? {} : { expiresAt: now() + tokens.expiresIn * 1000 }),
        ...(tokens.scope === undefined ? {} : { scope: tokens.scope }),
        ...(tokens.refreshToken === undefined
          ? {}
          : { refresh: { tokenEndpoint: entry.server.tokenEndpoint, clientId: entry.clientId, resource: entry.resource } }),
        ...(entry.server.revocationEndpoint === undefined ? {} : { revocationEndpoint: entry.server.revocationEndpoint }),
      };
      await write(entry.connectionId, credential);
      const scopes = tokens.scope?.split(" ").filter((s) => s !== "");
      return {
        connectionId: entry.connectionId,
        ...(credential.expiresAt === undefined ? {} : { expiresAt: credential.expiresAt }),
        ...(scopes === undefined ? {} : { scopes }),
      };
    } catch (error) {
      throw withRecovery(scrub(error, extra, "AUTH_REQUIRED"), entry.connectionId);
    }
  };

  const withRecovery = (error: ConnectorError, connectionId: string): ConnectorError => {
    if (error.recovery !== undefined) return error;
    const recovery = recoveryFor(error.code, connectionId);
    if (recovery === undefined) return error;
    return new ConnectorError(error.code, error.message, {
      recovery,
      ...(error.details === undefined ? {} : { details: error.details }),
      ...(error.status === undefined ? {} : { status: error.status }),
    });
  };

  // -------------------------------------------------------------------------------------------
  // Revocation (RFC 7009) — best effort, never throws
  // -------------------------------------------------------------------------------------------

  const revokeAtProvider = async (credential: OAuthCredential): Promise<void> => {
    if (credential.revocationEndpoint === undefined) return;
    const tokens: [string, string][] = [];
    if (credential.refreshToken !== undefined) tokens.push([credential.refreshToken, "refresh_token"]);
    tokens.push([credential.accessToken, "access_token"]);
    for (const [token, hint] of tokens) {
      const exchange = new AbortController();
      const timer = setTimeout(() => exchange.abort(), REVOKE_TIMEOUT_MS);
      try {
        const response = await oauthFetch(exchange.signal)(credential.revocationEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token, token_type_hint: hint, client_id: credential.clientId }).toString(),
        });
        await response.body?.cancel().catch(() => undefined);
      } catch {
        // Best effort: the local credential is deleted regardless.
      } finally {
        clearTimeout(timer);
      }
    }
  };

  return {
    async store(connectionId, credential) {
      await write(connectionId, validateCredential(credential));
    },
    async status(connectionId) {
      return statusOf(await store.get(connectionId));
    },
    request(connectionId, url, init) {
      return request(connectionId, url, init).catch((error: unknown) => {
        if (isAbortError(error)) throw error;
        throw withRecovery(scrub(error, [], "CONNECTION_FAILED"), connectionId);
      });
    },
    async refresh(connectionId) {
      try {
        return statusOf(await refreshCredential(connectionId));
      } catch (error) {
        throw withRecovery(scrub(error, [], "AUTH_EXPIRED"), connectionId);
      }
    },
    async revoke(connectionId) {
      let credential: ConnectorCredential | null = null;
      try {
        credential = await store.get(connectionId);
        if (credential?.kind === "oauth") await revokeAtProvider(credential);
      } catch {
        // Never throws for revocation failure.
      } finally {
        await erase(connectionId);
      }
    },
    async delete(connectionId) {
      await erase(connectionId);
    },
    async rename(fromConnectionId, toConnectionId) {
      if (fromConnectionId === toConnectionId) return;
      const credential = await store.get(fromConnectionId);
      if (credential === null) {
        throw new ConnectorError("AUTH_REQUIRED", "There is no credential to move.");
      }
      await write(toConnectionId, credential);
      await erase(fromConnectionId);
    },
    beginOAuth,
    completeOAuth,
    abandonOAuth(state) {
      pending.delete(state);
    },
  };
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${String(Math.round((bytes / (1024 * 1024)) * 10) / 10)} MiB`;
  if (bytes >= 1024) return `${String(Math.round(bytes / 1024))} KiB`;
  return `${String(bytes)} bytes`;
}
