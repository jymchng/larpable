/**
 * The connector manager: the implementation of `ConnectorService` (PRD 05 §5, §6, §14, §17).
 *
 * It owns the state (connectors, connections, permissions, per-session selections, audit),
 * persists it through the repository, and composes the pieces that do the actual work:
 *
 * - the **registry** — the single source of truth for definitions;
 * - the **vault** — credentials, in memory only, in a worker; the manager can store an API key
 *   once and start OAuth, but it never reads a secret back;
 * - the **runtime** — the dispatcher every tool call goes through, and the agent's tool set;
 * - the **broker** — pending approvals and connect requests.
 *
 * The connection lifecycle follows §6.4/§14.2 literally: authenticate → identify → initialize
 * and discover (with schema validation) → show the tools and let the user choose → only then
 * register and persist. A failure at any step registers nothing and destroys the credential.
 *
 * Lazy by design (§20): `initialize()` reads storage and opens no connection. A client is
 * created the first time a tool runs, and reused after that.
 */

import { ConnectorError, normalizeError } from "./errors";
import { slugify } from "./naming";
import { defaultPermissions } from "./permissions";
import { createConnectorRegistry, MAX_CATEGORY_LENGTH, MAX_DESCRIPTION_LENGTH, MAX_NAME_LENGTH, type ConnectorRegistry } from "./registry";
import type {
  AddConnectorInput,
  BusyKind,
  CapabilityPermissions,
  ConnectCredentialInput,
  ConnectorService,
  ConnectorsSnapshot,
  ConnectorToolInfo,
  ConnectorView,
  PendingConnection,
  SessionSelection,
  UpdateConnectorInput,
} from "./service";
import type {
  AccountIdentity,
  AuditEvent,
  AuthenticationDefinition,
  CapabilityDefinition,
  ConnectorClient,
  ConnectorConnection,
  ConnectorContext,
  ConnectorDefinition,
  ConnectorSkill,
  ConnectorVault,
  SkillInput,
} from "./types";
import { buildSkillsSection, selectSkillsForPrompt, validateSkillInput, type SkillProblem } from "./skills";
import { createInteractionBroker, type InteractionBroker } from "../runtime/approvals";
import { createConnectorRuntime, type AgentToolSet, type ConnectorRuntime } from "../runtime/runtime";
import {
  createDefaultRepository,
  emptyState,
  LEGACY_MIGRATION_ID,
  MAX_AUDIT_EVENTS,
  readLegacyMcpServers,
  type ConnectorRecord,
  type ConnectorRepository,
  type ConnectorsState,
} from "../storage/repository";
import { createMcpClient, type McpClientOptions, type McpConnectorClient } from "../protocols/mcp/client";
import { createConnectorVault } from "../auth/vault-client";
import { authorizeInPopup } from "../auth/oauth-popup";
import { validateApiKeyInput } from "../auth/api-key";
import { defaultAllowLocalNetwork, validateServerUrl } from "../net/url-policy";

export interface ConnectorPlatformOptions {
  repository?: ConnectorRepository;
  vault?: ConnectorVault;
  createMcpClient?: (options: McpClientOptions) => ConnectorClient;
  authorize?: typeof authorizeInPopup;
  now?: () => number;
  randomId?: () => string;
  allowLocalNetwork?: boolean;
  /** Where the legacy Plugins MCP list lives. Default: `window.localStorage` when present. */
  legacyStorage?: Pick<Storage, "getItem">;
  operationTimeoutMs?: number;
}

/** The service plus what the agent integration needs. */
export interface ConnectorPlatform extends ConnectorService {
  readonly runtime: ConnectorRuntime;
  readonly registry: ConnectorRegistry;
  /** Connector tools and prompt section for one turn of one conversation. */
  agentTools(context: ConnectorContext & { reservedToolNames?: ReadonlySet<string> }): AgentToolSet;
  dispose(): Promise<void>;
}

interface PendingEntry {
  pending: PendingConnection;
  connectorId: string;
  label?: string;
  client: ConnectorClient;
}

const CREDENTIAL_NOT_KEPT =
  "Credentials are kept only in memory for this tab, so this connection must be reconnected after a reload.";

function defaultRandomId(): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function defaultLegacyStorage(): Pick<Storage, "getItem"> | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

