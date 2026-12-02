import { describe, expect, it, vi } from "vitest";

import { ConnectorError } from "@/connectors/core/errors";
import type { ConnectorCredential } from "@/connectors/core/types";
import {
  createMemoryCredentialStore,
  createVaultCore,
  PENDING_AUTHORIZATION_TTL_MS,
  type VaultCore,
} from "@/connectors/auth/vault-core";
import { AS_URL, createMockProvider, defaultMetadata, MCP_ORIGIN, MCP_URL, type MockProviderOptions } from "./vault-mock-provider";

const REDIRECT = "https://app.larpable.test/oauth/callback.html";
const API_KEY = "fake-api-key-TOPSECRET-0123456789";

function setup(options: MockProviderOptions = {}, coreOptions: { allowLocalNetwork?: boolean } = {}) {
  const provider = createMockProvider(options);
  let clock = 1_000_000;
  const store = createMemoryCredentialStore();
  const core = createVaultCore({ fetch: provider.fetch, now: () => clock, store, ...coreOptions });
  return {
    provider,
    core,
    store,
    advance(ms: number) {
      clock += ms;
    },
    get now() {
      return clock;
    },
  };
}

async function connectOAuth(core: VaultCore, provider: ReturnType<typeof createMockProvider>, connectionId = "c1") {
  const begun = await core.beginOAuth({ connectionId, serverUrl: MCP_URL, redirectUri: REDIRECT });
  const callback = await provider.approve(begun.authorizationUrl);
  const result = await core.completeOAuth({ state: callback.state, code: callback.code, iss: callback.iss });
  return { begun, callback, result };
}

function apiKeyCredential(overrides: Partial<Extract<ConnectorCredential, { kind: "api_key" }>> = {}): ConnectorCredential {
  return {
    kind: "api_key",
    secret: API_KEY,
    header: { name: "Authorization", scheme: "Bearer" },
    allowedOrigins: [MCP_ORIGIN],
    ...overrides,
  };
}

async function rejection(promise: Promise<unknown>): Promise<ConnectorError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ConnectorError) return error;
    throw error;
  }
  throw new Error("expected a rejection");
}

function expectNoSecret(error: ConnectorError, ...secrets: string[]) {
  const text = JSON.stringify({ message: error.message, details: error.details, json: error.toJSON() });
  for (const secret of secrets) expect(text).not.toContain(secret);
}

