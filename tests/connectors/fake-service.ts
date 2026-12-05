/**
 * An in-memory `ConnectorService` for the UI tests.
 *
 * It implements the contract (`src/connectors/core/service.ts`) without any network, vault or
 * storage: every method records its call (they are `vi.fn`s, so tests can assert arguments)
 * and updates the snapshot the way the real manager would, so a component sees the effect of
 * what it did. Tests steer the interesting cases through `script` (make `connect` fail, hold it
 * pending, …) and seed state through `set`.
 */

import { vi } from "vitest";

import { ConnectorError } from "../../src/connectors/core/errors";
import type {
  AddConnectorInput,
  CapabilityPermissions,
  ConnectCredentialInput,
  ConnectorService,
  ConnectorsSnapshot,
  ConnectorToolInfo,
  ConnectorView,
  PendingConnection,
  SkillInput,
  UpdateConnectorInput,
} from "../../src/connectors/core/service";
import type {
  ApprovalDecision,
  CapabilityDefinition,
  ConnectorConnection,
  ConnectorSkill,
} from "../../src/connectors/core/types";

export function capability(
  name: string,
  permission: CapabilityDefinition["permission"] = "read",
  extra: Partial<CapabilityDefinition> = {},
): CapabilityDefinition {
  return {
    name,
    title: name.replace(/_/g, " ").replace(/^./, (first) => first.toUpperCase()),
    description: `Does ${name}.`,
    permission,
    sensitive: false,
    inputSchema: { type: "object", properties: {} },
    ...extra,
  } as CapabilityDefinition;
}

export function connectorView(id: string, extra: Partial<ConnectorView> = {}): ConnectorView {
  return {
    id,
    name: id.replace(/^./, (first) => first.toUpperCase()),
    description: `The ${id} server.`,
    publisher: "You",
    category: "Custom Integrations",
    status: "available",
    authentication: { type: "none" },
    capabilities: [],
    protocol: "mcp",
    serverUrl: `https://${id}.example.com/mcp`,
    addedAt: 1_000,
    custom: true,
    ...extra,
  };
}

export function connection(id: string, connectorId: string, extra: Partial<ConnectorConnection> = {}): ConnectorConnection {
  return {
    id,
    connectorId,
    account: { id: `${id}-account`, name: "Ada Lovelace", email: "ada@example.com" },
    authentication: { type: "none" },
    status: "connected",
    connectedAt: 1_000,
    capabilities: [capability("search_files", "search"), capability("delete_file", "delete", { sensitive: true })],
    ...extra,
  };
}

export function emptySnapshot(): ConnectorsSnapshot {
  return {
    ready: true,
    connectors: [],
    connections: [],
    permissions: {},
    sessions: {},
    approvals: [],
    connectRequests: [],
    skills: [],
    disabledSkills: [],
    audit: [],
    busy: {},
    storageWarning: null,
  };
}

export interface FakeScript {
  /** What `connect` does: resolve with a pending connection, reject, or wait for the test. */
  connect: "resolve" | "reject" | "hold";
  connectError: ConnectorError;
  pending: (connectorId: string) => PendingConnection;
  testResult: "connected" | "error";
}

export type FakeConnectorService = ConnectorService & {
  snapshot: ConnectorsSnapshot;
  set: (patch: Partial<ConnectorsSnapshot>) => void;
  script: FakeScript;
  /** For `script.connect = "hold"`: settle the last connect call. */
  release: { resolve: (pending: PendingConnection) => void; reject: (error: unknown) => void } | null;
  tools: Record<string, ConnectorToolInfo>;
};