function authFromInput(input: AddConnectorInput["auth"]): AuthenticationDefinition {
  if (input.type === "none") return { type: "none" };
  if (input.type === "api_key") {
    const headerName = input.headerName?.trim();
    if (headerName !== undefined && headerName !== "" && !/^[A-Za-z0-9-]{1,64}$/.test(headerName)) {
      throw new ConnectorError("INVALID_ARGUMENTS", "The header name may contain only letters, digits and dashes.");
    }
    if (headerName !== undefined && /^(cookie|host|content-length|transfer-encoding|connection)$/i.test(headerName)) {
      throw new ConnectorError("INVALID_ARGUMENTS", `${headerName} cannot carry an API key.`);
    }
    const scheme = input.scheme?.trim();
    return {
      type: "api_key",
      label: "API key",
      header: {
        name: headerName === undefined || headerName === "" ? "Authorization" : headerName,
        ...(scheme === undefined ? { scheme: headerName === undefined || headerName === "" || /^authorization$/i.test(headerName) ? "Bearer" : "" } : { scheme }),
      },
    };
  }
  const scopes = (input.scopes ?? []).map((scope) => scope.trim()).filter((scope) => /^[\x21\x23-\x5B\x5D-\x7E]{1,200}$/.test(scope));
  const clientId = input.clientId?.trim();
  return {
    type: "oauth",
    client: "public",
    ...(scopes.length > 0 ? { scopes } : {}),
    ...(clientId === undefined || clientId === "" ? {} : { clientId }),
  };
}