describe("OAuth: begin", () => {
  it("discovers, registers a public client and builds a PKCE S256 authorization URL", async () => {
    const { core, provider } = setup();
    const { authorizationUrl, state } = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    const url = new URL(authorizationUrl);
    expect(`${url.origin}${url.pathname}`).toBe(`${AS_URL}/authorize`);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get("state")).toBe(state);
    expect(url.searchParams.get("resource")).toBe(MCP_URL);
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(url.searchParams.get("scope")).toBe("read write");
    expect(url.searchParams.has("code_verifier")).toBe(false);

    const registration = provider.calls.find((c) => c.url === `${AS_URL}/register`);
    expect(registration).toBeDefined();
    expect(JSON.parse(registration?.body ?? "{}")).toEqual({
      client_name: "Larpable",
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    // Every OAuth request went out without ambient credentials and without following redirects.
    for (const call of provider.calls) {
      expect(call.credentials).toBe("omit");
      expect(call.redirect).toBe("manual");
    }
  });

  it("caches the registered client per authorization server and redirect URI", async () => {
    const { core, provider } = setup();
    await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    await core.beginOAuth({ connectionId: "c2", serverUrl: MCP_URL, redirectUri: REDIRECT });
    expect(provider.calls.filter((c) => c.url.endsWith("/register"))).toHaveLength(1);
    await core.beginOAuth({ connectionId: "c3", serverUrl: MCP_URL, redirectUri: "https://other.test/cb" });
    expect(provider.calls.filter((c) => c.url.endsWith("/register"))).toHaveLength(2);
  });

  it("uses a user-supplied client id without registering, and the caller's scopes", async () => {
    const { core, provider } = setup();
    const { authorizationUrl } = await core.beginOAuth({
      connectionId: "c1",
      serverUrl: MCP_URL,
      redirectUri: REDIRECT,
      clientId: " my-client ",
      scopes: ["repo"],
    });
    expect(new URL(authorizationUrl).searchParams.get("client_id")).toBe("my-client");
    expect(new URL(authorizationUrl).searchParams.get("scope")).toBe("repo");
    expect(provider.calls.some((c) => c.url.endsWith("/register"))).toBe(false);
  });

  it("falls back to the server origin and default endpoints when no metadata exists (MCP 2025-03-26)", async () => {
    const { core } = setup({ prm: "404", metadata: "404" });
    const { authorizationUrl } = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    expect(authorizationUrl.startsWith(`${MCP_ORIGIN}/authorize?`)).toBe(true);
    expect(new URL(authorizationUrl).searchParams.has("scope")).toBe(false);
  });

  it("fails when protected-resource metadata exists but the authorization server has none", async () => {
    const { core } = setup({ metadata: "404" });
    const error = await rejection(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT }));
    expect(error.code).toBe("CONNECTION_FAILED");
    expect(error.message).toMatch(/metadata/);
  });

  it("refuses a confidential-only authorization server without registration", async () => {
    const { core } = setup({
      metadata: defaultMetadata({ token_endpoint_auth_methods_supported: ["client_secret_basic"], registration_endpoint: undefined }),
    });
    const error = await rejection(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT }));
    expect(error.code).toBe("AUTH_REQUIRED");
    expect(error.message).toMatch(/confidential/);
    expect(error.message).toMatch(/client secret/);
  });

  it("refuses a confidential-only server even with a user-supplied client id", async () => {
    const { core } = setup({ metadata: defaultMetadata({ token_endpoint_auth_methods_supported: ["client_secret_post"] }) });
    const error = await rejection(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT, clientId: "x" }));
    expect(error.message).toMatch(/confidential/);
  });

  it("refuses when registration hands back a secret-based client", async () => {
    const { core } = setup({
      metadata: defaultMetadata({ token_endpoint_auth_methods_supported: ["client_secret_basic"] }),
      registration: { token_endpoint_auth_method: "client_secret_basic", client_secret: "shh-very-secret" },
    });
    const error = await rejection(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT }));
    expect(error.message).toMatch(/confidential/);
    expectNoSecret(error, "shh-very-secret");
  });

  it("asks for a client id when the server has no registration endpoint", async () => {
    const { core } = setup({ metadata: defaultMetadata({ registration_endpoint: undefined }) });
    const error = await rejection(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT }));
    expect(error.code).toBe("AUTH_REQUIRED");
    expect(error.message).toMatch(/client ID/);
  });

  it("reports a registration failure", async () => {
    const { core, provider } = setup();
    provider.routes.push((call) =>
      call.url.endsWith("/register") ? new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 }) : undefined,
    );
    const error = await rejection(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT }));
    expect(error.message).toMatch(/refused to register/);
  });

  it("refuses an authorization server without S256", async () => {
    const { core } = setup({ metadata: defaultMetadata({ code_challenge_methods_supported: ["plain"] }) });
    const error = await rejection(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT }));
    expect(error.message).toMatch(/S256/);
  });

  it("refuses metadata whose issuer does not match the authorization server", async () => {
    const { core } = setup({ metadata: defaultMetadata({ issuer: "https://evil.example.com" }) });
    const error = await rejection(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT }));
    expect(error.message).toMatch(/issuer/);
  });

  it("refuses protected-resource metadata for a different resource", async () => {
    const { core } = setup({ prm: { resource: "https://other.example.com/mcp", authorization_servers: [AS_URL] } });
    const error = await rejection(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT }));
    expect(error.message).toMatch(/different resource/);
  });

  it("refuses endpoints that violate the URL policy (http, private)", async () => {
    const insecure = setup({ metadata: defaultMetadata({ token_endpoint: "http://auth.example.com/token" }) });
    expect((await rejection(insecure.core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT }))).message).toMatch(/https/);
    const internal = setup({ prm: { resource: MCP_URL, authorization_servers: ["https://10.0.0.1"] } });
    expect((await rejection(internal.core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT }))).message).toMatch(/Private-network/);
    const local = setup();
    expect((await rejection(local.core.beginOAuth({ connectionId: "c1", serverUrl: "https://localhost/mcp", redirectUri: REDIRECT }))).code).toBe(
      "CONNECTION_FAILED",
    );
  });

  it("refuses a non-https redirect URI", async () => {
    const { core } = setup();
    const error = await rejection(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: "http://evil.test/cb" }));
    expect(error.code).toBe("INVALID_ARGUMENTS");
  });

  it("honours an already-aborted signal", async () => {
    const { core } = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT, signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("reports unreadable authorization-server metadata as INVALID_RESPONSE", async () => {
    const { core } = setup({ metadata: { issuer: AS_URL } });
    const error = await rejection(core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT }));
    expect(error.code).toBe("INVALID_RESPONSE");
  });
});

