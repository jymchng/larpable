/**
 * The contract between the connector platform and everything that drives it from outside:
 * the React UI, the agent integration and the tests.
 *
 * `ConnectorService` is implemented by `src/connectors/core/manager.ts`. The UI reads one
 * immutable {@link ConnectorsSnapshot} (via `subscribe`/`getSnapshot`, i.e.
 * `useSyncExternalStore`) and calls the methods below; it never touches the registry, the
 * vault, the storage or a client directly.
 *
 * Two properties the UI can rely on:
 *
 * - **Nothing here returns a secret.** API keys go *in* once (`connect` with `api_key`) and are
 *   never handed back; OAuth tokens never enter the main thread at all.
 * - **Approvals are resolved only here.** `resolveApproval` is a UI method. The agent's tools
 *   receive the runtime's `execute`, which can *create* an approval request and wait on it, but
 *   no tool, prompt or result can resolve one (PRD §11.4: "The agent must not be able to approve
 *   its own pending action").
 */

import type {
  ApprovalDecision,
  ApprovalRequest,
  AuditEvent,
  AuthenticationDefinition,
  CapabilityDefinition,
  ConnectorCategory,
  ConnectorConnection,
  ConnectorDefinition,
  ConnectRequest,
  AccountIdentity,
  ConnectionAuthType,
  ConnectorSkill,
  SkillInput,
} from "./types";

/** A connector as the UI sees it: the definition minus its client factory. */
export type ConnectorView = Omit<ConnectorDefinition, "createClient">;

/** How the user wants to reach a new MCP server (PRD §14.1). */
export type McpAuthInput =
  | { type: "none" }
  | { type: "api_key"; headerName?: string; scheme?: string }
  | { type: "oauth"; scopes?: readonly string[]; clientId?: string };

export interface AddConnectorInput {
  name: string;
  /** Streamable HTTP endpoint. Validated (https, no private hosts) before it is saved. */
  serverUrl: string;
  description?: string;
  category?: ConnectorCategory;
  website?: string;
  auth: McpAuthInput;
}

export interface UpdateConnectorInput {
  name?: string;
  description?: string;
  category?: ConnectorCategory;
  website?: string;
  disabled?: boolean;
}

/** What the user supplies when connecting (or reconnecting / rotating a key). */
export type ConnectCredentialInput =
  | { type: "none" }
  | { type: "api_key"; secret: string }
  | { type: "oauth" };

/**
 * A validated connection awaiting the user's permission choices (PRD §14.2 steps 5–7).
 *
 * It is *not* registered: no tool exists for it and it is not persisted until
 * `confirmConnection`. Its credential is held by the vault under `id` and is deleted by
 * `cancelPending`.
 */
export interface PendingConnection {
  id: string;
  connectorId: string;
  account: AccountIdentity;
  authentication: { type: ConnectionAuthType; expiresAt?: number; scopes?: readonly string[] };
  capabilities: readonly CapabilityDefinition[];
  /** Capabilities whose schema was rejected during discovery, with the reason. */
  rejected: readonly { name: string; reason: string }[];
  /** Default enablement per capability, for the permission step to start from. */
  defaults: Readonly<Record<string, boolean>>;
  /** When reconnecting: the connection this pending one will replace. */
  replaces?: string;
}

/** Per-connection, per-capability switches (PRD §11.2). Missing entry = the capability's default. */
export type CapabilityPermissions = Readonly<Record<string, boolean>>;

/** Per-session connector selection (PRD §11.3). Connections listed here are off in that session. */
export interface SessionSelection {
  disabledConnections: readonly string[];
}

/** What a connector tool name maps back to. */
export interface ConnectorToolInfo {
  toolName: string;
  connectorId: string;
  connectorName: string;
  icon?: string;
  connectionId: string;
  accountLabel: string;
  /** The provider's original tool name. */
  capability: string;
  title: string;
  permission: CapabilityDefinition["permission"];
}

/** A long-running operation the UI shows a spinner for. */
export type BusyKind = "connecting" | "testing" | "refreshing" | "disconnecting";

