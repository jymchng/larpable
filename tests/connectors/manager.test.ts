import { describe, expect, it, vi } from "vitest";

import { createConnectorService, type ConnectorPlatformOptions } from "@/connectors/core/manager";
import { ConnectorError } from "@/connectors/core/errors";
import { MemoryConnectorRepository, STATE_VERSION, migrate } from "@/connectors/storage/repository";
import type { ToolContext } from "@/agent/tools/types";
import { capability, fakeVault, scriptedClient, type FakeVault, type ScriptedClient } from "./helpers";

const SERVER = "https://mcp.example.test/mcp";

function platform(overrides: Omit<Partial<ConnectorPlatformOptions>, "vault"> & { client?: ScriptedClient; vault?: FakeVault } = {}) {
  const client = overrides.client ?? scriptedClient();
  const vault: FakeVault = overrides.vault ?? fakeVault();
  const repository = overrides.repository ?? new MemoryConnectorRepository();
  const createMcpClient = vi.fn(() => client);
  let counter = 0;
  const service = createConnectorService({
    repository,
    vault,
    createMcpClient,
    legacyStorage: { getItem: () => null },
    randomId: () => `id${String((counter += 1))}`,
    now: () => 1_000,
    allowLocalNetwork: false,
    ...overrides,
  });
  return { service, client, vault, repository, createMcpClient };
}

const ctx = {} as unknown as ToolContext;

async function connectNone(service: ReturnType<typeof platform>["service"], name = "Acme Docs") {
  const connector = await service.addConnector({ name, serverUrl: SERVER, auth: { type: "none" } });
  const pending = await service.connect(connector.id, { type: "none" });
  const connection = await service.confirmConnection(pending.id, {});
  return { connector, pending, connection };
}

