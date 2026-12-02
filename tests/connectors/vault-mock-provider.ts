/**
 * A fake OAuth 2.1 authorization server + MCP endpoint, served through a fake `fetch`.
 * Used by the vault tests. Not a test file itself.
 */

import { codeChallengeS256 } from "@/connectors/auth/pkce";

export const MCP_URL = "https://mcp.example.com/mcp";
export const MCP_ORIGIN = "https://mcp.example.com";
export const AS_URL = "https://auth.example.com";

export interface RecordedCall {
  url: string;
  method: string;
  headers: Headers;
  body: string;
  redirect?: RequestRedirect;
  credentials?: RequestCredentials;
}

export interface MockProviderOptions {
  prm?: Record<string, unknown> | "404";
  metadata?: Record<string, unknown> | "404";
  registration?: Record<string, unknown> | "404";
  /** Seconds. */
  expiresIn?: number;
  rotateRefreshTokens?: boolean;
  issueRefreshToken?: boolean;
  tokenDelayMs?: number;
}

export function defaultMetadata(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    issuer: AS_URL,
    authorization_endpoint: `${AS_URL}/authorize`,
    token_endpoint: `${AS_URL}/token`,
    registration_endpoint: `${AS_URL}/register`,
    revocation_endpoint: `${AS_URL}/revoke`,
    response_types_supported: ["code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    ...overrides,
  };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

export function createMockProvider(options: MockProviderOptions = {}) {
  const calls: RecordedCall[] = [];
  const codes = new Map<string, { challenge: string; clientId: string; redirectUri: string; resource: string | null }>();
  const validAccess = new Set<string>();
  const validRefresh = new Set<string>();
  let counter = 0;
  let tokenHits = 0;
  let refreshHits = 0;
  const revoked: { token: string; hint: string | null }[] = [];
  /** Custom handlers checked before the built-in routes. */
  const routes: ((call: RecordedCall, init: RequestInit | undefined) => Response | Promise<Response> | undefined)[] = [];

  const issueTokens = (withRefresh: boolean) => {
    counter += 1;
    const access = `at_${String(counter)}_${"a".repeat(24)}`;
    validAccess.add(access);
    const body: Record<string, unknown> = { access_token: access, token_type: "bearer", scope: "read write" };
    if (options.expiresIn !== undefined) body.expires_in = options.expiresIn;
    if (withRefresh && options.issueRefreshToken !== false) {
      const refresh = `rt_${String(counter)}_${"r".repeat(24)}`;
      validRefresh.add(refresh);
      body.refresh_token = refresh;
    }
    return body;
  };

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const signal = init?.signal;
    if (signal?.aborted === true) throw signal.reason;
    const body = init?.body === undefined || init.body === null ? "" : typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : new TextDecoder().decode(init.body as ArrayBuffer);
    const call: RecordedCall = {
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headers: new Headers(init?.headers),
      body,
      ...(init?.redirect === undefined ? {} : { redirect: init.redirect }),
      ...(init?.credentials === undefined ? {} : { credentials: init.credentials }),
    };
    calls.push(call);
    for (const route of routes) {
      const result = await route(call, init);
      if (result !== undefined) return result;
    }
    const u = new URL(url);
    const path = `${u.origin}${u.pathname}`;
    if (path === `${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp` || path === `${MCP_ORIGIN}/.well-known/oauth-protected-resource`) {
      if (options.prm === "404") return new Response("not found", { status: 404 });
      return json(options.prm ?? { resource: MCP_URL, authorization_servers: [AS_URL], scopes_supported: ["read", "write"] });
    }
    if (path === `${AS_URL}/.well-known/oauth-authorization-server`) {
      if (options.metadata === "404") return new Response("nf", { status: 404 });
      return json(options.metadata ?? defaultMetadata());
    }
    if (path.startsWith(`${AS_URL}/.well-known/`) || path.startsWith(`${MCP_ORIGIN}/.well-known/`)) {
      return new Response("nf", { status: 404 });
    }
    if (path === `${AS_URL}/register` || path === `${MCP_ORIGIN}/register`) {
      if (options.registration === "404") return new Response("nf", { status: 404 });
      const requested = JSON.parse(body) as Record<string, unknown>;
      return json({ client_id: "client-123", ...requested, ...(options.registration ?? {}) }, 201);
    }
    if (path === `${AS_URL}/token` || path === `${MCP_ORIGIN}/token`) {
      tokenHits += 1;
      if (options.tokenDelayMs !== undefined) await new Promise((r) => setTimeout(r, options.tokenDelayMs));
      const params = new URLSearchParams(body);
      if (params.get("grant_type") === "authorization_code") {
        const record = codes.get(params.get("code") ?? "");
        if (record === undefined) return json({ error: "invalid_grant", error_description: "unknown code" }, 400);
        codes.delete(params.get("code") ?? "");
        const challenge = await codeChallengeS256(params.get("code_verifier") ?? "x".repeat(43));
        if (challenge !== record.challenge) return json({ error: "invalid_grant", error_description: "PKCE mismatch" }, 400);
        if (params.get("client_id") !== record.clientId || params.get("redirect_uri") !== record.redirectUri) {
          return json({ error: "invalid_grant" }, 400);
        }
        return json(issueTokens(true));
      }
      if (params.get("grant_type") === "refresh_token") {
        refreshHits += 1;
        const refresh = params.get("refresh_token") ?? "";
        if (!validRefresh.has(refresh)) {
          return json({ error: "invalid_grant", error_description: `refresh token ${refresh} is invalid` }, 400);
        }
        const tokens = issueTokens(options.rotateRefreshTokens === true);
        if (options.rotateRefreshTokens === true) validRefresh.delete(refresh);
        return json(tokens);
      }
      return json({ error: "unsupported_grant_type" }, 400);
    }
    if (path === `${AS_URL}/revoke`) {
      const params = new URLSearchParams(body);
      revoked.push({ token: params.get("token") ?? "", hint: params.get("token_type_hint") });
      validAccess.delete(params.get("token") ?? "");
      validRefresh.delete(params.get("token") ?? "");
      return new Response(null, { status: 200 });
    }
    if (path === MCP_URL) {
      const auth = call.headers.get("authorization") ?? "";
      const token = auth.replace(/^Bearer /, "");
      if (!validAccess.has(token)) {
        return new Response("unauthorized", { status: 401, headers: { "www-authenticate": 'Bearer error="invalid_token"' } });
      }
      return json({ jsonrpc: "2.0", id: 1, result: { ok: true } }, 200, { "mcp-session-id": "s-1", "x-secret-header": "nope" });
    }
    return new Response("no route", { status: 599 });
  };

  return {
    fetch: fetchImpl as typeof fetch,
    calls,
    routes,
    validAccess,
    validRefresh,
    revoked,
    get tokenHits() {
      return tokenHits;
    },
    get refreshHits() {
      return refreshHits;
    },
    /** Simulate the user approving at the authorization endpoint. Returns the callback params. */
    async approve(authorizationUrl: string): Promise<{ code: string; state: string; iss: string }> {
      const u = new URL(authorizationUrl);
      const code = `code_${String(++counter)}`;
      codes.set(code, {
        challenge: u.searchParams.get("code_challenge") ?? "",
        clientId: u.searchParams.get("client_id") ?? "",
        redirectUri: u.searchParams.get("redirect_uri") ?? "",
        resource: u.searchParams.get("resource"),
      });
      return { code, state: u.searchParams.get("state") ?? "", iss: AS_URL };
    },
    /** Invalidate every access token (simulates server-side expiry). */
    expireAccessTokens() {
      validAccess.clear();
    },
  };
}
