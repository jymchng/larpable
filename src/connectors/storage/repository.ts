/**
 * Where connector *metadata* survives a reload (PRD 05 §17).
 *
 * What is persisted: user-added connector definitions (as plain records), connection metadata
 * and account identity, permission switches, per-session selections, health and last-used
 * times, and the audit log. What is never persisted: any credential. The vault keeps those in
 * memory only (see `src/connectors/auth/vault-core.ts` for why), so after a reload a connection
 * that needs a credential comes back as `expired` and asks to be reconnected.
 *
 * The state is versioned and every load goes through {@link migrate}, which also *validates*:
 * this app's origin storage is readable and writable by a previewed page (docs/security.md),
 * so a stored record is untrusted input, not our own past output. A record that does not
 * validate is dropped rather than trusted.
 *
 * One DB, separate from the projects DB, because connector state is per browser, not per
 * project: "connect once, use everywhere".
 */

import type {
  AuditEvent,
  CapabilityDefinition,
  ConnectorConnection,
  AuthenticationDefinition,
  ConnectorSkill,
} from "../core/types";
import type { CapabilityPermissions, SessionSelection } from "../core/service";
import { PERMISSION_CATEGORIES, SKILL_LIMITS } from "../core/types";

/**
 * Deliberately still 1 although `skills` was added after 1 shipped.
 *
 * `migrate` *validates* rather than upgrades: adding a field that a v1 state simply lacks is
 * backward compatible, so bumping the version would do nothing except discard every existing
 * connector and connection on the next load (migrate treats an unknown version as empty). Bump it
 * only for a change that cannot be read as "the old state, missing a field".
 */
export const STATE_VERSION = 1;
/** Bounded so a busy agent cannot grow storage without limit. */
export const MAX_AUDIT_EVENTS = 500;

/** A user-added connector, as stored (no functions, no secrets). */
export interface ConnectorRecord {
  id: string;
  name: string;
  description: string;
  category: string;
  website?: string;
  serverUrl: string;
  authentication: AuthenticationDefinition;
  addedAt: number;
  disabled?: boolean;
}

export interface ConnectorsState {
  version: typeof STATE_VERSION;
  connectors: ConnectorRecord[];
  connections: ConnectorConnection[];
  permissions: Record<string, CapabilityPermissions>;
  sessions: Record<string, SessionSelection>;
  audit: AuditEvent[];
  /** Legacy imports already done, so a deleted import is not re-imported. */
  migrated: string[];
  /**
   * The user's skills. Added after version 1 shipped, so `migrate` fills it with `[]` for a state
   * saved before it existed — see the note on `STATE_VERSION`.
   */
  skills: ConnectorSkill[];
}

export function emptyState(): ConnectorsState {
  return { version: STATE_VERSION, connectors: [], connections: [], permissions: {}, sessions: {}, audit: [], migrated: [], skills: [] };
}

export interface ConnectorRepository {
  load(): Promise<ConnectorsState>;
  save(state: ConnectorsState): Promise<void>;
  /** True when state will not survive a reload. */
  readonly volatile: boolean;
}

// ---------------------------------------------------------------------------------------------
// Validation / migration
// ---------------------------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown, max = 2048): value is string => typeof value === "string" && value.length <= max;
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const SAFE_KEY = /^[A-Za-z0-9_.:-]{1,128}$/;

function readAuthentication(value: unknown): AuthenticationDefinition | null {
  if (!isRecord(value)) return null;
  if (value.type === "none") return { type: "none" };
  if (value.type === "api_key") {
    const header = isRecord(value.header) && isString(value.header.name, 64)
      ? { name: value.header.name, ...(isString(value.header.scheme, 32) ? { scheme: value.header.scheme } : {}) }
      : undefined;
    return { type: "api_key", label: isString(value.label, 60) ? value.label : "API key", ...(header ? { header } : {}) };
  }
  if (value.type === "oauth") {
    const scopes = Array.isArray(value.scopes) ? value.scopes.filter((scope): scope is string => isString(scope, 200)).slice(0, 50) : undefined;
    return {
      type: "oauth",
      client: "public",
      ...(scopes && scopes.length > 0 ? { scopes } : {}),
      ...(isString(value.clientId, 200) ? { clientId: value.clientId } : {}),
    };
  }
  return null;
}