export function createFakeService(initial: Partial<ConnectorsSnapshot> = {}): FakeConnectorService {
  const listeners = new Set<() => void>();
  let counter = 0;

  const fake = {
    snapshot: { ...emptySnapshot(), ...initial },
    release: null,
    tools: {},
    script: {
      connect: "resolve",
      connectError: new ConnectorError("CONNECTION_FAILED", "The service could not be reached."),
      pending: (connectorId: string): PendingConnection => ({
        id: "pending-1",
        connectorId,
        account: { id: "acct", name: "Ada Lovelace", email: "ada@example.com" },
        authentication: { type: "none" },
        capabilities: [
          capability("search_files", "search"),
          capability("create_file", "create"),
          capability("delete_file", "delete", { sensitive: true }),
        ],
        rejected: [{ name: "weird_tool", reason: "Its input schema uses an unsupported keyword." }],
        defaults: { search_files: true, create_file: true, delete_file: false },
      }),
      testResult: "connected",
    },
  } as unknown as FakeConnectorService;

  const publish = () => {
    for (const listener of [...listeners]) listener();
  };
  fake.set = (patch) => {
    fake.snapshot = { ...fake.snapshot, ...patch };
    publish();
  };

  const service: ConnectorService = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => fake.snapshot,
    initialize: vi.fn(async () => {}),
    addConnector: vi.fn(async (input: AddConnectorInput) => {
      counter += 1;
      const view = connectorView(`added-${String(counter)}`, {
        name: input.name,
        serverUrl: input.serverUrl,
        description: input.description ?? "",
        category: input.category ?? "Custom Integrations",
        ...(input.website === undefined ? {} : { website: input.website }),
        authentication:
          input.auth.type === "api_key"
            ? { type: "api_key", label: "API key" }
            : input.auth.type === "oauth"
              ? { type: "oauth", client: "public" }
              : { type: "none" },
        addedAt: 10_000 + counter,
      });
      fake.set({ connectors: [...fake.snapshot.connectors, view] });
      return view;
    }),
    updateConnector: vi.fn(async (connectorId: string, patch: UpdateConnectorInput) => {
      const connectors = fake.snapshot.connectors.map((connector) =>
        connector.id === connectorId ? { ...connector, ...patch } : connector,
      );
      fake.set({ connectors });
      return connectors.find((connector) => connector.id === connectorId)!;
    }),
    deleteConnector: vi.fn(async (connectorId: string) => {
      fake.set({
        connectors: fake.snapshot.connectors.filter((connector) => connector.id !== connectorId),
        connections: fake.snapshot.connections.filter((item) => item.connectorId !== connectorId),
      });
    }),
    connect: vi.fn((connectorId: string, _credential: ConnectCredentialInput) => {
      if (fake.script.connect === "reject") return Promise.reject(fake.script.connectError);
      if (fake.script.connect === "hold") {
        return new Promise<PendingConnection>((resolve, reject) => {
          fake.release = { resolve, reject };
        });
      }
      return Promise.resolve(fake.script.pending(connectorId));
    }),
    confirmConnection: vi.fn(async (pendingId: string, enabled: CapabilityPermissions) => {
      const made = connection(`conn-from-${pendingId}`, fake.script.pending("x").connectorId);
      fake.set({
        connections: [...fake.snapshot.connections, made],
        permissions: { ...fake.snapshot.permissions, [made.id]: enabled },
      });
      return made;
    }),
    cancelPending: vi.fn(async () => {}),
    disconnect: vi.fn(async (connectionId: string) => {
      fake.set({ connections: fake.snapshot.connections.filter((item) => item.id !== connectionId) });
    }),
    testConnection: vi.fn(async (connectionId: string) => {
      const found = fake.snapshot.connections.find((item) => item.id === connectionId)!;
      return fake.script.testResult === "connected"
        ? { ...found, status: "connected" as const }
        : { ...found, status: "error" as const, lastError: "The service returned an error (HTTP 500)." };
    }),
    refreshCapabilities: vi.fn(async (connectionId: string) => {
      return fake.snapshot.connections.find((item) => item.id === connectionId)!;
    }),
    renameConnection: vi.fn(async (connectionId: string, label: string) => {
      fake.set({
        connections: fake.snapshot.connections.map((item) => (item.id === connectionId ? { ...item, label } : item)),
      });
    }),
    setCapabilityEnabled: vi.fn(async (connectionId: string, name: string, enabled: boolean) => {
      fake.set({
        permissions: {
          ...fake.snapshot.permissions,
          [connectionId]: { ...fake.snapshot.permissions[connectionId], [name]: enabled },
        },
      });
    }),
    setSessionConnectionEnabled: vi.fn(async (sessionId: string, connectionId: string, enabled: boolean) => {
      const current = fake.snapshot.sessions[sessionId]?.disabledConnections ?? [];
      const disabledConnections = enabled
        ? current.filter((id) => id !== connectionId)
        : [...current.filter((id) => id !== connectionId), connectionId];
      fake.set({ sessions: { ...fake.snapshot.sessions, [sessionId]: { disabledConnections } } });
    }),
    describeTool: vi.fn((toolName: string) => fake.tools[toolName] ?? null),
    // Skills -----------------------------------------------------------------------------------
    addSkill: vi.fn(async (input: SkillInput) => {
      const at = 1_000 + counter++;
      const skill: ConnectorSkill = {
        id: `skill-${String(counter)}`,
        name: input.name,
        description: input.description ?? "",
        instructions: input.instructions,
        enabled: input.enabled !== false,
        ...(input.connectorId === undefined ? {} : { connectorId: input.connectorId }),
        createdAt: at,
        updatedAt: at,
      };
      fake.set({ skills: [skill, ...fake.snapshot.skills] });
      return skill;
    }),
    updateSkill: vi.fn(async (skillId: string, patch: Partial<SkillInput>) => {
      const current = fake.snapshot.skills.find((skill) => skill.id === skillId);
      if (current === undefined) throw new ConnectorError("CAPABILITY_NOT_FOUND", "That skill no longer exists.");
      const next: ConnectorSkill = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
      fake.set({ skills: fake.snapshot.skills.map((skill) => (skill.id === skillId ? next : skill)) });
      return next;
    }),
    removeSkill: vi.fn(async (skillId: string) => {
      fake.set({ skills: fake.snapshot.skills.filter((skill) => skill.id !== skillId) });
    }),
    setSkillEnabled: vi.fn(async (skillId: string, enabled: boolean) => {
      fake.set({
        skills: fake.snapshot.skills.map((skill) => (skill.id === skillId ? { ...skill, enabled } : skill)),
      });
    }),

    resolveApproval: vi.fn((approvalId: string, _decision: ApprovalDecision) => {
      fake.set({ approvals: fake.snapshot.approvals.filter((item) => item.id !== approvalId) });
    }),
    dismissConnectRequest: vi.fn((requestId: string) => {
      fake.set({ connectRequests: fake.snapshot.connectRequests.filter((item) => item.id !== requestId) });
    }),
    clearAudit: vi.fn(async () => {
      fake.set({ audit: [] });
    }),
  };

  return Object.assign(fake, service);
}
