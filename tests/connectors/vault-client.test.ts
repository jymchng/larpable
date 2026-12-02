import { afterEach, describe, expect, it } from "vitest";

import { ConnectorError } from "@/connectors/core/errors";
import type { ConnectorCredential } from "@/connectors/core/types";
import { createVaultCore } from "@/connectors/auth/vault-core";
import {
  createConnectorVault,
  createInProcessVault,
  createVaultClient,
  deserializeError,
  type VaultPort,
} from "@/connectors/auth/vault-client";
import { createVaultWorkerHandler, serializeError } from "@/connectors/auth/vault-worker";
import { VAULT_METHODS, isVaultMethod, type VaultResponseMessage } from "@/connectors/auth/vault-protocol";
import { AS_URL, createMockProvider, MCP_ORIGIN, MCP_URL } from "./vault-mock-provider";

const API_KEY = "fake-api-key-TOPSECRET-0123456789";
const REDIRECT = "https://app.larpable.test/oauth/callback.html";

const channels: MessageChannel[] = [];
afterEach(() => {
  for (const channel of channels.splice(0)) {
    channel.port1.close();
    channel.port2.close();
  }
});

function setup() {
  const provider = createMockProvider();
  const core = createVaultCore({ fetch: provider.fetch });
  const channel = new MessageChannel();
  channels.push(channel);
  /** Everything the worker sent to the main thread, for leak assertions. */
  const outbound: VaultResponseMessage[] = [];
  const handle = createVaultWorkerHandler(core, (message, transfer) => {
    outbound.push(message);
    channel.port2.postMessage(message, transfer ?? []);
  });
  channel.port2.onmessage = (event) => {
    void handle(event.data);
  };
  const vault = createVaultClient(channel.port1 as unknown as VaultPort);
  return { provider, core, vault, outbound, handle, channel };
}

const apiKey: ConnectorCredential = {
  kind: "api_key",
  secret: API_KEY,
  header: { name: "Authorization", scheme: "Bearer" },
  allowedOrigins: [MCP_ORIGIN],
};