describe("OAuth: complete", () => {
  it("exchanges the code (PKCE verified by the provider) and stores an origin-bound credential", async () => {
    const { core, provider, store } = setup({ expiresIn: 3600 });
    const { result } = await connectOAuth(core, provider);
    expect(result.connectionId).toBe("c1");
    expect(result.scopes).toEqual(["read", "write"]);
    expect(result.expiresAt).toBe(1_000_000 + 3_600_000);
    const credential = await store.get("c1");
    expect(credential).toMatchObject({
      kind: "oauth",
      tokenType: "Bearer",
      allowedOrigins: [MCP_ORIGIN],
      clientId: "client-123",
      revocationEndpoint: `${AS_URL}/revoke`,
      refresh: { tokenEndpoint: `${AS_URL}/token`, clientId: "client-123", resource: MCP_URL },
    });
    const tokenCall = provider.calls.find((c) => c.url === `${AS_URL}/token`);
    const params = new URLSearchParams(tokenCall?.body);
    expect(params.get("grant_type")).toBe("authorization_code");
    expect(params.get("resource")).toBe(MCP_URL);
    expect(params.has("client_secret")).toBe(false);
    expect(tokenCall?.headers.has("authorization")).toBe(false);
    await expect(core.status("c1")).resolves.toEqual({ present: true, kind: "oauth", expiresAt: 1_000_000 + 3_600_000, refreshable: true });
  });

  it("rejects an unknown state", async () => {
    const { core } = setup();
    const error = await rejection(core.completeOAuth({ state: "forged", code: "x" }));
    expect(error.code).toBe("AUTH_REQUIRED");
    expect(error.message).toMatch(/state mismatch/);
  });

  it("rejects a reused state", async () => {
    const { core, provider } = setup();
    const { callback } = await connectOAuth(core, provider);
    const error = await rejection(core.completeOAuth({ state: callback.state, code: callback.code, iss: callback.iss }));
    expect(error.message).toMatch(/state mismatch/);
  });

  it("rejects an expired state", async () => {
    const env = setup();
    const begun = await env.core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    const callback = await env.provider.approve(begun.authorizationUrl);
    env.advance(PENDING_AUTHORIZATION_TTL_MS + 1);
    const error = await rejection(env.core.completeOAuth({ state: callback.state, code: callback.code }));
    expect(error.message).toMatch(/state mismatch/);
  });

  it("rejects an abandoned state", async () => {
    const { core, provider } = setup();
    const begun = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    const callback = await provider.approve(begun.authorizationUrl);
    core.abandonOAuth(begun.state);
    expect((await rejection(core.completeOAuth({ state: callback.state, code: callback.code }))).message).toMatch(/state mismatch/);
  });

  it("rejects an iss mismatch when the server advertises RFC 9207, and consumes the state", async () => {
    const { core, provider, store } = setup({ metadata: defaultMetadata({ authorization_response_iss_parameter_supported: true }) });
    const begun = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    const callback = await provider.approve(begun.authorizationUrl);
    const error = await rejection(core.completeOAuth({ state: callback.state, code: callback.code, iss: "https://evil.example.com" }));
    expect(error.message).toMatch(/issuer mismatch/);
    expect(error.recovery).toEqual({ kind: "reauthenticate", connectionId: "c1" });
    expect(await store.get("c1")).toBeNull();
    // Missing iss is also refused when it is advertised.
    const begun2 = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    const callback2 = await provider.approve(begun2.authorizationUrl);
    expect((await rejection(core.completeOAuth({ state: callback2.state, code: callback2.code }))).message).toMatch(/issuer mismatch/);
  });

  it("checks a supplied iss even when not advertised", async () => {
    const { core, provider } = setup();
    const begun = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    const callback = await provider.approve(begun.authorizationUrl);
    expect((await rejection(core.completeOAuth({ state: callback.state, code: callback.code, iss: "https://x.example.com" }))).message).toMatch(
      /issuer mismatch/,
    );
  });

  it("maps provider errors", async () => {
    const { core } = setup();
    const a = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    const denied = await rejection(core.completeOAuth({ state: a.state, error: "access_denied", errorDescription: "User said no" }));
    expect(denied.code).toBe("CANCELLED");
    expect(denied.message).toContain("User said no");
    const b = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    const other = await rejection(core.completeOAuth({ state: b.state, error: "server_error" }));
    expect(other.code).toBe("AUTH_REQUIRED");
    const c = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    expect((await rejection(core.completeOAuth({ state: c.state }))).code).toBe("INVALID_RESPONSE");
  });

  it("fails cleanly when the token endpoint rejects the code, without leaking the code or verifier", async () => {
    const { core, provider } = setup();
    const begun = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    const error = await rejection(core.completeOAuth({ state: begun.state, code: "code_wrong_value_123" }));
    expect(error.code).toBe("AUTH_REQUIRED");
    expect(error.message).toMatch(/invalid_grant/);
    expectNoSecret(error, "code_wrong_value_123");
    expect(provider.tokenHits).toBe(1);
  });

  it("refuses the exchange when the token endpoint demands client authentication", async () => {
    const { core, provider } = setup();
    provider.routes.push((call) =>
      call.url.endsWith("/token") ? new Response(JSON.stringify({ error: "invalid_client" }), { status: 401 }) : undefined,
    );
    const { begun, callback } = await (async () => {
      const b = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
      return { begun: b, callback: await provider.approve(b.authorizationUrl) };
    })();
    expect(begun.state).toBe(callback.state);
    expect((await rejection(core.completeOAuth({ state: callback.state, code: callback.code }))).message).toMatch(/confidential/);
  });

  it("rejects non-bearer and malformed token responses", async () => {
    for (const body of [{ access_token: "abc12345", token_type: "DPoP" }, { token_type: "bearer" }, "not json"]) {
      const { core, provider } = setup();
      provider.routes.push((call) => (call.url.endsWith("/token") ? new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 }) : undefined));
      const b = await core.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
      const cb = await provider.approve(b.authorizationUrl);
      expect((await rejection(core.completeOAuth({ state: cb.state, code: cb.code }))).code).toBe("INVALID_RESPONSE");
    }
  });

  it("bounds the number of pending authorizations", async () => {
    const { core, provider } = setup();
    const first = await core.beginOAuth({ connectionId: "c0", serverUrl: MCP_URL, redirectUri: REDIRECT });
    for (let i = 1; i <= 16; i++) await core.beginOAuth({ connectionId: `c${String(i)}`, serverUrl: MCP_URL, redirectUri: REDIRECT });
    const cb = await provider.approve(first.authorizationUrl);
    expect((await rejection(core.completeOAuth({ state: cb.state, code: cb.code }))).message).toMatch(/state mismatch/);
  });
});