export interface ConnectorsSnapshot {
  /** False until persisted state has loaded. */
  ready: boolean;
  connectors: readonly ConnectorView[];
  connections: readonly ConnectorConnection[];
  permissions: Readonly<Record<string, CapabilityPermissions>>;
  sessions: Readonly<Record<string, SessionSelection>>;
  /** Approvals waiting for the user, oldest first. */
  approvals: readonly ApprovalRequest[];
  /** Requests from the agent for the user to connect something. */
  connectRequests: readonly ConnectRequest[];
  /** The user's saved skills, newest first. Only enabled ones reach the prompt. */
  skills: readonly ConnectorSkill[];
  /**
   * Enabled skills that are *not* in the prompt because the set is over budget, with the reason.
   *
   * Skills are stored as the user saved them and validated on write, so this is normally empty;
   * it becomes non-empty if the bounds themselves are lowered later, and the UI must say so
   * rather than let the user believe an instruction is active.
   */
  disabledSkills: readonly { skillId: string; name: string; reason: string }[];
  /** Most recent first, bounded. */
  audit: readonly AuditEvent[];
  /** Keyed by connector id or connection id. */
  busy: Readonly<Record<string, BusyKind>>;
  /** Last storage problem, if persistence is unavailable (connections then last only this tab). */
  storageWarning: string | null;
}

export interface ConnectorService {
  subscribe(listener: () => void): () => void;
  getSnapshot(): ConnectorsSnapshot;
  /** Load persisted state. Idempotent. Does not open any network connection (lazy init). */
  initialize(): Promise<void>;

  // Connectors (definitions) -----------------------------------------------------------------
  addConnector(input: AddConnectorInput): Promise<ConnectorView>;
  updateConnector(connectorId: string, patch: UpdateConnectorInput): Promise<ConnectorView>;
  /** Disconnects every connection of it, deletes their credentials, then removes it. */
  deleteConnector(connectorId: string): Promise<void>;

  // Connections --------------------------------------------------------------------------------
  /**
   * Authenticate, identify, initialize and discover. Resolves with a pending connection for the
   * permission step; rejects with a `ConnectorError` and registers nothing on failure.
   *
   * For OAuth this opens the authorization popup, so call it directly from a click handler.
   */
  connect(
    connectorId: string,
    credential: ConnectCredentialInput,
    options?: { label?: string; signal?: AbortSignal; replaces?: string },
  ): Promise<PendingConnection>;
  /** Save a pending connection with the user's capability choices. Now it exposes tools. */
  confirmConnection(pendingId: string, enabled: CapabilityPermissions): Promise<ConnectorConnection>;
  cancelPending(pendingId: string): Promise<void>;
  /** Revoke/delete the credential, drop the connection and its tools. */
  disconnect(connectionId: string): Promise<void>;
  /** Re-verify the credential and reachability; updates status/lastError. */
  testConnection(connectionId: string): Promise<ConnectorConnection>;
  /** Re-discover capabilities, keeping existing switches; new ones get their defaults. */
  refreshCapabilities(connectionId: string): Promise<ConnectorConnection>;
  renameConnection(connectionId: string, label: string): Promise<void>;

  // Permissions --------------------------------------------------------------------------------
  setCapabilityEnabled(connectionId: string, capability: string, enabled: boolean): Promise<void>;
  setSessionConnectionEnabled(sessionId: string, connectionId: string, enabled: boolean): Promise<void>;

  /**
   * What an agent tool name refers to, for the activity timeline ("Searching Acme Docs ·
   * search_files"). Null for tools that are not connector tools.
   */
  describeTool(toolName: string): ConnectorToolInfo | null;

  // Skills -------------------------------------------------------------------------------------
  /**
   * Save a skill. Rejects with a `ConnectorError` (`INVALID_ARGUMENTS`) carrying every problem when
   * the text is out of bounds — see `validateSkillInput`. Nothing is truncated.
   */
  addSkill(input: SkillInput): Promise<ConnectorSkill>;
  /** Same validation as {@link addSkill}; the id, `createdAt` and any omitted field are kept. */
  updateSkill(skillId: string, patch: Partial<SkillInput>): Promise<ConnectorSkill>;
  removeSkill(skillId: string): Promise<void>;
  /**
   * Turn a skill on or off without deleting it. An over-budget skill stays saved and enabled
   * until the user acts: `getSnapshot().disabledSkills` lists what is being held back and why.
   */
  setSkillEnabled(skillId: string, enabled: boolean): Promise<void>;

  // Interactions -------------------------------------------------------------------------------
  /** UI only. See the file comment. */
  resolveApproval(approvalId: string, decision: ApprovalDecision): void;
  dismissConnectRequest(requestId: string): void;
  clearAudit(): Promise<void>;
}

/** Re-exported for UI convenience. */
export type { AuthenticationDefinition, ApprovalRequest, AuditEvent, ConnectRequest, ConnectorSkill, SkillInput };
