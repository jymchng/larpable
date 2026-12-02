// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";

import {
  emptyState,
  IndexedDbConnectorRepository,
  MemoryConnectorRepository,
  MAX_AUDIT_EVENTS,
  migrate,
  readLegacyMcpServers,
  STATE_VERSION,
} from "@/connectors/storage/repository";

const validConnector = {
  id: "acme",
  name: "Acme",
  description: "Docs",
  category: "Storage",
  serverUrl: "https://mcp.example.test/mcp",
  authentication: { type: "api_key", label: "API key", header: { name: "X-Key", scheme: "" } },
  addedAt: 5,
};

const validConnection = {
  id: "conn_1",
  connectorId: "acme",
  account: { id: "a", name: "Ada", email: "ada@example.test" },
  authentication: { type: "api_key", expiresAt: 10, scopes: ["read"] },
  status: "connected",
  connectedAt: 1,
  capabilities: [
    {
      name: "send",
      title: "Send",
      description: "Sends",
      permission: "execute",
      sensitive: false,
      inputSchema: { type: "object", description: "a", properties: {} },
    },
    { name: "bad name", permission: "read", inputSchema: { type: "object", properties: {} } },
  ],
};

describe("connector state migration", () => {
  it("accepts valid state and drops whatever does not validate", () => {
    const state = migrate({
      version: STATE_VERSION,
      connectors: [validConnector, { id: "BAD ID", name: "x", serverUrl: "u", authentication: { type: "none" } }, { ...validConnector, authentication: { type: "magic" } }],
      connections: [validConnection, { ...validConnection, id: "orphan", connectorId: "missing" }, { ...validConnection, id: "bad id!" }],
      permissions: { conn_1: { send: true, "bad key!": true, other: "yes" }, orphan: { send: true } },
      sessions: { "project-1": { disabledConnections: ["conn_1", "ghost"] }, "bad session!": { disabledConnections: [] } },
      audit: [
        { id: "e1", timestamp: 1, connectorId: "acme", connectionId: "conn_1", capability: "send", toolName: "acme_send", sessionId: "s", durationMs: 3, ok: true, approval: "approved", errorCode: "TIMEOUT" },
        { id: "e2", timestamp: "x" },
      ],
      migrated: ["plugins.v1.mcpServers", 3],
    });
    expect(state.connectors.map((record) => record.id)).toEqual(["acme"]);
    expect(state.connectors[0]?.authentication).toEqual({ type: "api_key", label: "API key", header: { name: "X-Key", scheme: "" } });
    expect(state.connections.map((connection) => connection.id)).toEqual(["conn_1"]);
    // A tampered record cannot loosen approval for a write capability.
    expect(state.connections[0]?.capabilities).toHaveLength(1);
    expect(state.connections[0]?.capabilities[0]?.sensitive).toBe(true);
    expect(state.permissions).toEqual({ conn_1: { send: true } });
    expect(state.sessions).toEqual({ "project-1": { disabledConnections: ["conn_1"] } });
    expect(state.audit).toHaveLength(1);
    expect(state.migrated).toEqual(["plugins.v1.mcpServers"]);
  });

  it("treats garbage and unknown versions as empty", () => {
    expect(migrate(null)).toEqual(emptyState());
    expect(migrate({ version: 99, connectors: [validConnector] })).toEqual(emptyState());
    expect(migrate({ version: STATE_VERSION })).toEqual(emptyState());
  });

  it("reads oauth and none authentication and defaults missing fields", () => {
    const state = migrate({
      version: STATE_VERSION,
      connectors: [
        { id: "o", name: "O", serverUrl: "https://o.test/mcp", authentication: { type: "oauth", scopes: ["a", 7], clientId: "cid" } },
        { id: "n", name: "N", serverUrl: "https://n.test/mcp", authentication: { type: "none" }, category: "" },
      ],
      connections: [{ ...validConnection, connectorId: "o", status: "weird", label: "Work" }],
    });
    expect(state.connectors[0]?.authentication).toEqual({ type: "oauth", client: "public", scopes: ["a"], clientId: "cid" });
    expect(state.connectors[1]?.category).toBe("Custom Integrations");
    expect(state.connections[0]?.status).toBe("error");
    expect(state.connections[0]?.label).toBe("Work");
  });

  it("caps the audit log", () => {
    const audit = Array.from({ length: MAX_AUDIT_EVENTS + 20 }, (_, index) => ({
      id: `e${String(index)}`, timestamp: 1, connectorId: "a", connectionId: "c", capability: "x", toolName: "t", sessionId: "s", durationMs: 1, ok: true, approval: "nonsense",
    }));
    const state = migrate({ version: STATE_VERSION, audit });
    expect(state.audit).toHaveLength(MAX_AUDIT_EVENTS);
    expect(state.audit[0]?.approval).toBe("not_required");
  });
});

describe("repositories", () => {
  it("memory repository round-trips copies", async () => {
    const repository = new MemoryConnectorRepository();
    expect(repository.volatile).toBe(true);
    const state = migrate({ version: STATE_VERSION, connectors: [validConnector] });
    await repository.save(state);
    state.connectors.length = 0;
    expect((await repository.load()).connectors).toHaveLength(1);
  });

  it("IndexedDB repository persists across instances", async () => {
    const first = new IndexedDbConnectorRepository(indexedDB);
    expect(first.volatile).toBe(false);
    expect(await first.load()).toEqual(emptyState());
    await first.save(migrate({ version: STATE_VERSION, connectors: [validConnector], connections: [validConnection] }));
    const second = new IndexedDbConnectorRepository(indexedDB);
    const loaded = await second.load();
    expect(loaded.connectors[0]?.name).toBe("Acme");
    expect(loaded.connections[0]?.account.name).toBe("Ada");
  });

  it("never stores anything secret-shaped", async () => {
    const repository = new IndexedDbConnectorRepository(indexedDB);
    await repository.save(migrate({ version: STATE_VERSION, connectors: [{ ...validConnector, secret: "sk-should-not-survive-1234" }], connections: [{ ...validConnection, accessToken: "tok-should-not-survive" }] }));
    const raw = JSON.stringify(await repository.load());
    expect(raw).not.toContain("should-not-survive");
  });
});

describe("legacy plugins import", () => {
  it("reads the old MCP endpoint list and ignores junk", () => {
    const storage = { getItem: () => JSON.stringify({ mcpServers: [{ name: "Docs", url: "https://docs.test/mcp" }, { name: 3, url: "x" }], promptSkills: [] }) };
    expect(readLegacyMcpServers(storage)).toEqual([{ name: "Docs", url: "https://docs.test/mcp" }]);
    expect(readLegacyMcpServers({ getItem: () => "not json" })).toEqual([]);
    expect(readLegacyMcpServers({ getItem: () => null })).toEqual([]);
    expect(readLegacyMcpServers({ getItem: () => JSON.stringify({}) })).toEqual([]);
    expect(readLegacyMcpServers(undefined)).toEqual([]);
  });
});