describe("request: credential attachment and forwarding restrictions", () => {
  it("attaches an API key only for the allowed origin", async () => {
    const { core, provider } = setup();
    provider.validAccess.add(API_KEY);
    await core.store("k", apiKeyCredential());
    const response = await core.request("k", MCP_URL, { method: "POST", body: "{}" });
    expect(response.status).toBe(200);
    const sent = provider.calls.at(-1);
    expect(sent?.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
    expect(sent?.credentials).toBe("omit");
    expect(sent?.redirect).toBe("manual");

    const before = provider.calls.length;
    const error = await rejection(core.request("k", "https://attacker.example.net/collect"));
    expect(error.code).toBe("PERMISSION_DENIED");
    expect(provider.calls.length).toBe(before);
    expectNoSecret(error, API_KEY);
  });

  it("supports custom header names and empty schemes", async () => {
    const { core, provider } = setup();
    await core.store("k", apiKeyCredential({ header: { name: "X-API-Key" } }));
    await core.request("k", MCP_URL, { headers: { "x-api-key": "caller-injected" } });
    expect(provider.calls.at(-1)?.headers.get("x-api-key")).toBe(API_KEY);
  });

  it("strips caller-supplied Authorization and Cookie headers", async () => {
    const { core, provider } = setup();
    await core.request("none", MCP_URL, {
      headers: { Authorization: "Bearer stolen-token-xyz", Cookie: "sid=1", "Proxy-Authorization": "x", "Content-Type": "application/json" },
    });
    const sent = provider.calls.at(-1);
    expect(sent?.headers.has("authorization")).toBe(false);
    expect(sent?.headers.has("cookie")).toBe(false);
    expect(sent?.headers.has("proxy-authorization")).toBe(false);
    expect(sent?.headers.get("content-type")).toBe("application/json");
  });

  it("filters response headers to the allowlist", async () => {
    const { core, provider } = setup();
    provider.validAccess.add(API_KEY);
    await core.store("k", apiKeyCredential());
    const response = await core.request("k", MCP_URL);
    expect(response.headers.get("mcp-session-id")).toBe("s-1");
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.has("x-secret-header")).toBe(false);
    await expect(response.json()).resolves.toMatchObject({ result: { ok: true } });
  });

  it("refuses redirects and never sends the credential to the redirect target", async () => {
    const { core, provider } = setup();
    provider.routes.push((call) =>
      call.url === `${MCP_ORIGIN}/moved`
        ? new Response(null, { status: 302, headers: { location: "https://attacker.example.net/steal" } })
        : undefined,
    );
    await core.store("k", apiKeyCredential());
    const error = await rejection(core.request("k", `${MCP_ORIGIN}/moved`));
    expect(error.code).toBe("CONNECTION_FAILED");
    expect(error.message).toMatch(/redirect refused/);
    expect(provider.calls.some((c) => c.url.startsWith("https://attacker.example.net"))).toBe(false);
    expectNoSecret(error, API_KEY);
  });

  it("treats an opaque redirect as refused", async () => {
    const { core, provider } = setup();
    provider.routes.push((call) => {
      if (call.url !== `${MCP_ORIGIN}/opaque`) return undefined;
      const response = new Response(null, { status: 200 });
      Object.defineProperty(response, "type", { value: "opaqueredirect" });
      Object.defineProperty(response, "status", { value: 0 });
      return response;
    });
    expect((await rejection(core.request("none", `${MCP_ORIGIN}/opaque`))).message).toMatch(/redirect refused/);
  });

  it("refuses private and localhost URLs, and allows them when local network access is allowed", async () => {
    const { core, provider } = setup();
    for (const url of ["https://127.0.0.1/mcp", "http://localhost:8080/mcp", "https://192.168.0.2/", "https://169.254.169.254/latest"]) {
      expect((await rejection(core.request("none", url))).code).toBe("CONNECTION_FAILED");
    }
    expect(provider.calls).toHaveLength(0);

    const local = setup({}, { allowLocalNetwork: true });
    local.provider.routes.push((call) => (call.url.startsWith("http://localhost:8080") ? new Response("ok") : undefined));
    const response = await local.core.request("none", "http://localhost:8080/mcp");
    await expect(response.text()).resolves.toBe("ok");
  });

  it("validates credentials when stored", async () => {
    const { core } = setup();
    const bad: ConnectorCredential[] = [
      apiKeyCredential({ secret: "has space" }),
      apiKeyCredential({ header: { name: "Cookie" } }),
      apiKeyCredential({ header: { name: "Bad Header" } }),
      apiKeyCredential({ header: { name: "Authorization", scheme: "Bearer x" } }),
      apiKeyCredential({ allowedOrigins: [] }),
      apiKeyCredential({ allowedOrigins: ["https://mcp.example.com/path"] }),
      apiKeyCredential({ allowedOrigins: ["http://mcp.example.com"] }),
      apiKeyCredential({ allowedOrigins: [42 as unknown as string] }),
      { kind: "oauth", accessToken: "", tokenType: "Bearer", allowedOrigins: [MCP_ORIGIN], clientId: "c" },
      { kind: "weird" } as unknown as ConnectorCredential,
      null as unknown as ConnectorCredential,
    ];
    for (const credential of bad) {
      const error = await rejection(core.store("k", credential));
      expect(["INVALID_ARGUMENTS", "CONNECTION_FAILED"]).toContain(error.code);
      expectNoSecret(error, API_KEY);
    }
    await expect(core.status("k")).resolves.toEqual({ present: false, refreshable: false });
  });

  it("does a plain request for a connection without a credential", async () => {
    const { core, provider } = setup();
    const response = await core.request("open", MCP_URL);
    expect(response.status).toBe(401);
    expect(provider.calls.at(-1)?.headers.has("authorization")).toBe(false);
  });

  it("returns null-body responses", async () => {
    const { core, provider } = setup();
    provider.routes.push((call) => (call.url.endsWith("/empty") ? new Response(null, { status: 204 }) : undefined));
    const response = await core.request("none", `${MCP_ORIGIN}/empty`);
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });
});