describe("vault client over the worker protocol", () => {
  it("stores a key, reports status, and never sends the secret back", async () => {
    const { vault, provider, outbound } = setup();
    provider.validAccess.add(API_KEY);
    await vault.store("k", apiKey);
    await expect(vault.status("k")).resolves.toEqual({ present: true, kind: "api_key", refreshable: false });
    const response = await vault.fetchFor("k")(MCP_URL, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("mcp-session-id")).toBe("s-1");
    expect(response.headers.has("x-secret-header")).toBe(false);
    await expect(response.json()).resolves.toMatchObject({ result: { ok: true } });
    expect(provider.calls.at(-1)?.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
    const serialized = JSON.stringify(outbound, (_key, value: unknown) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : value));
    expect(serialized).not.toContain(API_KEY);
  });

  it("streams response chunks incrementally", async () => {
    const { vault, provider } = setup();
    let push: ((text: string | null) => void) | undefined;
    provider.routes.push((call) => {
      if (!call.url.endsWith("/sse")) return undefined;
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          push = (text) => (text === null ? controller.close() : controller.enqueue(encoder.encode(text)));
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    const response = await vault.fetchFor("none")(`${MCP_ORIGIN}/sse`);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    push?.("data: one\n\n");
    expect(decoder.decode((await reader.read()).value)).toBe("data: one\n\n");
    push?.("data: two\n\n");
    expect(decoder.decode((await reader.read()).value)).toBe("data: two\n\n");
    push?.(null);
    expect((await reader.read()).done).toBe(true);
  });

  it("carries ArrayBuffer, typed-array, URLSearchParams and Blob bodies", async () => {
    const { vault, provider } = setup();
    const f = vault.fetchFor("none");
    await f(MCP_URL, { method: "POST", body: new TextEncoder().encode("bytes").buffer });
    expect(provider.calls.at(-1)?.body).toBe("bytes");
    await f(MCP_URL, { method: "POST", body: new TextEncoder().encode("xxview").subarray(2) });
    expect(provider.calls.at(-1)?.body).toBe("view");
    await f(MCP_URL, { method: "POST", body: new URLSearchParams({ a: "1" }) });
    expect(provider.calls.at(-1)?.body).toBe("a=1");
    await f(MCP_URL, { method: "POST", body: new Blob(["blob"]) });
    expect(provider.calls.at(-1)?.body).toBe("blob");
    await expect(f(MCP_URL, { method: "POST", body: new ReadableStream() })).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  });

  it("propagates typed errors", async () => {
    const { vault } = setup();
    await vault.store("k", apiKey);
    const error = await vault.fetchFor("k")("https://attacker.example.net/").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectorError);
    expect((error as ConnectorError).code).toBe("PERMISSION_DENIED");
    const refused = await vault.fetchFor("none")("https://127.0.0.1/").catch((e: unknown) => e);
    expect((refused as ConnectorError).code).toBe("CONNECTION_FAILED");
    const refresh = await vault.refresh("k").catch((e: unknown) => e);
    expect((refresh as ConnectorError).code).toBe("AUTH_EXPIRED");
    expect((refresh as ConnectorError).recovery).toEqual({ kind: "reauthenticate", connectionId: "k" });
  });

  it("errors the body stream when the size limit is exceeded mid-stream", async () => {
    const { vault, provider } = setup();
    provider.routes.push((call) =>
      call.url.endsWith("/big")
        ? new Response(
            new ReadableStream({
              pull(c) {
                c.enqueue(new Uint8Array(40));
              },
            }),
          )
        : undefined,
    );
    const response = await vault.fetchFor("none")(`${MCP_ORIGIN}/big`, { maxBytes: 100 });
    const error = await response.arrayBuffer().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectorError);
    expect((error as ConnectorError).code).toBe("INVALID_RESPONSE");
  });

  it("aborts a pending request in the worker", async () => {
    const { vault, provider } = setup();
    let workerSawAbort = false;
    provider.routes.push((call, init) =>
      call.url.endsWith("/slow")
        ? new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () => {
              workerSawAbort = true;
              reject(init.signal?.reason);
            });
          })
        : undefined,
    );
    const controller = new AbortController();
    const promise = vault.fetchFor("none")(`${MCP_ORIGIN}/slow`, { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 20));
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((r) => setTimeout(r, 20));
    expect(workerSawAbort).toBe(true);

    const already = new AbortController();
    already.abort();
    await expect(vault.fetchFor("none")(MCP_URL, { signal: already.signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("aborting mid-stream errors the body and cancels the worker's upstream", async () => {
    const { vault, provider } = setup();
    let upstreamCancelled = false;
    provider.routes.push((call) =>
      call.url.endsWith("/stream")
        ? new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode("first"));
              },
              cancel() {
                upstreamCancelled = true;
              },
            }),
          )
        : undefined,
    );
    const controller = new AbortController();
    const response = await vault.fetchFor("none")(`${MCP_ORIGIN}/stream`, { signal: controller.signal });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("first");
    controller.abort();
    await expect(reader.read()).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((r) => setTimeout(r, 30));
    expect(upstreamCancelled).toBe(true);
  });

  it("cancelling the body tells the worker to stop", async () => {
    const { vault, provider } = setup();
    let upstreamCancelled = false;
    provider.routes.push((call) =>
      call.url.endsWith("/stream2")
        ? new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(new Uint8Array([1]));
              },
              cancel() {
                upstreamCancelled = true;
              },
            }),
          )
        : undefined,
    );
    const response = await vault.fetchFor("none")(`${MCP_ORIGIN}/stream2`);
    await response.body?.cancel();
    await new Promise((r) => setTimeout(r, 30));
    expect(upstreamCancelled).toBe(true);
  });

  it("returns null-body responses", async () => {
    const { vault, provider } = setup();
    provider.routes.push((call) => (call.url.endsWith("/nobody") ? new Response(null, { status: 204 }) : undefined));
    const response = await vault.fetchFor("none")(`${MCP_ORIGIN}/nobody`);
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  it("runs the OAuth flow through the worker; tokens never cross to the main thread", async () => {
    const { vault, provider, outbound } = setup();
    const { authorizationUrl, state } = await vault.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    expect(authorizationUrl.startsWith(`${AS_URL}/authorize?`)).toBe(true);
    const callback = await provider.approve(authorizationUrl);
    expect(callback.state).toBe(state);
    const result = await vault.completeOAuth({ state, code: callback.code, iss: callback.iss });
    expect(result.connectionId).toBe("c1");
    const response = await vault.fetchFor("c1")(MCP_URL);
    expect(response.status).toBe(200);
    await response.text();
    const tokens = [...provider.validAccess, ...provider.validRefresh];
    expect(tokens.length).toBeGreaterThan(0);
    const serialized = JSON.stringify(outbound, (_key, value: unknown) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : value));
    for (const token of tokens) expect(serialized).not.toContain(token);
    await vault.rename("c1", "c2");
    await expect(vault.status("c2")).resolves.toMatchObject({ present: true, kind: "oauth" });
    await vault.revoke("c2");
    await expect(vault.status("c2")).resolves.toMatchObject({ present: false });
    expect(provider.revoked.length).toBe(2);
    await vault.store("k", apiKey);
    await vault.delete("k");
    await expect(vault.status("k")).resolves.toMatchObject({ present: false });
  });

  it("abandonOAuth reaches the worker", async () => {
    const { vault, provider } = setup();
    const { authorizationUrl, state } = await vault.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT });
    const callback = await provider.approve(authorizationUrl);
    vault.abandonOAuth(state);
    await expect(vault.completeOAuth({ state, code: callback.code })).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
  });

  it("beginOAuth honours its abort signal across the worker boundary", async () => {
    const { vault, provider } = setup();
    provider.routes.push((call, init) =>
      call.url.includes("/.well-known/oauth-protected-resource")
        ? new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)))
        : undefined,
    );
    const controller = new AbortController();
    const promise = vault.beginOAuth({ connectionId: "c1", serverUrl: MCP_URL, redirectUri: REDIRECT, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    const pre = new AbortController();
    pre.abort();
    await expect(vault.beginOAuth({ connectionId: "c", serverUrl: MCP_URL, redirectUri: REDIRECT, signal: pre.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("the worker handler ignores or rejects malformed messages", async () => {
    const posted: VaultResponseMessage[] = [];
    const core = createVaultCore({ fetch: createMockProvider().fetch });
    const handle = createVaultWorkerHandler(core, (m) => posted.push(m));
    await handle(null);
    await handle("x");
    await handle({ type: "call", id: "1" });
    await handle({ type: "call", id: 1, method: "exfiltrate", args: [] });
    await handle({ type: "call", id: 2, method: "status", args: [42] });
    await handle({ type: "fetch", id: 3, connectionId: 5, url: MCP_URL });
    await handle({ type: "fetch", id: 4, connectionId: "c", url: "https://127.0.0.1/", init: null });
    await handle({ type: "abort", id: 99 });
    await handle({ type: "unknown", id: 5 });
    expect(posted.map((m) => m.type)).toEqual(["error", "error", "error", "error"]);
    expect(posted.every((m) => m.type === "error" && m.error.kind === "connector")).toBe(true);
  });

  it("dispose rejects in-flight calls and fetches and terminates the port", async () => {
    let terminated = false;
    const sent: unknown[] = [];
    const port: VaultPort = {
      postMessage: (m) => sent.push(m),
      onmessage: null,
      terminate: () => {
        terminated = true;
      },
    };
    const vault = createVaultClient(port);
    const status = vault.status("x");
    const fetching = vault.fetchFor("x")(MCP_URL);
    await new Promise((r) => setTimeout(r, 0));
    vault.dispose();
    await expect(status).rejects.toMatchObject({ code: "CANCELLED" });
    await expect(fetching).rejects.toMatchObject({ code: "CANCELLED" });
    expect(terminated).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it("dispose errors an open body stream", async () => {
    let onmessage = null as ((ev: MessageEvent) => void) | null;
    const port: VaultPort = {
      postMessage: () => undefined,
      get onmessage() {
        return onmessage;
      },
      set onmessage(v) {
        onmessage = v;
      },
    };
    const vault = createVaultClient(port);
    const fetching = vault.fetchFor("x")(MCP_URL);
    await new Promise((r) => setTimeout(r, 0));
    onmessage?.({ data: { type: "response-start", id: 1, status: 200, statusText: "OK", headers: [] } } as MessageEvent);
    onmessage?.({ data: { type: "bogus" } } as MessageEvent);
    onmessage?.({ data: null } as MessageEvent);
    const response = await fetching;
    vault.dispose();
    await expect(response.text()).rejects.toMatchObject({ code: "CANCELLED" });
  });
});

describe("error (de)serialization", () => {
  it("round-trips connector errors and aborts", () => {
    const original = new ConnectorError("RATE_LIMITED", "slow down", { retryAfterMs: 5000, status: 429, details: "d", recovery: { kind: "retry" } });
    const back = deserializeError(serializeError(original)) as ConnectorError;
    expect(back.toJSON()).toEqual(original.toJSON());
    expect(back.retryAfterMs).toBe(5000);
    expect(back.status).toBe(429);
    expect(deserializeError(serializeError(new DOMException("x", "AbortError"))).name).toBe("AbortError");
    expect(serializeError(new Error("boom"))).toMatchObject({ kind: "connector", code: "SERVER_ERROR" });
  });

  it("knows its methods", () => {
    expect(VAULT_METHODS).toContain("store");
    expect(isVaultMethod("store")).toBe(true);
    expect(isVaultMethod("get")).toBe(false);
  });
});

describe("in-process vault and factory", () => {
  it("createInProcessVault exposes the same API over the core", async () => {
    const provider = createMockProvider();
    provider.validAccess.add(API_KEY);
    const vault = createInProcessVault(createVaultCore({ fetch: provider.fetch }));
    await vault.store("k", apiKey);
    expect((await vault.fetchFor("k")(MCP_URL)).status).toBe(200);
    await vault.rename("k", "k2");
    expect(await vault.status("k2")).toMatchObject({ present: true });
    await expect(vault.refresh("k2")).rejects.toMatchObject({ code: "AUTH_EXPIRED" });
    const begun = await vault.beginOAuth({ connectionId: "o", serverUrl: MCP_URL, redirectUri: REDIRECT });
    vault.abandonOAuth(begun.state);
    await expect(vault.completeOAuth({ state: begun.state, code: "x" })).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    await vault.revoke("k2");
    await vault.delete("k2");
    expect(await vault.status("k2")).toMatchObject({ present: false });
  });

  it("createConnectorVault falls back to in-process without Worker, and uses a supplied worker port", async () => {
    expect(typeof Worker).toBe("undefined");
    const provider = createMockProvider();
    const inProcess = createConnectorVault({ fetch: provider.fetch });
    await inProcess.store("k", apiKey);
    await inProcess.fetchFor("k")(MCP_URL);
    expect(provider.calls.at(-1)?.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);

    const viaFactory = createConnectorVault({ createWorker: () => null, fetch: provider.fetch });
    await expect(viaFactory.status("k")).resolves.toMatchObject({ present: false });

    const channel = new MessageChannel();
    channels.push(channel);
    const core = createVaultCore({ fetch: provider.fetch });
    const handle = createVaultWorkerHandler(core, (m, t) => channel.port2.postMessage(m, t ?? []));
    channel.port2.onmessage = (e) => void handle(e.data);
    const worker = createConnectorVault({ createWorker: () => channel.port1 as unknown as VaultPort });
    await worker.store("w", apiKey);
    await expect(worker.status("w")).resolves.toMatchObject({ present: true });
  });
});

describe("vault worker failure", () => {
  it("rejects pending and later calls instead of hanging when the worker errors", async () => {
    const posted: unknown[] = [];
    const port: VaultPort = { postMessage: (message) => posted.push(message), onmessage: null, onerror: null };
    const vault = createVaultClient(port);
    const pendingStatus = vault.status("c1");
    const pendingFetch = vault.fetchFor("c1")("https://mcp.example.test/mcp", { method: "POST", body: "{}" });
    await Promise.resolve();
    const event = new Event("error", { cancelable: true });
    (port.onerror as ((event: Event) => void) | null | undefined)?.(event);
    expect(event.defaultPrevented).toBe(true);
    await expect(pendingStatus).rejects.toMatchObject({ code: "CONNECTION_FAILED" });
    await expect(pendingFetch).rejects.toMatchObject({ code: "CONNECTION_FAILED" });
    await expect(vault.store("c2", { kind: "api_key", secret: "x".repeat(10), header: { name: "Authorization" }, allowedOrigins: [] })).rejects.toMatchObject({ code: "CONNECTION_FAILED" });
    await expect(vault.fetchFor("c1")("https://mcp.example.test/mcp")).rejects.toMatchObject({ code: "CONNECTION_FAILED" });
    expect(posted.length).toBeGreaterThan(0);
  });
});