export function createConnectorService(options: ConnectorPlatformOptions = {}): ConnectorPlatform {
  const now = options.now ?? Date.now;
  const randomId = options.randomId ?? defaultRandomId;
  const repository = options.repository ?? createDefaultRepository();
  const vault = options.vault ?? createConnectorVault();
  const makeMcpClient = options.createMcpClient ?? createMcpClient;
  const authorize = options.authorize ?? authorizeInPopup;
  const allowLocalNetwork = options.allowLocalNetwork ?? defaultAllowLocalNetwork();
  const registry = createConnectorRegistry();
  const broker: InteractionBroker = createInteractionBroker({ now, id: () => `req_${randomId()}` });

  let state: ConnectorsState = emptyState();
  let ready = false;
  let storageWarning: string | null = repository.volatile ? "Connectors are not saved in this browser; they last only for this tab." : null;
  const busy = new Map<string, BusyKind>();
  const pending = new Map<string, PendingEntry>();
  const listeners = new Set<() => void>();
  let snapshot: ConnectorsSnapshot = buildSnapshot();
  let initializing: Promise<void> | null = null;
  let saveChain: Promise<void> = Promise.resolve();

  // -------------------------------------------------------------------------------------------
  // State plumbing
  // -------------------------------------------------------------------------------------------

  function view(definition: ConnectorDefinition): ConnectorView {
    const { createClient: _ignored, ...rest } = definition;
    void _ignored;
    return rest;
  }

  function buildSnapshot(): ConnectorsSnapshot {
    return {
      ready,
      connectors: registry.list().map(view),
      connections: state.connections,
      permissions: state.permissions,
      sessions: state.sessions,
      approvals: broker.pending(),
      connectRequests: broker.connectRequests(),
      skills: state.skills,
      disabledSkills: selectSkillsForPrompt(state.skills).heldBack,
      audit: state.audit,
      busy: Object.fromEntries(busy),
      storageWarning,
    };
  }

  function emit(): void {
    snapshot = buildSnapshot();
    for (const listener of [...listeners]) listener();
  }

  broker.subscribe(emit);

  function persist(): Promise<void> {
    const copy = state;
    saveChain = saveChain
      .then(async () => {
        await repository.save(copy);
      })
      .catch((error: unknown) => {
        storageWarning = `Connector settings could not be saved: ${normalizeError(error).message}`;
        emit();
      });
    return saveChain;
  }

  function update(mutator: (draft: ConnectorsState) => ConnectorsState): void {
    state = mutator(state);
    emit();
    void persist();
  }

  function setBusy(key: string, kind: BusyKind | null): void {
    if (kind === null) busy.delete(key);
    else busy.set(key, kind);
    emit();
  }

  function definitionFromRecord(record: ConnectorRecord): ConnectorDefinition {
    return {
      id: record.id,
      name: record.name,
      description: record.description,
      publisher: "Added by you",
      category: record.category,
      status: "available",
      authentication: record.authentication,
      capabilities: [],
      keywords: record.name.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1),
      protocol: "mcp",
      serverUrl: record.serverUrl,
      addedAt: record.addedAt,
      custom: true,
      ...(record.website === undefined ? {} : { website: record.website }),
      ...(record.disabled === true ? { disabled: true } : {}),
      createClient: async (_connection, deps) => makeMcpClient({ serverUrl: record.serverUrl, fetch: deps.fetch, now: deps.now }),
    };
  }

  function connectionById(id: string): ConnectorConnection | undefined {
    return state.connections.find((connection) => connection.id === id);
  }

  function requireConnection(id: string): ConnectorConnection {
    const connection = connectionById(id);
    if (connection === undefined) throw new ConnectorError("AUTH_REQUIRED", "That connection no longer exists.");
    return connection;
  }

  function requireConnector(id: string): ConnectorDefinition {
    const connector = registry.get(id);
    if (connector === undefined) throw new ConnectorError("CAPABILITY_NOT_FOUND", "That connector no longer exists.");
    return connector;
  }

  function patchConnection(id: string, patch: Partial<ConnectorConnection>): void {
    update((draft) => ({
      ...draft,
      connections: draft.connections.map((connection) => (connection.id === id ? stripUndefined({ ...connection, ...patch }) : connection)),
    }));
  }

  // -------------------------------------------------------------------------------------------
  // Skills
  // -------------------------------------------------------------------------------------------
  //
  // Validation lives in `./skills.ts` (bounds, normalization, and the prompt section). Here we
  // only persist what it approved. Note what is deliberately *absent*: no skill is ever turned
  // into a tool, and no skill text touches the registry — a skill is prompt text, nothing else.

  function requireSkill(id: string): ConnectorSkill {
    const skill = state.skills.find((candidate) => candidate.id === id);
    if (skill === undefined) throw new ConnectorError("CAPABILITY_NOT_FOUND", "That skill no longer exists.");
    return skill;
  }

  /** Turn validation problems into one error the UI can show as-is. */
  function refuse(problems: readonly SkillProblem[]): never {
    throw new ConnectorError("INVALID_ARGUMENTS", problems.map((problem) => problem.message).join(" "), {
      recovery: { kind: "fix-arguments" },
    });
  }

  async function addSkill(input: SkillInput): Promise<ConnectorSkill> {
    const checked = validateSkillInput(input, state.skills);
    if (!checked.ok) refuse(checked.problems);
    const at = now();
    const skill: ConnectorSkill = { id: `skill_${randomId()}`, ...checked.value, createdAt: at, updatedAt: at };
    update((draft) => ({ ...draft, skills: [skill, ...draft.skills] }));
    return skill;
  }

  async function updateSkill(skillId: string, patch: Partial<SkillInput>): Promise<ConnectorSkill> {
    const current = requireSkill(skillId);
    // A patch is merged onto the saved skill, then re-validated in full: changing one field can
    // put the whole thing over a budget, and the check must see the merged result.
    const merged: SkillInput = {
      name: patch.name ?? current.name,
      description: patch.description ?? current.description,
      instructions: patch.instructions ?? current.instructions,
      enabled: patch.enabled ?? current.enabled,
      ...(patch.connectorId ?? current.connectorId) === undefined
        ? {}
        : { connectorId: patch.connectorId ?? current.connectorId },
    };
    const checked = validateSkillInput(merged, state.skills, skillId);
    if (!checked.ok) refuse(checked.problems);
    const next: ConnectorSkill = { ...current, ...checked.value, updatedAt: now() };
    update((draft) => ({ ...draft, skills: draft.skills.map((skill) => (skill.id === skillId ? next : skill)) }));
    return next;
  }

  async function removeSkill(skillId: string): Promise<void> {
    requireSkill(skillId);
    update((draft) => ({ ...draft, skills: draft.skills.filter((skill) => skill.id !== skillId) }));
  }

  async function setSkillEnabled(skillId: string, enabled: boolean): Promise<void> {
    const current = requireSkill(skillId);
    if (current.enabled === enabled) return;
    // Enabling is the same budget check as saving: an enable must not be able to push the prompt
    // past its limit, and a refusal has to say so instead of quietly re-disabling.
    if (enabled) {
      const checked = validateSkillInput({ ...current, enabled: true }, state.skills, skillId);
      if (!checked.ok) refuse(checked.problems);
    }
    update((draft) => ({
      ...draft,
      skills: draft.skills.map((skill) =>
        skill.id === skillId ? { ...skill, enabled, updatedAt: now() } : skill,
      ),
    }));
  }

  // -------------------------------------------------------------------------------------------
  // Runtime
  // -------------------------------------------------------------------------------------------

  const runtime = createConnectorRuntime({
    registry,
    vault,
    broker,
    connections: () => state.connections,
    permissions: (connectionId) => state.permissions[connectionId],
    session: (sessionId) => state.sessions[sessionId],
    createClient: (connector, connection) => connector.createClient(connection, { fetch: vault.fetchFor(connection.id), now }),
    now,
    ...(options.operationTimeoutMs === undefined ? {} : { timeoutMs: options.operationTimeoutMs }),
    onOutcome: (connectionId, outcome) => {
      const connection = connectionById(connectionId);
      if (connection === undefined) return;
      if (outcome.ok) {
        const { lastError: _e, lastErrorCode: _c, ...rest } = connection;
        void _e;
        void _c;
        update((draft) => ({
          ...draft,
          connections: draft.connections.map((candidate) =>
            candidate.id === connectionId ? { ...rest, status: "connected", lastUsedAt: outcome.at, lastCheckedAt: outcome.at } : candidate,
          ),
        }));
        return;
      }
      const error = outcome.error;
      if (error === undefined) return;
      const authProblem = error.code === "AUTH_EXPIRED" || error.code === "AUTH_REVOKED" || error.code === "AUTH_REQUIRED";
      patchConnection(connectionId, {
        lastError: error.message,
        lastErrorCode: error.code,
        lastUsedAt: outcome.at,
        ...(authProblem ? { status: "expired" as const } : {}),
      });
    },
    recordAudit: (event: AuditEvent) => {
      update((draft) => ({ ...draft, audit: [event, ...draft.audit].slice(0, MAX_AUDIT_EVENTS) }));
    },
  });

  // -------------------------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------------------------

  async function load(): Promise<void> {
    let loaded: ConnectorsState;
    try {
      loaded = await repository.load();
    } catch (error) {
      loaded = emptyState();
      storageWarning = `Saved connectors could not be loaded: ${normalizeError(error).message}`;
    }

    // One-time import of the old Plugins screen's MCP endpoints (no credentials were ever stored).
    if (!loaded.migrated.includes(LEGACY_MIGRATION_ID)) {
      const legacy = readLegacyMcpServers(options.legacyStorage ?? defaultLegacyStorage());
      for (const entry of legacy) {
        const checked = validateServerUrl(entry.url, { allowLocalNetwork });
        if (!checked.ok) continue;
        if (loaded.connectors.some((record) => record.serverUrl === checked.url.toString())) continue;
        loaded.connectors.push({
          id: uniqueId(entry.name, loaded.connectors),
          name: entry.name.trim().slice(0, MAX_NAME_LENGTH) || "MCP server",
          description: "Imported from Plugins.",
          category: "Custom Integrations",
          serverUrl: checked.url.toString(),
          authentication: { type: "none" },
          addedAt: now(),
        });
      }
      loaded.migrated.push(LEGACY_MIGRATION_ID);
    }

    for (const record of loaded.connectors) {
      try {
        registry.register(definitionFromRecord(record));
      } catch {
        // An invalid stored record is dropped (storage is untrusted, see repository.ts).
      }
    }
    const registered = new Set(registry.list().map((definition) => definition.id));
    loaded.connectors = loaded.connectors.filter((record) => registered.has(record.id));

    // Credentials do not survive a reload: say so instead of pretending to be connected.
    const connections: ConnectorConnection[] = [];
    for (const connection of loaded.connections) {
      if (!registered.has(connection.connectorId)) continue;
      if (connection.authentication.type === "none") {
        connections.push(connection.status === "connecting" ? { ...connection, status: "connected" } : connection);
        continue;
      }
      const status = await vault.status(connection.id).catch(() => ({ present: false, refreshable: false }));
      connections.push(
        status.present
          ? connection
          : { ...connection, status: "expired", lastError: CREDENTIAL_NOT_KEPT, lastErrorCode: "AUTH_EXPIRED" },
      );
    }
    loaded.connections = connections;
    state = loaded;
    ready = true;
    emit();
    await persist();
  }

  function uniqueId(name: string, existing: readonly { id: string }[]): string {
    const base = slugify(name, "connector").replace(/_/g, "-").slice(0, 48);
    const taken = new Set([...existing.map((record) => record.id), ...registry.list().map((definition) => definition.id)]);
    if (!taken.has(base)) return base;
    for (let index = 2; ; index += 1) {
      const candidate = `${base}-${String(index)}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  function validateMetadata(name: string, description: string, category: string, website?: string): void {
    if (name.trim() === "") throw new ConnectorError("INVALID_ARGUMENTS", "Enter a name for the connector.");
    if (name.length > MAX_NAME_LENGTH) throw new ConnectorError("INVALID_ARGUMENTS", `The name must be at most ${String(MAX_NAME_LENGTH)} characters.`);
    if (description.length > MAX_DESCRIPTION_LENGTH) {
      throw new ConnectorError("INVALID_ARGUMENTS", `The description must be at most ${String(MAX_DESCRIPTION_LENGTH)} characters.`);
    }
    if (category.trim() === "" || category.length > MAX_CATEGORY_LENGTH) throw new ConnectorError("INVALID_ARGUMENTS", "Choose a category.");
    if (website !== undefined && website.trim() !== "") {
      let parsed: URL;
      try {
        parsed = new URL(website);
      } catch {
        throw new ConnectorError("INVALID_ARGUMENTS", "The website must be a full https:// URL.");
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new ConnectorError("INVALID_ARGUMENTS", "The website must be an http(s) URL.");
      }
    }
  }

  function recordOf(definition: ConnectorDefinition): ConnectorRecord {
    return {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      category: definition.category,
      ...(definition.website === undefined ? {} : { website: definition.website }),
      serverUrl: definition.serverUrl ?? "",
      authentication: definition.authentication,
      addedAt: definition.addedAt,
      ...(definition.disabled === true ? { disabled: true } : {}),
    };
  }

  async function discoverWith(client: ConnectorClient, signal?: AbortSignal): Promise<{ capabilities: CapabilityDefinition[]; rejected: { name: string; reason: string }[] }> {
    const detailed = (client as Partial<McpConnectorClient>).discoverDetailed;
    if (typeof detailed === "function") return await detailed.call(client, signal);
    return { capabilities: await client.discover(signal), rejected: [] };
  }

  async function disconnectInternal(connectionId: string): Promise<void> {
    broker.cancelWhere((request) => request.connectionId === connectionId);
    await runtime.dropClient(connectionId);
    await vault.revoke(connectionId).catch(() => undefined);
    await vault.delete(connectionId).catch(() => undefined);
    update((draft) => {
      const { [connectionId]: _removed, ...permissions } = draft.permissions;
      void _removed;
      const sessions: Record<string, SessionSelection> = {};
      for (const [sessionId, selection] of Object.entries(draft.sessions)) {
        sessions[sessionId] = { disabledConnections: selection.disabledConnections.filter((id) => id !== connectionId) };
      }
      return { ...draft, connections: draft.connections.filter((connection) => connection.id !== connectionId), permissions, sessions };
    });
  }

  // -------------------------------------------------------------------------------------------
  // The service
  // -------------------------------------------------------------------------------------------

  const service: ConnectorPlatform = {
    runtime,
    registry,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getSnapshot() {
      return snapshot;
    },

    initialize() {
      initializing ??= load();
      return initializing;
    },

    async addConnector(input) {
      const name = input.name.trim();
      const description = (input.description ?? "").trim();
      const category = (input.category ?? "Custom Integrations").trim();
      const website = input.website?.trim();
      validateMetadata(name, description, category, website);
      const checked = validateServerUrl(input.serverUrl.trim(), { allowLocalNetwork });
      if (!checked.ok) throw new ConnectorError("INVALID_ARGUMENTS", checked.reason);
      const record: ConnectorRecord = {
        id: uniqueId(name, state.connectors),
        name,
        description,
        category,
        ...(website === undefined || website === "" ? {} : { website }),
        serverUrl: checked.url.toString(),
        authentication: authFromInput(input.auth),
        addedAt: now(),
      };
      const definition = definitionFromRecord(record);
      registry.register(definition);
      update((draft) => ({ ...draft, connectors: [...draft.connectors, record] }));
      return view(definition);
    },

    async updateConnector(connectorId, patch: UpdateConnectorInput) {
      const current = requireConnector(connectorId);
      const name = patch.name?.trim() ?? current.name;
      const description = patch.description?.trim() ?? current.description;
      const category = patch.category?.trim() ?? current.category;
      const website = patch.website === undefined ? current.website : patch.website.trim();
      validateMetadata(name, description, category, website);
      const record: ConnectorRecord = {
        ...recordOf(current),
        name,
        description,
        category,
        ...(website === undefined || website === "" ? {} : { website }),
        ...(patch.disabled === undefined ? {} : { disabled: patch.disabled }),
      };
      if (website === undefined || website === "") delete record.website;
      if (record.disabled !== true) delete record.disabled;
      const definition = definitionFromRecord(record);
      registry.replace(definition);
      if (record.disabled === true) {
        for (const connection of state.connections.filter((candidate) => candidate.connectorId === connectorId)) {
          broker.cancelWhere((request) => request.connectionId === connection.id);
          await runtime.dropClient(connection.id);
        }
      }
      update((draft) => ({ ...draft, connectors: draft.connectors.map((candidate) => (candidate.id === connectorId ? record : candidate)) }));
      return view(definition);
    },

    async deleteConnector(connectorId) {
      requireConnector(connectorId);
      for (const connection of state.connections.filter((candidate) => candidate.connectorId === connectorId)) {
        await disconnectInternal(connection.id);
      }
      for (const entry of [...pending.values()].filter((candidate) => candidate.connectorId === connectorId)) {
        await service.cancelPending(entry.pending.id);
      }
      registry.unregister(connectorId);
      broker.cancelWhere((request) => request.connectorId === connectorId);
      for (const request of broker.connectRequests().filter((candidate) => candidate.connectorId === connectorId)) {
        broker.dismissConnection(request.id);
      }
      update((draft) => ({ ...draft, connectors: draft.connectors.filter((record) => record.id !== connectorId) }));
    },

    connect(connectorId, credential: ConnectCredentialInput, connectOptions = {}) {
      // No `await` may come before `authorize(...)`: the OAuth popup must open inside the
      // user's click, or the browser blocks it.
      let connector: ConnectorDefinition;
      try {
        connector = requireConnector(connectorId);
        if (connector.disabled === true) throw new ConnectorError("PERMISSION_DENIED", `${connector.name} is disabled. Enable it first.`);
        if (connector.authentication.type !== credential.type) {
          throw new ConnectorError("INVALID_ARGUMENTS", `${connector.name} is set up for ${connector.authentication.type.replace("_", " ")} authentication.`);
        }
      } catch (error) {
        return Promise.reject(normalizeError(error));
      }
      const pendingId = `conn_${randomId()}`;
      const serverUrl = connector.serverUrl ?? "";
      const auth = connector.authentication;
      const authorization =
        credential.type === "oauth" && auth.type === "oauth"
          ? authorize({
              vault,
              connectionId: pendingId,
              serverUrl,
              ...(auth.scopes === undefined ? {} : { scopes: auth.scopes }),
              ...(auth.clientId === undefined ? {} : { clientId: auth.clientId }),
              ...(connectOptions.signal === undefined ? {} : { signal: connectOptions.signal }),
            })
          : null;

      const run = async (): Promise<PendingConnection> => {
        setBusy(connectorId, "connecting");
        let client: ConnectorClient | null = null;
        try {
          let expiresAt: number | undefined;
          let scopes: readonly string[] | undefined;
          if (credential.type === "api_key" && auth.type === "api_key") {
            const checked = validateApiKeyInput(credential.secret);
            if (!checked.ok) throw new ConnectorError("INVALID_ARGUMENTS", checked.reason);
            await vault.store(pendingId, {
              kind: "api_key",
              secret: checked.secret,
              header: auth.header ?? { name: "Authorization", scheme: "Bearer" },
              allowedOrigins: [new URL(serverUrl).origin],
            });
          } else if (authorization !== null) {
            const granted = await authorization;
            expiresAt = granted.expiresAt;
            scopes = granted.scopes;
          }

          const probe: ConnectorConnection = {
            id: pendingId,
            connectorId,
            account: { id: "pending", name: connector.name },
            authentication: { type: credential.type },
            status: "connecting",
            connectedAt: now(),
            capabilities: [],
          };
          client = await connector.createClient(probe, { fetch: vault.fetchFor(pendingId), now });
          const account: AccountIdentity = await client.identify(connectOptions.signal);
          const discovered = await discoverWith(client, connectOptions.signal);
          if (connectOptions.signal?.aborted === true) throw new ConnectorError("CANCELLED");

          const replaced = connectOptions.replaces === undefined ? undefined : connectionById(connectOptions.replaces);
          const defaults: Record<string, boolean> = defaultPermissions(discovered.capabilities);
          if (replaced !== undefined) {
            // Reconnecting keeps the user's choices for tools that still exist.
            const previous = state.permissions[replaced.id] ?? {};
            for (const capability of discovered.capabilities) {
              if (previous[capability.name] !== undefined) defaults[capability.name] = previous[capability.name] as boolean;
            }
          }
          const result: PendingConnection = {
            id: pendingId,
            connectorId,
            account,
            authentication: {
              type: credential.type,
              ...(expiresAt === undefined ? {} : { expiresAt }),
              ...(scopes === undefined ? {} : { scopes }),
            },
            capabilities: discovered.capabilities,
            rejected: discovered.rejected,
            defaults,
            ...(replaced === undefined ? {} : { replaces: replaced.id }),
          };
          pending.set(pendingId, {
            pending: result,
            connectorId,
            client,
            ...(connectOptions.label === undefined ? {} : { label: connectOptions.label }),
          });
          return result;
        } catch (error) {
          await client?.close().catch(() => undefined);
          await vault.delete(pendingId).catch(() => undefined);
          throw normalizeError(error, "CONNECTION_FAILED");
        } finally {
          setBusy(connectorId, null);
        }
      };
      return run();
    },

    async confirmConnection(pendingId, enabled: CapabilityPermissions) {
      const entry = pending.get(pendingId);
      if (entry === undefined) throw new ConnectorError("AUTH_REQUIRED", "That connection attempt has expired. Connect again.");
      pending.delete(pendingId);
      // The probe client is closed; the runtime creates its own lazily on first use.
      await entry.client.close().catch(() => undefined);
      const permissions: Record<string, boolean> = { ...entry.pending.defaults };
      for (const capability of entry.pending.capabilities) {
        const choice = enabled[capability.name];
        if (typeof choice === "boolean") permissions[capability.name] = choice;
      }
      const at = now();
      const label = entry.label?.trim();
      const connection: ConnectorConnection = {
        id: pendingId,
        connectorId: entry.connectorId,
        ...(label === undefined || label === "" ? {} : { label: label.slice(0, 80) }),
        account: entry.pending.account,
        authentication: entry.pending.authentication,
        status: "connected",
        connectedAt: at,
        lastCheckedAt: at,
        capabilities: entry.pending.capabilities,
        capabilitiesRefreshedAt: at,
      };
      const replaces = entry.pending.replaces;
      if (replaces !== undefined && connectionById(replaces) !== undefined) {
        // Keep per-session switches pointing at the replacement, then drop the old connection.
        const sessions: Record<string, SessionSelection> = {};
        for (const [sessionId, selection] of Object.entries(state.sessions)) {
          sessions[sessionId] = {
            disabledConnections: selection.disabledConnections.map((id) => (id === replaces ? pendingId : id)),
          };
        }
        update((draft) => ({ ...draft, sessions }));
        await disconnectInternal(replaces);
      }
      update((draft) => ({
        ...draft,
        connections: [...draft.connections, connection],
        permissions: { ...draft.permissions, [pendingId]: permissions },
      }));
      for (const request of broker.connectRequests().filter((candidate) => candidate.connectorId === entry.connectorId)) {
        broker.dismissConnection(request.id);
      }
      return connection;
    },

    async cancelPending(pendingId) {
      const entry = pending.get(pendingId);
      pending.delete(pendingId);
      await entry?.client.close().catch(() => undefined);
      await vault.delete(pendingId).catch(() => undefined);
    },

    async disconnect(connectionId) {
      requireConnection(connectionId);
      setBusy(connectionId, "disconnecting");
      try {
        await disconnectInternal(connectionId);
      } finally {
        setBusy(connectionId, null);
      }
    },

    async testConnection(connectionId) {
      const connection = requireConnection(connectionId);
      const connector = requireConnector(connection.connectorId);
      setBusy(connectionId, "testing");
      let client: ConnectorClient | null = null;
      try {
        if (connection.authentication.type !== "none") {
          const status = await vault.status(connectionId);
          if (!status.present) throw new ConnectorError("AUTH_EXPIRED", CREDENTIAL_NOT_KEPT, { recovery: { kind: "reauthenticate", connectionId } });
        }
        client = await connector.createClient(connection, { fetch: vault.fetchFor(connectionId), now });
        const account = await client.identify();
        const at = now();
        const { lastError: _e, lastErrorCode: _c, ...rest } = connection;
        void _e;
        void _c;
        const next: ConnectorConnection = { ...rest, account, status: "connected", lastCheckedAt: at };
        update((draft) => ({ ...draft, connections: draft.connections.map((candidate) => (candidate.id === connectionId ? next : candidate)) }));
        return next;
      } catch (thrown) {
        const error = normalizeError(thrown, "CONNECTION_FAILED");
        const auth = error.code.startsWith("AUTH_");
        patchConnection(connectionId, { lastError: error.message, lastErrorCode: error.code, lastCheckedAt: now(), ...(auth ? { status: "expired" as const } : { status: "error" as const }) });
        throw error;
      } finally {
        await client?.close().catch(() => undefined);
        setBusy(connectionId, null);
      }
    },

    async refreshCapabilities(connectionId) {
      const connection = requireConnection(connectionId);
      const connector = requireConnector(connection.connectorId);
      setBusy(connectionId, "refreshing");
      let client: ConnectorClient | null = null;
      try {
        client = await connector.createClient(connection, { fetch: vault.fetchFor(connectionId), now });
        const discovered = await discoverWith(client);
        const at = now();
        const next: ConnectorConnection = { ...connection, capabilities: discovered.capabilities, capabilitiesRefreshedAt: at, lastCheckedAt: at };
        // Incremental: existing switches stay; new tools get their defaults; removed tools vanish.
        const previous = state.permissions[connectionId] ?? {};
        const permissions: Record<string, boolean> = defaultPermissions(discovered.capabilities);
        for (const capability of discovered.capabilities) {
          if (previous[capability.name] !== undefined) permissions[capability.name] = previous[capability.name] as boolean;
        }
        await runtime.dropClient(connectionId);
        update((draft) => ({
          ...draft,
          connections: draft.connections.map((candidate) => (candidate.id === connectionId ? next : candidate)),
          permissions: { ...draft.permissions, [connectionId]: permissions },
        }));
        return next;
      } catch (thrown) {
        const error = normalizeError(thrown, "CONNECTION_FAILED");
        patchConnection(connectionId, { lastError: error.message, lastErrorCode: error.code, ...(error.code.startsWith("AUTH_") ? { status: "expired" as const } : {}) });
        throw error;
      } finally {
        await client?.close().catch(() => undefined);
        setBusy(connectionId, null);
      }
    },

    async renameConnection(connectionId, label) {
      requireConnection(connectionId);
      const trimmed = label.trim().slice(0, 80);
      update((draft) => ({
        ...draft,
        connections: draft.connections.map((connection) => {
          if (connection.id !== connectionId) return connection;
          if (trimmed === "") {
            const { label: _l, ...rest } = connection;
            void _l;
            return rest;
          }
          return { ...connection, label: trimmed };
        }),
      }));
    },

    async setCapabilityEnabled(connectionId, capability, enabled) {
      const connection = requireConnection(connectionId);
      if (!connection.capabilities.some((candidate) => candidate.name === capability)) {
        throw new ConnectorError("CAPABILITY_NOT_FOUND", "That tool is not offered by this connection.");
      }
      if (!enabled) broker.cancelWhere((request) => request.connectionId === connectionId && request.capability === capability);
      update((draft) => ({
        ...draft,
        permissions: { ...draft.permissions, [connectionId]: { ...(draft.permissions[connectionId] ?? {}), [capability]: enabled } },
      }));
    },

    async setSessionConnectionEnabled(sessionId, connectionId, enabled) {
      if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(sessionId)) throw new ConnectorError("INVALID_ARGUMENTS", "Invalid session id.");
      requireConnection(connectionId);
      if (!enabled) broker.cancelWhere((request) => request.sessionId === sessionId && request.connectionId === connectionId);
      update((draft) => {
        const current = draft.sessions[sessionId]?.disabledConnections ?? [];
        const disabledConnections = enabled ? current.filter((id) => id !== connectionId) : [...new Set([...current, connectionId])];
        return { ...draft, sessions: { ...draft.sessions, [sessionId]: { disabledConnections } } };
      });
    },

    describeTool(toolName): ConnectorToolInfo | null {
      return runtime.describeTool(toolName);
    },

    // Skills -----------------------------------------------------------------------------------
    addSkill,
    updateSkill,
    removeSkill,
    setSkillEnabled,

    resolveApproval(approvalId, decision) {
      broker.resolve(approvalId, decision);
    },    dismissConnectRequest(requestId) {
      broker.dismissConnection(requestId);
    },

    async clearAudit() {
      update((draft) => ({ ...draft, audit: [] }));
    },

    agentTools(context) {
      const set = runtime.getAgentTools(context);
      // Skills ride in the same system-prompt slot as the connector section: the session has one
      // `connectors` field, and both are per-turn model-facing context. Appending here (rather
      // than inside the runtime) keeps the runtime ignorant of skills — and means skills reach
      // the model even when the user has no connectors at all, which is the common case.
      const skills = buildSkillsSection(state.skills);
      if (skills === "") return set;
      const instructions = set.instructions.trim() === "" ? skills : `${set.instructions.trim()}\n\n${skills}`;
      return { ...set, instructions };
    },

    async dispose() {
      for (const id of [...pending.keys()]) await service.cancelPending(id);
      await runtime.dispose();
      await saveChain;
    },
  };

  return service;
}

function stripUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}