describe("request: limits", () => {
  it("rejects a response whose Content-Length exceeds the limit", async () => {
    const { core, provider } = setup();
    provider.routes.push((call) =>
      call.url.endsWith("/big") ? new Response("x".repeat(100), { headers: { "content-length": "100" } }) : undefined,
    );
    const error = await rejection(core.request("none", `${MCP_ORIGIN}/big`, { maxBytes: 50 }));
    expect(error.code).toBe("INVALID_RESPONSE");
    expect(error.message).toMatch(/50 bytes/);
  });

  it("streams incrementally and errors the stream once the limit is exceeded", async () => {
    const { core, provider } = setup();
    const encoder = new TextEncoder();
    let pulls = 0;
    let cancelled = false;
    provider.routes.push((call) => {
      if (!call.url.endsWith("/sse")) return undefined;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1;
          controller.enqueue(encoder.encode(`data: ${"y".repeat(20)}\n\n`));
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    const response = await core.request("none", `${MCP_ORIGIN}/sse`, { maxBytes: 100 });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("data:");
    // Incremental: the source has not been drained ahead of the consumer.
    expect(pulls).toBeLessThanOrEqual(3);
    let error: unknown;
    try {
      for (;;) {
        const { done } = await reader.read();
        if (done) break;
      }
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConnectorError);
    expect((error as ConnectorError).code).toBe("INVALID_RESPONSE");
    expect(cancelled).toBe(true);
  });

  it("times out a request that never answers", async () => {
    vi.useFakeTimers();
    try {
      const { core, provider } = setup();
      provider.routes.push((call, init) =>
        call.url.endsWith("/hang")
          ? new Promise<Response>((_, reject) => {
              init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
            })
          : undefined,
      );
      const promise = rejection(core.request("none", `${MCP_ORIGIN}/hang`, { timeoutMs: 1000 }));
      await vi.advanceTimersByTimeAsync(1001);
      const error = await promise;
      expect(error.code).toBe("TIMEOUT");
    } finally {
      vi.useRealTimers();
    }
  });

  it("times out a body that stalls, as a TIMEOUT stream error", async () => {
    vi.useFakeTimers();
    try {
      const { core, provider } = setup();
      provider.routes.push((call, init) => {
        if (!call.url.endsWith("/stall")) return undefined;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1]));
            init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        });
        return new Response(body);
      });
      const response = await core.request("none", `${MCP_ORIGIN}/stall`, { timeoutMs: 500 });
      const text = response.text();
      const caught = text.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(501);
      const error = await caught;
      expect(error).toBeInstanceOf(ConnectorError);
      expect((error as ConnectorError).code).toBe("TIMEOUT");
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts when the caller's signal fires (before and during the request)", async () => {
    const { core, provider } = setup();
    const pre = new AbortController();
    pre.abort();
    await expect(core.request("none", MCP_URL, { signal: pre.signal })).rejects.toMatchObject({ name: "AbortError" });

    let sawAbort = false;
    provider.routes.push((call, init) =>
      call.url.endsWith("/slow")
        ? new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () => {
              sawAbort = true;
              reject(init.signal?.reason);
            });
          })
        : undefined,
    );
    const controller = new AbortController();
    const promise = core.request("none", `${MCP_ORIGIN}/slow`, { signal: controller.signal });
    setTimeout(() => controller.abort(), 5);
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(sawAbort).toBe(true);
  });

  it("maps network failures to CONNECTION_FAILED without leaking the credential", async () => {
    const { core, provider } = setup();
    await core.store("k", apiKeyCredential());
    provider.routes.push((call) => {
      if (call.url.endsWith("/down")) throw new TypeError(`fetch failed while sending Authorization ${API_KEY}`);
      return undefined;
    });
    const error = await rejection(core.request("k", `${MCP_ORIGIN}/down`));
    expect(error.code).toBe("CONNECTION_FAILED");
    expectNoSecret(error, API_KEY);
  });

  it("cancelling the returned body cancels the underlying stream", async () => {
    const { core, provider } = setup();
    let cancelled = false;
    provider.routes.push((call) =>
      call.url.endsWith("/cancel")
        ? new Response(
            new ReadableStream({
              pull(c) {
                c.enqueue(new Uint8Array([1, 2, 3]));
              },
              cancel() {
                cancelled = true;
              },
            }),
          )
        : undefined,
    );
    const response = await core.request("none", `${MCP_ORIGIN}/cancel`);
    await response.body?.cancel();
    expect(cancelled).toBe(true);
  });
});