describe("connector manager", () => {
  it("initializes lazily from storage without opening connections", async () => {
    const { service, createMcpClient } = platform();
    expect(service.getSnapshot().ready).toBe(false);
    await service.initialize();
    await service.initialize();
    expect(service.getSnapshot().ready).toBe(true);
    expect(createMcpClient).not.toHaveBeenCalled();
    expect(service.getSnapshot().storageWarning).toMatch(/not saved/);
  });

  it("adds a connector with validated metadata and unique ids", async () => {
    const { service } = platform();
    await service.initialize();
    const first = await service.addConnector({ name: "Acme Docs", serverUrl: SERVER, auth: { type: "api_key", headerName: "X-Api-Key", scheme: "" } });
    const second = await service.addConnector({ name: "Acme Docs", serverUrl: SERVER, auth: { type: "oauth", scopes: ["read", "bad scope"] } });
    expect(first.id).toBe("acme-docs");
    expect(second.id).toBe("acme-docs-2");
    expect(first.authentication).toEqual({ type: "api_key", label: "API key", header: { name: "X-Api-Key", scheme: "" } });
    expect(second.authentication).toEqual({ type: "oauth", client: "public", scopes: ["read"] });
    expect(service.getSnapshot().connectors.map((connector) => connector.id)).toEqual(["acme-docs", "acme-docs-2"]);
    expect("createClient" in (service.getSnapshot().connectors[0] as object)).toBe(false);

    await expect(service.addConnector({ name: "", serverUrl: SERVER, auth: { type: "none" } })).rejects.toThrow(/name/);
    await expect(service.addConnector({ name: "x", serverUrl: "ftp://nope", auth: { type: "none" } })).rejects.toBeInstanceOf(ConnectorError);
    await expect(service.addConnector({ name: "x", serverUrl: "http://192.168.1.4/mcp", auth: { type: "none" } })).rejects.toBeInstanceOf(ConnectorError);
    await expect(service.addConnector({ name: "x", serverUrl: SERVER, website: "javascript:alert(1)", auth: { type: "none" } })).rejects.toThrow(/website/);
    await expect(service.addConnector({ name: "x", serverUrl: SERVER, auth: { type: "api_key", headerName: "Cookie" } })).rejects.toThrow(/Cookie/);
    await expect(service.addConnector({ name: "x", serverUrl: SERVER, auth: { type: "api_key", headerName: "bad header!" } })).rejects.toThrow(/header/);
  });

  it("connects only after discovery and the user's confirmation", async () => {
    const { service } = platform();
    await service.initialize();
    const connector = await service.addConnector({ name: "Acme Docs", serverUrl: SERVER, auth: { type: "none" } });
    const pending = await service.connect(connector.id, { type: "none" }, { label: "Work" });
    expect(pending.account).toEqual({ id: "acct-1", name: "Test Account" });
    expect(pending.capabilities.map((item) => item.name)).toEqual(["search_files", "send_message"]);
    expect(service.getSnapshot().connections).toHaveLength(0);
    const connection = await service.confirmConnection(pending.id, { send_message: false });
    expect(connection).toMatchObject({ status: "connected", label: "Work", connectorId: connector.id });
    expect(service.getSnapshot().permissions[connection.id]).toEqual({ search_files: true, send_message: false });
    await expect(service.confirmConnection(pending.id, {})).rejects.toThrow(/expired/);
  });

  it("cancelling a pending connection destroys its credential", async () => {
    const { service, vault, client } = platform();
    await service.initialize();
    const connector = await service.addConnector({ name: "Acme", serverUrl: SERVER, auth: { type: "api_key" } });
    const pending = await service.connect(connector.id, { type: "api_key", secret: "sk-test-secret-abcdef" });
    expect(vault.secrets.has(pending.id)).toBe(true);
    await service.cancelPending(pending.id);
    expect(vault.secrets.has(pending.id)).toBe(false);
    expect(client.closed).toBe(1);
    expect(service.getSnapshot().connections).toHaveLength(0);
  });

  it("rejects mismatched credentials, bad keys and disabled connectors, and cleans up failures", async () => {
    const failing = scriptedClient({ identify: () => Promise.reject(new ConnectorError("AUTH_REQUIRED")) });
    const { service, vault } = platform({ client: failing });
    await service.initialize();
    const connector = await service.addConnector({ name: "Acme", serverUrl: SERVER, auth: { type: "api_key" } });
    await expect(service.connect(connector.id, { type: "none" })).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    await expect(service.connect(connector.id, { type: "api_key", secret: "short" })).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    await expect(service.connect(connector.id, { type: "api_key", secret: "sk-test-secret-abcdef" })).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    expect(vault.secrets.size).toBe(0);
    expect(service.getSnapshot().busy).toEqual({});
    await service.updateConnector(connector.id, { disabled: true });
    await expect(service.connect(connector.id, { type: "api_key", secret: "sk-test-secret-abcdef" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(service.connect("missing", { type: "none" })).rejects.toMatchObject({ code: "CAPABILITY_NOT_FOUND" });
  });

  it("runs OAuth through the injected authorizer before any await", async () => {
    const vault = fakeVault();
    const authorize = vi.fn(async (input: { connectionId: string; scopes?: readonly string[] }) => {
      const begun = await vault.beginOAuth({ connectionId: input.connectionId, serverUrl: SERVER, redirectUri: "https://app.test/oauth/callback.html" });
      await vault.completeOAuth({ state: begun.state, code: "c" });
      return { expiresAt: 9_999, scopes: ["read"] };
    });
    const { service } = platform({ vault, authorize: authorize as never });
    await service.initialize();
    const connector = await service.addConnector({ name: "Acme", serverUrl: SERVER, auth: { type: "oauth", scopes: ["read"], clientId: "public-client" } });
    const pending = service.connect(connector.id, { type: "oauth" });
    // Synchronously called: the popup opens inside the click.
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(authorize.mock.calls[0]?.[0]).toMatchObject({ scopes: ["read"], clientId: "public-client", serverUrl: SERVER });
    const result = await pending;
    expect(result.authentication).toEqual({ type: "oauth", expiresAt: 9_999, scopes: ["read"] });
    expect(vault.oauthGrants).toBe(1);
  });

  it("keeps permissions when reconnecting and moves session switches to the replacement", async () => {
    const { service, vault } = platform();
    await service.initialize();
    const { connector, connection } = await connectNone(service);
    await service.setCapabilityEnabled(connection.id, "search_files", false);
    await service.setSessionConnectionEnabled("project-1", connection.id, false);
    const pending = await service.connect(connector.id, { type: "none" }, { replaces: connection.id });
    expect(pending.defaults.search_files).toBe(false);
    const replacement = await service.confirmConnection(pending.id, {});
    const snapshot = service.getSnapshot();
    expect(snapshot.connections.map((item) => item.id)).toEqual([replacement.id]);
    expect(snapshot.permissions[replacement.id]?.search_files).toBe(false);
    expect(snapshot.sessions["project-1"]?.disabledConnections).toEqual([replacement.id]);
    expect(vault.revoked).toContain(connection.id);
  });

  it("exposes tools to the agent per session, honouring switches", async () => {
    const { service, client } = platform();
    await service.initialize();
    const { connection } = await connectNone(service);
    const tools = service.agentTools({ sessionId: "project-1", prompt: "search" });
    const search = tools.tools.find((tool) => tool.definition.name === "acme_docs_search_files");
    expect(search).toBeDefined();
    expect(service.describeTool("acme_docs_search_files")).toMatchObject({ connectorName: "Acme Docs", connectionId: connection.id });
    expect((await search?.run({ query: "x" }, ctx))?.ok).toBe(true);
    expect(client.calls).toHaveLength(1);
    const after = service.getSnapshot();
    expect(after.audit[0]).toMatchObject({ ok: true, capability: "search_files", sessionId: "project-1" });
    expect(after.connections[0]?.lastUsedAt).toBe(1_000);

    await service.setSessionConnectionEnabled("project-1", connection.id, false);
    expect(service.agentTools({ sessionId: "project-1" }).tools.some((tool) => tool.definition.name === "acme_docs_search_files")).toBe(false);
    expect(service.agentTools({ sessionId: "project-2" }).tools.some((tool) => tool.definition.name === "acme_docs_search_files")).toBe(true);
    await service.setSessionConnectionEnabled("project-1", connection.id, true);
    expect(service.getSnapshot().sessions["project-1"]?.disabledConnections).toEqual([]);
    await expect(service.setSessionConnectionEnabled("bad id!", connection.id, true)).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    await expect(service.setCapabilityEnabled(connection.id, "nope", true)).rejects.toMatchObject({ code: "CAPABILITY_NOT_FOUND" });

    await service.clearAudit();
    expect(service.getSnapshot().audit).toEqual([]);
  });

  it("resolves approvals only through the service, and cancels them when the tool is disabled", async () => {
    const { service, client } = platform();
    await service.initialize();
    const { connection } = await connectNone(service);
    const send = service.agentTools({ sessionId: "s" }).tools.find((tool) => tool.definition.name === "acme_docs_send_message");
    const running = send?.run({ query: "hello" }, ctx);
    await vi.waitFor(() => {
      expect(service.getSnapshot().approvals).toHaveLength(1);
    });
    await service.setCapabilityEnabled(connection.id, "send_message", false);
    expect((await running)?.ok).toBe(false);
    expect(client.calls).toHaveLength(0);

    await service.setCapabilityEnabled(connection.id, "send_message", true);
    const again = service.agentTools({ sessionId: "s" }).tools.find((tool) => tool.definition.name === "acme_docs_send_message")?.run({}, ctx);
    await vi.waitFor(() => {
      expect(service.getSnapshot().approvals).toHaveLength(1);
    });
    service.resolveApproval(service.getSnapshot().approvals[0]?.id as string, "approved");
    expect((await again)?.ok).toBe(true);
  });

  it("marks a connection expired after an auth failure", async () => {
    const client = scriptedClient({ execute: () => Promise.reject(new ConnectorError("AUTH_REVOKED")) });
    const { service } = platform({ client });
    await service.initialize();
    await connectNone(service);
    const search = service.agentTools({ sessionId: "s" }).tools.find((tool) => tool.definition.name === "acme_docs_search_files");
    await search?.run({}, ctx);
    expect(service.getSnapshot().connections[0]).toMatchObject({ status: "expired", lastErrorCode: "AUTH_REVOKED" });
  });

  it("tests, refreshes, renames and disconnects connections", async () => {
    let tools = [capability("search_files", { permission: "search" }), capability("send_message", { permission: "execute" })];
    const client = scriptedClient();
    client.discover = async () => tools;
    const { service, vault } = platform({ client });
    await service.initialize();
    const { connection } = await connectNone(service);
    await service.setCapabilityEnabled(connection.id, "send_message", false);

    const tested = await service.testConnection(connection.id);
    expect(tested.status).toBe("connected");

    tools = [capability("send_message", { permission: "execute" }), capability("archive", { permission: "update" })];
    const refreshed = await service.refreshCapabilities(connection.id);
    expect(refreshed.capabilities.map((item) => item.name)).toEqual(["send_message", "archive"]);
    expect(service.getSnapshot().permissions[connection.id]).toEqual({ send_message: false, archive: true });

    await service.renameConnection(connection.id, "  Work  ");
    expect(service.getSnapshot().connections[0]?.label).toBe("Work");
    await service.renameConnection(connection.id, "");
    expect(service.getSnapshot().connections[0]?.label).toBeUndefined();

    await service.disconnect(connection.id);
    expect(service.getSnapshot().connections).toEqual([]);
    expect(service.getSnapshot().permissions[connection.id]).toBeUndefined();
    expect(vault.revoked).toEqual([connection.id]);
    await expect(service.disconnect(connection.id)).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
  });

  it("reports test failures on the connection", async () => {
    const client = scriptedClient();
    const { service } = platform({ client });
    await service.initialize();
    const { connection } = await connectNone(service);
    client.identify = () => Promise.reject(new TypeError("Failed to fetch"));
    await expect(service.testConnection(connection.id)).rejects.toMatchObject({ code: "CONNECTION_FAILED" });
    expect(service.getSnapshot().connections[0]).toMatchObject({ status: "error", lastErrorCode: "CONNECTION_FAILED" });
    client.discover = () => Promise.reject(new ConnectorError("AUTH_EXPIRED"));
    await expect(service.refreshCapabilities(connection.id)).rejects.toMatchObject({ code: "AUTH_EXPIRED" });
    expect(service.getSnapshot().connections[0]?.status).toBe("expired");
  });

  it("says a key-based connection must be reconnected when its credential is gone", async () => {
    const { service, vault } = platform();
    await service.initialize();
    const connector = await service.addConnector({ name: "Acme", serverUrl: SERVER, auth: { type: "api_key" } });
    const pending = await service.connect(connector.id, { type: "api_key", secret: "sk-test-secret-abcdef" });
    const connection = await service.confirmConnection(pending.id, {});
    vault.secrets.clear();
    await expect(service.testConnection(connection.id)).rejects.toMatchObject({ code: "AUTH_EXPIRED" });
  });

  it("deletes a connector with its connections and requests", async () => {
    const { service, vault } = platform();
    await service.initialize();
    const { connector, connection } = await connectNone(service);
    await service.deleteConnector(connector.id);
    expect(service.getSnapshot().connectors).toEqual([]);
    expect(service.getSnapshot().connections).toEqual([]);
    expect(vault.revoked).toEqual([connection.id]);
    await expect(service.deleteConnector(connector.id)).rejects.toMatchObject({ code: "CAPABILITY_NOT_FOUND" });
  });

  it("updates metadata and drops clients when a connector is disabled", async () => {
    const { service, client } = platform();
    await service.initialize();
    const { connector } = await connectNone(service);
    await service.agentTools({ sessionId: "s" }).tools.find((tool) => tool.definition.name === "acme_docs_search_files")?.run({}, ctx);
    const updated = await service.updateConnector(connector.id, { name: "Acme Wiki", website: "https://acme.test", description: "Wiki" });
    expect(updated).toMatchObject({ name: "Acme Wiki", website: "https://acme.test", description: "Wiki" });
    const closedBefore = client.closed;
    await service.updateConnector(connector.id, { disabled: true, website: "" });
    expect(client.closed).toBe(closedBefore + 1);
    const view = service.getSnapshot().connectors[0];
    expect(view?.disabled).toBe(true);
    expect(view?.website).toBeUndefined();
    expect(service.agentTools({ sessionId: "s" }).tools.some((tool) => tool.definition.name.startsWith("acme"))).toBe(false);
    await service.updateConnector(connector.id, { disabled: false });
    expect(service.getSnapshot().connectors[0]?.disabled).toBeUndefined();
  });

  it("persists state and restores it, expiring credentialed connections after a reload", async () => {
    const repository = new MemoryConnectorRepository();
    const first = platform({ repository });
    await first.service.initialize();
    await connectNone(first.service, "Open Server");
    const keyed = await first.service.addConnector({ name: "Keyed", serverUrl: SERVER, auth: { type: "api_key" } });
    const pending = await first.service.connect(keyed.id, { type: "api_key", secret: "sk-test-secret-abcdef" });
    await first.service.confirmConnection(pending.id, {});
    await first.service.dispose();

    const saved = JSON.stringify(await repository.load());
    expect(saved).not.toContain("sk-test-secret-abcdef");

    const second = platform({ repository });
    await second.service.initialize();
    const connections = second.service.getSnapshot().connections;
    expect(connections).toHaveLength(2);
    expect(connections.find((item) => item.authentication.type === "none")?.status).toBe("connected");
    expect(connections.find((item) => item.authentication.type === "api_key")).toMatchObject({ status: "expired", lastErrorCode: "AUTH_EXPIRED" });
  });

  it("imports the legacy Plugins MCP list once", async () => {
    const repository = new MemoryConnectorRepository();
    const legacyStorage = {
      getItem: () => JSON.stringify({ mcpServers: [{ name: "Old Docs", url: "https://old.test/mcp" }, { name: "Local", url: "http://10.0.0.2/mcp" }] }),
    };
    const first = platform({ repository, legacyStorage });
    await first.service.initialize();
    expect(first.service.getSnapshot().connectors.map((connector) => connector.name)).toEqual(["Old Docs"]);
    await first.service.deleteConnector("old-docs");
    await first.service.dispose();
    const second = platform({ repository, legacyStorage });
    await second.service.initialize();
    expect(second.service.getSnapshot().connectors).toEqual([]);
  });

  it("survives broken storage and drops invalid stored records", async () => {
    const broken = { volatile: false, load: () => Promise.reject(new Error("quota")), save: () => Promise.reject(new Error("disk full")) };
    const { service } = platform({ repository: broken });
    await service.initialize();
    expect(service.getSnapshot().storageWarning).toMatch(/could not be/);
    const repository = new MemoryConnectorRepository();
    await repository.save(migrate({ version: STATE_VERSION, connectors: [{ id: "ok", name: "Ok", serverUrl: "not a url", authentication: { type: "none" } }] }));
    const second = platform({ repository });
    await second.service.initialize();
    expect(second.service.getSnapshot().connectors.map((connector) => connector.id)).toEqual(["ok"]);
  });

  it("notifies subscribers and dismisses connect requests", async () => {
    const { service } = platform();
    await service.initialize();
    const connector = await service.addConnector({ name: "Acme Docs", serverUrl: SERVER, auth: { type: "none" } });
    const listener = vi.fn();
    const stop = service.subscribe(listener);
    const request = service.agentTools({ sessionId: "s" }).tools.find((tool) => tool.definition.name === "connectors_request_connection");
    await request?.run({ app: "Acme Docs", reason: "to read" }, ctx);
    const requests = service.getSnapshot().connectRequests;
    expect(requests).toEqual([expect.objectContaining({ connectorId: connector.id })]);
    expect(listener).toHaveBeenCalled();
    service.dismissConnectRequest(requests[0]?.id as string);
    expect(service.getSnapshot().connectRequests).toEqual([]);
    // Connecting satisfies a pending request.
    await request?.run({ app: "Acme Docs", reason: "to read" }, ctx);
    const pending = await service.connect(connector.id, { type: "none" });
    await service.confirmConnection(pending.id, {});
    expect(service.getSnapshot().connectRequests).toEqual([]);
    stop();
  });
});