function readConnector(value: unknown): ConnectorRecord | null {
  if (!isRecord(value)) return null;
  if (!isString(value.id, 64) || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value.id)) return null;
  if (!isString(value.name, 80) || value.name.trim() === "") return null;
  if (!isString(value.serverUrl, 2048)) return null;
  const authentication = readAuthentication(value.authentication);
  if (authentication === null) return null;
  return {
    id: value.id,
    name: value.name,
    description: isString(value.description, 500) ? value.description : "",
    category: isString(value.category, 40) && value.category.trim() !== "" ? value.category : "Custom Integrations",
    ...(isString(value.website, 2048) ? { website: value.website } : {}),
    serverUrl: value.serverUrl,
    authentication,
    addedAt: isTime(value.addedAt) ? value.addedAt : 0,
    ...(value.disabled === true ? { disabled: true } : {}),
  };
}

function readCapability(value: unknown): CapabilityDefinition | null {
  if (!isRecord(value)) return null;
  if (!isString(value.name, 128) || !/^[A-Za-z0-9_.-]{1,128}$/.test(value.name)) return null;
  if (!PERMISSION_CATEGORIES.includes(value.permission as CapabilityDefinition["permission"])) return null;
  if (!isRecord(value.inputSchema) || value.inputSchema.type !== "object" || !isRecord(value.inputSchema.properties)) return null;
  return {
    name: value.name,
    title: isString(value.title, 200) ? value.title : value.name,
    description: isString(value.description, 2000) ? value.description : "",
    permission: value.permission as CapabilityDefinition["permission"],
    // A tampered record must not be able to *loosen* approval: writes stay sensitive.
    sensitive: value.sensitive === true || !["read", "search"].includes(value.permission as string),
    inputSchema: value.inputSchema as unknown as CapabilityDefinition["inputSchema"],
    ...(value.outputSchema === undefined ? {} : { outputSchema: value.outputSchema }),
    ...(isRecord(value.annotations) ? { annotations: value.annotations } : {}),
    ...(typeof value.defaultEnabled === "boolean" ? { defaultEnabled: value.defaultEnabled } : {}),
  };
}

const STATUSES = new Set(["connecting", "connected", "expired", "error", "disconnected"]);

function readConnection(value: unknown, connectorIds: ReadonlySet<string>): ConnectorConnection | null {
  if (!isRecord(value) || !isString(value.id, 128) || !SAFE_KEY.test(value.id)) return null;
  if (!isString(value.connectorId, 64) || !connectorIds.has(value.connectorId)) return null;
  if (!isRecord(value.account) || !isString(value.account.id, 300) || !isString(value.account.name, 300)) return null;
  if (!isRecord(value.authentication)) return null;
  const authType = value.authentication.type;
  if (authType !== "oauth" && authType !== "api_key" && authType !== "none") return null;
  const capabilities = Array.isArray(value.capabilities)
    ? value.capabilities.map(readCapability).filter((capability): capability is CapabilityDefinition => capability !== null).slice(0, 500)
    : [];
  return {
    id: value.id,
    connectorId: value.connectorId,
    ...(isString(value.label, 80) ? { label: value.label } : {}),
    account: {
      id: value.account.id,
      name: value.account.name,
      ...(isString(value.account.email, 300) ? { email: value.account.email } : {}),
    },
    authentication: {
      type: authType,
      ...(isTime(value.authentication.expiresAt) ? { expiresAt: value.authentication.expiresAt } : {}),
      ...(Array.isArray(value.authentication.scopes)
        ? { scopes: value.authentication.scopes.filter((scope): scope is string => isString(scope, 200)).slice(0, 50) }
        : {}),
    },
    status: STATUSES.has(value.status as string) ? (value.status as ConnectorConnection["status"]) : "error",
    connectedAt: isTime(value.connectedAt) ? value.connectedAt : 0,
    ...(isTime(value.lastUsedAt) ? { lastUsedAt: value.lastUsedAt } : {}),
    ...(isTime(value.lastCheckedAt) ? { lastCheckedAt: value.lastCheckedAt } : {}),
    ...(isString(value.lastError, 500) ? { lastError: value.lastError } : {}),
    capabilities,
    ...(isTime(value.capabilitiesRefreshedAt) ? { capabilitiesRefreshedAt: value.capabilitiesRefreshedAt } : {}),
  };
}