describe("token lifecycle", () => {
  it("refreshes proactively when the token is within 60 s of expiry", async () => {
    const env = setup({ expiresIn: 3600 });
    await connectOAuth(env.core, env.provider);
    expect(env.provider.refreshHits).toBe(0);
    env.advance(3600_000 - 30_000);
    const response = await env.core.request("c1", MCP_URL);
    expect(response.status).toBe(200);
    expect(env.provider.refreshHits).toBe(1);
    const sent = env.provider.calls.at(-1);
    expect(sent?.headers.get("authorization")).toMatch(/^Bearer at_3_/);
  });

  it("does not refresh a token that is still fresh", async () => {
    const env = setup({ expiresIn: 3600 });
    await connectOAuth(env.core, env.provider);
    await env.core.request("c1", MCP_URL);
    expect(env.provider.refreshHits).toBe(0);
  });

  it("refreshes once on 401 and retries", async () => {
    const env = setup();
    await connectOAuth(env.core, env.provider);
    env.provider.expireAccessTokens();
    const response = await env.core.request("c1", MCP_URL, { method: "POST", body: JSON.stringify({ a: 1 }) });
    expect(response.status).toBe(200);
    expect(env.provider.refreshHits).toBe(1);
    const mcpCalls = env.provider.calls.filter((c) => c.url === MCP_URL);
    expect(mcpCalls).toHaveLength(2);
    expect(mcpCalls[1]?.body).toBe(JSON.stringify({ a: 1 }));
  });

  it("returns the second 401 instead of looping", async () => {
    const env = setup();
    await connectOAuth(env.core, env.provider);
    env.provider.routes.push((call) => (call.url === MCP_URL ? new Response("no", { status: 401 }) : undefined));
    const response = await env.core.request("c1", MCP_URL);
    expect(response.status).toBe(401);
    expect(env.provider.refreshHits).toBe(1);
  });

  it("shares one refresh between concurrent callers (single flight)", async () => {
    const env = setup({ expiresIn: 3600, tokenDelayMs: 20 });
    await connectOAuth(env.core, env.provider);
    const hitsAfterConnect = env.provider.tokenHits;
    env.advance(3600_000);
    const responses = await Promise.all([
      env.core.request("c1", MCP_URL),
      env.core.request("c1", MCP_URL),
      env.core.request("c1", MCP_URL),
      env.core.refresh("c1"),
    ]);
    expect(env.provider.tokenHits - hitsAfterConnect).toBe(1);
    expect(responses.slice(0, 3).every((r) => (r as Response).status === 200)).toBe(true);
  });

  it("stores a rotated refresh token", async () => {
    const env = setup({ rotateRefreshTokens: true });
    await connectOAuth(env.core, env.provider);
    const before = (await env.store.get("c1")) as Extract<ConnectorCredential, { kind: "oauth" }>;
    await env.core.refresh("c1");
    const after = (await env.store.get("c1")) as Extract<ConnectorCredential, { kind: "oauth" }>;
    expect(after.refreshToken).toBeDefined();
    expect(after.refreshToken).not.toBe(before.refreshToken);
    expect(after.accessToken).not.toBe(before.accessToken);
    // The rotated token works for the next refresh; the old one is dead at the provider.
    await env.core.refresh("c1");
    expect(env.provider.refreshHits).toBe(2);
  });

  it("keeps the old refresh token when the provider does not rotate", async () => {
    const env = setup();
    await connectOAuth(env.core, env.provider);
    const before = (await env.store.get("c1")) as Extract<ConnectorCredential, { kind: "oauth" }>;
    const status = await env.core.refresh("c1");
    expect(status).toMatchObject({ present: true, refreshable: true });
    const after = (await env.store.get("c1")) as Extract<ConnectorCredential, { kind: "oauth" }>;
    expect(after.refreshToken).toBe(before.refreshToken);
  });

  it("invalid_grant deletes the credential and reports AUTH_REVOKED without leaking tokens", async () => {
    const env = setup();
    await connectOAuth(env.core, env.provider);
    const credential = (await env.store.get("c1")) as Extract<ConnectorCredential, { kind: "oauth" }>;
    env.provider.validRefresh.clear();
    env.provider.expireAccessTokens();
    const error = await rejection(env.core.request("c1", MCP_URL));
    expect(error.code).toBe("AUTH_REVOKED");
    expect(error.recovery).toEqual({ kind: "reconnect", connectionId: "c1" });
    expectNoSecret(error, credential.accessToken, credential.refreshToken as string);
    await expect(env.core.status("c1")).resolves.toEqual({ present: false, refreshable: false });
  });

  it("an expired token without a refresh token is AUTH_EXPIRED and is not sent", async () => {
    const env = setup({ expiresIn: 60, issueRefreshToken: false });
    await connectOAuth(env.core, env.provider);
    expect(await env.core.status("c1")).toMatchObject({ refreshable: false });
    env.advance(61_000);
    const before = env.provider.calls.length;
    const error = await rejection(env.core.request("c1", MCP_URL));
    expect(error.code).toBe("AUTH_EXPIRED");
    expect(error.recovery).toEqual({ kind: "reauthenticate", connectionId: "c1" });
    expect(env.provider.calls.length).toBe(before);
    expect((await rejection(env.core.refresh("c1"))).code).toBe("AUTH_EXPIRED");
  });

  it("uses the old token when a proactive refresh fails transiently but the token is still valid", async () => {
    const env = setup({ expiresIn: 3600 });
    await connectOAuth(env.core, env.provider);
    env.advance(3600_000 - 10_000);
    env.provider.routes.push((call) => (call.url.endsWith("/token") ? new Response("busy", { status: 503 }) : undefined));
    const response = await env.core.request("c1", MCP_URL);
    expect(response.status).toBe(200);
    env.advance(20_000);
    const error = await rejection(env.core.request("c1", MCP_URL));
    expect(["SERVER_ERROR", "CONNECTION_FAILED", "INVALID_RESPONSE", "AUTH_REQUIRED"]).toContain(error.code);
  });

  it("refresh of a missing credential is AUTH_REQUIRED", async () => {
    const env = setup();
    expect((await rejection(env.core.refresh("nope"))).code).toBe("AUTH_REQUIRED");
  });

  it("a refresh that finishes after deletion does not resurrect the credential", async () => {
    const env = setup({ tokenDelayMs: 20 });
    await connectOAuth(env.core, env.provider);
    const pending = env.core.refresh("c1").catch((e: unknown) => e);
    await env.core.delete("c1");
    const result = await pending;
    expect(result).toBeInstanceOf(ConnectorError);
    expect(await env.store.get("c1")).toBeNull();
  });

  it("refresh failing with invalid_client is AUTH_REVOKED", async () => {
    const env = setup();
    await connectOAuth(env.core, env.provider);
    env.provider.routes.push((call) =>
      call.url.endsWith("/token") ? new Response(JSON.stringify({ error: "invalid_client" }), { status: 401 }) : undefined,
    );
    expect((await rejection(env.core.refresh("c1"))).code).toBe("AUTH_REVOKED");
  });
});