function readAudit(value: unknown): AuditEvent | null {
  if (!isRecord(value)) return null;
  const strings = ["id", "connectorId", "connectionId", "capability", "toolName", "sessionId"] as const;
  for (const key of strings) if (!isString(value[key], 200)) return null;
  if (!isTime(value.timestamp) || !isTime(value.durationMs) || typeof value.ok !== "boolean") return null;
  const approval = ["not_required", "pending", "approved", "rejected"].includes(value.approval as string)
    ? (value.approval as AuditEvent["approval"])
    : "not_required";
  return {
    id: value.id as string,
    timestamp: value.timestamp,
    connectorId: value.connectorId as string,
    connectionId: value.connectionId as string,
    capability: value.capability as string,
    toolName: value.toolName as string,
    sessionId: value.sessionId as string,
    durationMs: value.durationMs,
    ok: value.ok,
    ...(isString(value.errorCode, 40) ? { errorCode: value.errorCode as AuditEvent["errorCode"] } : {}),
    approval,
  };
}

/**
 * A skill as stored, validated like the rest of the state.
 *
 * Bounds are enforced here too, and an over-long record is **dropped** rather than trimmed: the
 * same rule as on write, applied to untrusted storage. A truncated skill would appear active in
 * the UI while the prompt carried a different instruction.
 */
function readSkill(value: unknown): ConnectorSkill | null {
  if (!isRecord(value)) return null;
  if (!isString(value.id, 128) || !SAFE_KEY.test(value.id)) return null;
  if (!isString(value.name, SKILL_LIMITS.nameLength) || value.name.trim() === "") return null;
  if (!isString(value.instructions, SKILL_LIMITS.instructionsLength) || value.instructions.trim() === "") return null;
  if (!isTime(value.createdAt) || !isTime(value.updatedAt)) return null;
  return {
    id: value.id,
    name: value.name,
    description: isString(value.description, SKILL_LIMITS.descriptionLength) ? value.description : "",
    instructions: value.instructions,
    ...(isString(value.connectorId, 64) && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value.connectorId)
      ? { connectorId: value.connectorId }
      : {}),
    enabled: value.enabled !== false,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

/**
 * Bring any stored value to the current version, dropping whatever does not validate.
 *
 * Version 0 is "nothing stored yet". Unknown future versions are treated as empty rather than
 * guessed at, so a downgrade cannot misread a newer layout.
 */
export function migrate(raw: unknown): ConnectorsState {
  if (!isRecord(raw)) return emptyState();
  if (raw.version !== STATE_VERSION) return emptyState();
  const connectors = Array.isArray(raw.connectors)
    ? raw.connectors.map(readConnector).filter((record): record is ConnectorRecord => record !== null)
    : [];
  const unique = new Map(connectors.map((record) => [record.id, record]));
  const ids = new Set(unique.keys());
  const connections = Array.isArray(raw.connections)
    ? raw.connections
        .map((connection) => readConnection(connection, ids))
        .filter((connection): connection is ConnectorConnection => connection !== null)
    : [];
  const connectionIds = new Set(connections.map((connection) => connection.id));

  const permissions: Record<string, CapabilityPermissions> = {};
  if (isRecord(raw.permissions)) {
    for (const [connectionId, value] of Object.entries(raw.permissions)) {
      if (!connectionIds.has(connectionId) || !isRecord(value)) continue;
      const switches: Record<string, boolean> = {};
      for (const [capability, enabled] of Object.entries(value)) {
        if (SAFE_KEY.test(capability) && typeof enabled === "boolean") switches[capability] = enabled;
      }
      permissions[connectionId] = switches;
    }
  }

  const sessions: Record<string, SessionSelection> = {};
  if (isRecord(raw.sessions)) {
    for (const [sessionId, value] of Object.entries(raw.sessions)) {
      if (!SAFE_KEY.test(sessionId) || !isRecord(value) || !Array.isArray(value.disabledConnections)) continue;
      sessions[sessionId] = {
        disabledConnections: value.disabledConnections.filter(
          (id): id is string => typeof id === "string" && connectionIds.has(id),
        ),
      };
    }
  }

  const audit = Array.isArray(raw.audit)
    ? raw.audit.map(readAudit).filter((event): event is AuditEvent => event !== null).slice(0, MAX_AUDIT_EVENTS)
    : [];
  const migrated = Array.isArray(raw.migrated) ? raw.migrated.filter((item): item is string => isString(item, 100)) : [];

  // Absent in a state saved before skills existed; `[]` is the correct reading of that, not a
  // reason to discard the rest of the state.
  const skills = Array.isArray(raw.skills)
    ? raw.skills.map(readSkill).filter((skill): skill is ConnectorSkill => skill !== null).slice(0, SKILL_LIMITS.maxSkills)
    : [];

  return {
    version: STATE_VERSION,
    connectors: [...unique.values()],
    connections,
    permissions,
    sessions,
    audit,
    migrated,
    skills,
  };
}

/** Deep copy through JSON: state contains only plain data. */
function clone(state: ConnectorsState): ConnectorsState {
  return JSON.parse(JSON.stringify(state)) as ConnectorsState;
}

export class MemoryConnectorRepository implements ConnectorRepository {
  readonly volatile = true;
  #state: ConnectorsState;

  constructor(initial: unknown = emptyState()) {
    this.#state = migrate(initial);
  }

  async load(): Promise<ConnectorsState> {
    return clone(this.#state);
  }

  async save(state: ConnectorsState): Promise<void> {
    this.#state = clone(state);
  }
}

const DB_NAME = "larpable-connectors";
const DB_VERSION = 1;
const STORE = "state";
const KEY = "current";

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("IndexedDB request failed"));
    };
  });
}