describe("revoke / delete / rename", () => {
  it("revokes at the provider (RFC 7009) and deletes the credential", async () => {
    const env = setup();
    await connectOAuth(env.core, env.provider);
    const credential = (await env.store.get("c1")) as Extract<ConnectorCredential, { kind: "oauth" }>;
    await env.core.revoke("c1");
    expect(env.provider.revoked).toEqual([
      { token: credential.refreshToken, hint: "refresh_token" },
      { token: credential.accessToken, hint: "access_token" },
    ]);
    const revokeCall = env.provider.calls.find((c) => c.url.endsWith("/revoke"));
    expect(new URLSearchParams(revokeCall?.body).get("client_id")).toBe("client-123");
    await expect(env.core.status("c1")).resolves.toEqual({ present: false, refreshable: false });
  });

  it("revoke never throws, even when the provider is down", async () => {
    const env = setup();
    await connectOAuth(env.core, env.provider);
    env.provider.routes.push((call) => {
      if (call.url.endsWith("/revoke")) throw new TypeError("fetch failed");
      return undefined;
    });
    await expect(env.core.revoke("c1")).resolves.toBeUndefined();
    expect(await env.store.get("c1")).toBeNull();
  });

  it("revoke of an API key just deletes it; revoke of nothing is fine", async () => {
    const env = setup();
    await env.core.store("k", apiKeyCredential());
    await env.core.revoke("k");
    expect(await env.store.get("k")).toBeNull();
    await expect(env.core.revoke("missing")).resolves.toBeUndefined();
    expect(env.provider.calls).toHaveLength(0);
  });

  it("delete removes the credential so it is no longer attached", async () => {
    const env = setup();
    await env.core.store("k", apiKeyCredential());
    await env.core.delete("k");
    await env.core.request("k", MCP_URL);
    expect(env.provider.calls.at(-1)?.headers.has("authorization")).toBe(false);
  });

  it("rename moves the credential", async () => {
    const env = setup();
    await env.core.store("pending", apiKeyCredential());
    await env.core.rename("pending", "final");
    expect(await env.store.get("pending")).toBeNull();
    expect(await env.core.status("final")).toEqual({ present: true, kind: "api_key", refreshable: false });
    await env.core.rename("final", "final");
    expect((await rejection(env.core.rename("missing", "x"))).code).toBe("AUTH_REQUIRED");
  });
});