export class IndexedDbConnectorRepository implements ConnectorRepository {
  readonly volatile = false;
  #db: Promise<IDBDatabase> | null = null;

  constructor(private readonly factory: IDBFactory = indexedDB) {}

  #open(): Promise<IDBDatabase> {
    this.#db ??= new Promise((resolve, reject) => {
      const request = this.factory.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error ?? new Error("Could not open the connectors database"));
      };
    });
    return this.#db;
  }

  async load(): Promise<ConnectorsState> {
    const db = await this.#open();
    const raw = await promisify(db.transaction(STORE, "readonly").objectStore(STORE).get(KEY));
    return migrate(raw);
  }

  async save(state: ConnectorsState): Promise<void> {
    const db = await this.#open();
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).put(clone(state), KEY);
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onerror = () => {
        reject(transaction.error ?? new Error("Could not save connectors"));
      };
      transaction.onabort = () => {
        reject(transaction.error ?? new Error("Saving connectors was aborted"));
      };
    });
  }
}

/** IndexedDB when the browser has it, memory otherwise (tests, refusing private modes). */
export function createDefaultRepository(): ConnectorRepository {
  if (typeof indexedDB === "undefined") return new MemoryConnectorRepository();
  return new IndexedDbConnectorRepository(indexedDB);
}

// ---------------------------------------------------------------------------------------------
// Legacy import: the old Plugins screen's MCP endpoint list (`larpable.plugins.v1`).
// ---------------------------------------------------------------------------------------------

export const LEGACY_PLUGINS_KEY = "larpable.plugins.v1";
export const LEGACY_MIGRATION_ID = "plugins.v1.mcpServers";

/** The MCP endpoints the old registry saved (name + URL only; it never stored credentials). */
export function readLegacyMcpServers(storage: Pick<Storage, "getItem"> | undefined): { name: string; url: string }[] {
  if (storage === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(LEGACY_PLUGINS_KEY) ?? "null");
    if (!isRecord(parsed) || !Array.isArray(parsed.mcpServers)) return [];
    return parsed.mcpServers
      .filter((entry): entry is { name: string; url: string } => isRecord(entry) && isString(entry.name, 80) && isString(entry.url, 2048))
      .slice(0, 50);
  } catch {
    return [];
  }
}
