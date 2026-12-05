/**
 * The Connectors platform's shared vocabulary (PRD 05 §4, §7).
 *
 * Read this file first: every other module in `src/connectors/` speaks these types, and the
 * distinctions it draws are the ones the platform is built around.
 *
 * - **A connector is not a connection.** {@link ConnectorDefinition} describes GitHub; a
 *   {@link ConnectorConnection} is one person's authenticated GitHub account. One connector may
 *   have several connections (two GitHub accounts), and a definition never refers to a user.
 * - **A capability is not a tool.** {@link CapabilityDefinition} is an operation a connector
 *   offers (`list_pull_requests`). It becomes an `AgentTool` (`github_list_pull_requests`) only
 *   when the runtime decides it may be exposed: a registered connector, a healthy connection,
 *   an enabled capability, and a session that has the connector switched on.
 * - **Nothing serializable carries a secret.** Connections, capability snapshots, audit
 *   events and approval requests are all persisted or rendered, so none of them has a field
 *   that could hold a token. Secrets exist only inside the credential vault
 *   (`src/connectors/auth/vault-*.ts`) as {@link ConnectorCredential}, and the vault attaches
 *   them to requests itself: a connector client is handed a {@link ConnectionFetch}, never the
 *   credential.
 */

import type { ToolParameterSchema } from "@/llm/types";

// ---------------------------------------------------------------------------------------------
// Categories, statuses, permissions
// ---------------------------------------------------------------------------------------------

/** The directory's built-in categories. The type stays `string` so the set is extensible. */
export const BUILTIN_CATEGORIES = [
  "Development",
  "Productivity",
  "Communication",
  "Project Management",
  "Storage",
  "Design",
  "Data & Analytics",
  "Business",
  "Custom Integrations",
] as const;

export type BuiltinCategory = (typeof BUILTIN_CATEGORIES)[number];
/** Any category name; the built-in ones are listed in {@link BUILTIN_CATEGORIES}. */
export type ConnectorCategory = BuiltinCategory | (string & {});

/**
 * How far a connector's implementation goes (PRD §13).
 *
 * `available` and `beta` are connectable; `planned` and `unavailable` never are. The directory
 * must never show a Connect button for a connector whose flows do not exist. User-added MCP
 * connectors are `available`: their whole flow (connect, discover, execute) is implemented.
 */
export type ImplementationStatus = "available" | "beta" | "planned" | "unavailable";

/** PRD §11.1. A capability declares exactly one; a connector may span several. */
export type PermissionCategory = "read" | "search" | "create" | "update" | "delete" | "execute";

export const PERMISSION_CATEGORIES: readonly PermissionCategory[] = [
  "read",
  "search",
  "create",
  "update",
  "delete",
  "execute",
];

/** Read-only categories: these may run in parallel and never need approval. */
export function isReadPermission(permission: PermissionCategory): boolean {
  return permission === "read" || permission === "search";
}

// ---------------------------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------------------------

/**
 * How a connector authenticates. Every built connector is a user-added MCP server (see the
 * scope amendment in PRD 05), so these are the three ways an MCP server can be reached:
 *
 * - `none` — the server is open.
 * - `api_key` — a bearer token / API key the user pastes once. The vault attaches it as
 *   `header.name: scheme secret` (default `Authorization: Bearer …`).
 * - `oauth` — the MCP authorization spec: protected-resource metadata → authorization-server
 *   metadata → dynamic client registration (or a user-supplied client id) → authorization code
 *   + PKCE S256. This is a **public** client: no secret exists in the browser. A server whose
 *   authorization server demands a client secret (a *confidential* client) is refused with a
 *   clear error rather than asking the user to paste a secret into a web page. The
 *   `client` field keeps that distinction explicit (PRD §6.2).
 */
export type AuthenticationDefinition =
  | { type: "none" }
  | {
      type: "api_key";
      /** What the credential is called in the form, e.g. "API key". */
      label: string;
      /** How the vault attaches it. Default `{ name: "Authorization", scheme: "Bearer" }`. */
      header?: { name: string; scheme?: string };
    }
  | {
      type: "oauth";
      client: "public";
      /** Requested scopes; empty means "whatever the server's metadata advertises". */
      scopes?: readonly string[];
      /** A pre-registered public client id, when the server does not support registration. */
      clientId?: string;
    };

/** The method an actual connection used. Shown in Connected Apps. */
export type ConnectionAuthType = "oauth" | "api_key" | "none";

// ---------------------------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------------------------

/**
 * One operation a connector offers.
 *
 * Serializable on purpose: a native connector declares these statically, an MCP connection
 * discovers them and they are persisted with the connection (capability caching, PRD §20).
 * `inputSchema` is already in the agent's schema subset (`ToolParameterSchema`); MCP schemas are
 * converted and validated before they become one (`src/connectors/core/schema.ts`), and a schema
 * that cannot be represented is rejected rather than loosened.
 */
export interface CapabilityDefinition {
  /** The provider's own name for the operation, e.g. `list_pull_requests`. Preserved verbatim. */
  name: string;
  /** Short human label, e.g. "List pull requests". */
  title: string;
  /** What it does, for the model and the details view. Plain text, bounded length. */
  description: string;
  permission: PermissionCategory;
  /**
   * Consequential external side effect (send, publish, delete, pay). Sensitive capabilities
   * always require the user's approval before they run (PRD §11.4).
   */
  sensitive: boolean;
  /** Must be `type: "object"`. */
  inputSchema: Extract<ToolParameterSchema, { type: "object" }>;
  /** JSON Schema of `structuredContent`, when the provider declared one. Informational. */
  outputSchema?: unknown;
  /** Provider annotations (MCP `readOnlyHint`, `destructiveHint`, …), kept for the details view. */
  annotations?: Readonly<Record<string, unknown>>;
  /** OAuth scopes the operation needs, when known. */
  requiredScopes?: readonly string[];
  /** Whether a fresh connection enables it. Defaults from the permission category. */
  defaultEnabled?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------------------------

export interface AccountIdentity {
  id: string;
  name: string;
  email?: string;
  avatarUrl?: string;
}

export type ConnectionStatus = "connecting" | "connected" | "expired" | "error" | "disconnected";

/**
 * An authenticated instance of a connector (PRD §7.2), as persisted and rendered.
 *
 * No field may ever hold a token or key. `authentication.expiresAt` is a time, not a secret.
 */
export interface ConnectorConnection {
  id: string;
  connectorId: string;
  /** User-chosen label when one connector has several connections ("Work GitHub"). */
  label?: string;
  account: AccountIdentity;
  authentication: {
    type: ConnectionAuthType;
    expiresAt?: number;
    /** Scopes the user authorized, when the provider reports them. */
    scopes?: readonly string[];
  };
  status: ConnectionStatus;
  connectedAt: number;
  lastUsedAt?: number;
  /** Last successful health check or call. */
  lastCheckedAt?: number;
  /** User-readable, already sanitized. Never a stack trace or a header. */
  lastError?: string;
  lastErrorCode?: ConnectorErrorCode;
  /** Discovered/declared capabilities, cached with the connection. */
  capabilities: readonly CapabilityDefinition[];
  capabilitiesRefreshedAt?: number;
}

// ---------------------------------------------------------------------------------------------
// Errors (declared here so connections can reference the code without importing the class)
// ---------------------------------------------------------------------------------------------

/** PRD §18. Stable: UI copy, tests and recovery actions key off these strings. */
export type ConnectorErrorCode =
  | "AUTH_REQUIRED"
  | "AUTH_EXPIRED"
  | "AUTH_REVOKED"
  | "PERMISSION_DENIED"
  | "CONNECTION_FAILED"
  | "CAPABILITY_NOT_FOUND"
  | "INVALID_ARGUMENTS"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "SERVER_ERROR"
  | "INVALID_RESPONSE"
  | "CANCELLED";

/** What the user (or the model) can do about an error. */
export type RecoveryAction =
  | { kind: "reauthenticate"; connectionId: string }
  | { kind: "reconnect"; connectionId: string }
  | { kind: "retry"; afterMs?: number }
  | { kind: "update-permissions"; connectionId: string; capability: string }
  | { kind: "fix-arguments" }
  | { kind: "none" };

// ---------------------------------------------------------------------------------------------
// Network and credentials
// ---------------------------------------------------------------------------------------------

/** Per-request limits every connector request carries (PRD §12.4, §15.1). */
export interface RequestLimits {
  timeoutMs?: number;
  /** Maximum response body size in bytes. */
  maxBytes?: number;
}

/**
 * `fetch`, bound to one connection, with the credential attached by the vault.
 *
 * The caller never sees the credential. The vault attaches it only for origins the credential
 * was issued for (credential forwarding restriction), refuses redirects that would carry it
 * elsewhere, and enforces the URL policy, the timeout and the response-size limit.
 */
export type ConnectionFetch = (
  url: string,
  init?: RequestInit & RequestLimits,
) => Promise<Response>;

/**
 * A secret, as held inside the vault only (PRD §12.1).
 *
 * This type is exported so the vault and its tests can share it; nothing outside
 * `src/connectors/auth/` may construct or hold one except to hand an API key to the vault once.
 */
export type ConnectorCredential =
  | {
      kind: "api_key";
      secret: string;
      header: { name: string; scheme?: string };
      /** Origins the secret may be sent to, e.g. `https://api.github.com`. */
      allowedOrigins: readonly string[];
    }
  | {
      kind: "oauth";
      accessToken: string;
      refreshToken?: string;
      /** Epoch ms. */
      expiresAt?: number;
      tokenType: string;
      scope?: string;
      allowedOrigins: readonly string[];
      /** How to refresh, when the provider issued a refresh token. */
      refresh?: OAuthRefreshConfig;
      revocationEndpoint?: string;
      clientId: string;
    };

export interface OAuthRefreshConfig {
  tokenEndpoint: string;
  clientId: string;
  /** RFC 8707 resource indicator (the MCP server URL). */
  resource?: string;
}

/** What the vault reports about a credential, without revealing it. */
export interface CredentialStatus {
  present: boolean;
  kind?: ConnectorCredential["kind"];
  expiresAt?: number;
  refreshable: boolean;
}

/**
 * The PRD §12.1 interface. Implemented *inside* the vault worker; the agent, the tools and the
 * UI never receive it.
 */
export interface CredentialStore {
  get(connectionId: string): Promise<ConnectorCredential | null>;
  set(connectionId: string, credential: ConnectorCredential): Promise<void>;
  delete(connectionId: string): Promise<void>;
}

/**
 * The main-thread handle on the vault. It can store a credential once, ask about it, use it
 * (through `fetchFor`) and destroy it. It has no method that returns a secret.
 */
export interface CredentialVault {
  store(connectionId: string, credential: ConnectorCredential): Promise<void>;
  status(connectionId: string): Promise<CredentialStatus>;
  /** A fetch bound to the connection. See {@link ConnectionFetch}. */
  fetchFor(connectionId: string): ConnectionFetch;
  /** Refresh an OAuth token. Concurrent calls for one connection share one request. */
  refresh(connectionId: string): Promise<CredentialStatus>;
  /** Revoke at the provider where supported, then delete. Never throws for revocation failure. */
  revoke(connectionId: string): Promise<void>;
  delete(connectionId: string): Promise<void>;
  /** Move a credential to a new connection id (used when a pending connection is confirmed). */
  rename(fromConnectionId: string, toConnectionId: string): Promise<void>;
}

/**
 * The OAuth half of the vault (MCP authorization spec). Discovery, client registration, PKCE,
 * the code exchange and refresh all happen *inside* the vault, so tokens never reach the main
 * thread. The main thread only sees the authorization URL (to open a popup) and the callback's
 * `code`/`state` (useless without the PKCE verifier the vault keeps).
 */
export interface OAuthVault {
  beginOAuth(input: {
    connectionId: string;
    /** The MCP server URL (also the RFC 8707 resource). */
    serverUrl: string;
    redirectUri: string;
    scopes?: readonly string[];
    clientId?: string;
    signal?: AbortSignal;
  }): Promise<{ authorizationUrl: string; state: string }>;
  /** Validates `state` (CSRF), exchanges the code, stores the token under the connection id. */
  completeOAuth(input: {
    state: string;
    code?: string;
    error?: string;
    errorDescription?: string;
    iss?: string;
  }): Promise<{ connectionId: string; expiresAt?: number; scopes?: readonly string[] }>;
  /** Forget an unfinished authorization (popup closed). */
  abandonOAuth(state: string): void;
}

/** What the platform is given: the credential vault plus its OAuth flow. */
export type ConnectorVault = CredentialVault & OAuthVault;

// ---------------------------------------------------------------------------------------------
// Clients and definitions
// ---------------------------------------------------------------------------------------------

/** What a client's `execute` returns before the runtime normalizes it. */
export interface ClientCallResult {
  /** Text for the model. */
  content: string;
  structuredContent?: unknown;
  /** The provider reported a tool-level error (MCP `isError`). */
  isError?: boolean;
}

/** Everything a client is given. Note what is absent: any credential. */
export interface ClientDeps {
  fetch: ConnectionFetch;
  now: () => number;
}

/**
 * A live client for one connection. Native adapters and the MCP client both implement it
 * (PRD §9: "the same public connector interfaces").
 */
export interface ConnectorClient {
  /** Who the credential belongs to. Throws a ConnectorError when the credential is bad. */
  identify(signal?: AbortSignal): Promise<AccountIdentity>;
  /** The operations this connection offers. Static for native adapters, discovered for MCP. */
  discover(signal?: AbortSignal): Promise<CapabilityDefinition[]>;
  execute(capability: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ClientCallResult>;
  close(): Promise<void>;
  /** MCP resources/prompts (PRD §8.5). Optional; tools come first. */
  listResources?(signal?: AbortSignal): Promise<readonly { uri: string; name: string; description?: string }[]>;
  readResource?(uri: string, signal?: AbortSignal): Promise<ClientCallResult>;
  listPrompts?(signal?: AbortSignal): Promise<readonly { name: string; description?: string }[]>;
  getPrompt?(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<ClientCallResult>;
}

/**
 * A connector, independent of any user (PRD §7.1).
 *
 * `createClient` gets the connection (for its id and account) and the deps; it never gets a
 * credential, because the deps' `fetch` already carries one.
 */
export interface ConnectorDefinition {
  id: string;
  name: string;
  description: string;
  /** Who publishes the integration (shown in details). */
  publisher: string;
  /** Icon key understood by the UI's icon map, or an https/data URL. */
  icon?: string;
  website?: string;
  category: ConnectorCategory;
  status: ImplementationStatus;
  authentication: AuthenticationDefinition;
  /** Declared capabilities (native). MCP connectors declare none and discover them. */
  capabilities: readonly CapabilityDefinition[];
  /** Words a request might use for this service ("drive", "docs"), for capability selection. */
  keywords?: readonly string[];
  /** `mcp` for MCP servers (every user-added connector); `native` for a code adapter. */
  protocol: "mcp" | "native";
  /** The MCP server's Streamable HTTP endpoint. Not a secret. */
  serverUrl?: string;
  /** When the user added it (epoch ms) — powers "Recently added". */
  addedAt: number;
  /** True for user-created connectors. Every shipped connector today is. */
  custom: boolean;
  /** A disabled connector keeps its settings but exposes nothing and cannot execute. */
  disabled?: boolean;
  createClient(connection: ConnectorConnection, deps: ClientDeps): Promise<ConnectorClient>;
}

// ---------------------------------------------------------------------------------------------
// Execution, results, approvals, audit
// ---------------------------------------------------------------------------------------------

/** PRD §10.4. `content` is what the model reads. */
export interface ConnectorResult {
  ok: boolean;
  content: string;
  structuredContent?: unknown;
  /** True when content was cut to the output limit (always announced in `content` too). */
  truncated?: boolean;
  error?: { code: ConnectorErrorCode; message: string; recovery?: RecoveryAction };
  metadata?: {
    connectorId: string;
    connectionId: string;
    toolName: string;
    durationMs: number;
  };
}

/** Which conversation a request comes from, and what it is about (for tool selection). */
export interface ConnectorContext {
  sessionId: string;
  /** The user's current request, used to pick relevant connectors. Never persisted. */
  prompt?: string;
  /** Upper bound on connector tools exposed in one turn. */
  maxTools?: number;
}

export interface ConnectorExecutionRequest {
  sessionId: string;
  connectionId: string;
  capability: string;
  args: Record<string, unknown>;
  signal?: AbortSignal;
  /** The agent-facing tool name, for audit and metadata. */
  toolName?: string;
}

export type ApprovalStatus = "not_required" | "pending" | "approved" | "rejected";

/** What the approval card shows (PRD §11.4). Values are redacted and truncated strings. */
export interface ApprovalRequest {
  id: string;
  sessionId: string;
  connectorId: string;
  connectorName: string;
  connectionId: string;
  accountLabel: string;
  capability: string;
  operation: string;
  permission: PermissionCategory;
  target?: string;
  parameters: readonly { name: string; value: string }[];
  consequence: string;
  createdAt: number;
}

export type ApprovalDecision = "approved" | "rejected";

/** PRD §19. No field can hold a token, a header or a payload. */
export interface AuditEvent {
  id: string;
  timestamp: number;
  connectorId: string;
  connectionId: string;
  capability: string;
  toolName: string;
  sessionId: string;
  durationMs: number;
  ok: boolean;
  errorCode?: ConnectorErrorCode;
  approval: ApprovalStatus;
}

// ---------------------------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------------------------

/**
 * A reusable instruction set the user attaches to the agent, managed alongside connectors.
 *
 * A skill is **text, and only text**. It is the user's own standing instruction ("always write
 * commit messages in the imperative", "cite Netlify docs for deploys"), and it reaches the model
 * as a clearly-fenced section of the system prompt — see `buildSkillsSection` in
 * `src/connectors/core/skills.ts`. Three properties are deliberate:
 *
 * - **It cannot execute anything.** A skill is not a tool: it grants no capability, calls no
 *   connector, and cannot widen the tool set. Only `ConnectorDefinition` does that. Someone
 *   reading this type should not be able to conclude otherwise.
 * - **It is the user's text, not a third party's.** Skills are authored in the Connectors page by
 *   the person whose agent this is. Unlike connector output, a skill is *meant* to be obeyed —
 *   which is exactly why the prompt says where the text came from and marks its boundary, so a
 *   skill cannot make itself look like it was written by the system.
 * - **Nothing secret goes in it.** It is persisted and rendered; no field here may hold a token.
 */
export interface ConnectorSkill {
  id: string;
  /** Short label, e.g. "Conventional commits". */
  name: string;
  /** One line, shown in the list and in the prompt as the skill's purpose. */
  description: string;
  /** The instruction itself. Bounded; see SKILL_LIMITS. */
  instructions: string;
  /** Optional connector this skill belongs to, for grouping. Purely presentational. */
  connectorId?: string;
  /** A disabled skill is kept but never reaches the prompt. */
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

/** What the user supplies to create or edit a skill. */
export interface SkillInput {
  name: string;
  description?: string;
  instructions: string;
  connectorId?: string;
  enabled?: boolean;
}

/**
 * The hard bounds on skill text.
 *
 * They are enforced when a skill is saved, and an over-budget skill is **refused with a reason**
 * rather than truncated or silently dropped from the prompt later: a user who wrote an
 * instruction and had it quietly not applied would be lied to by the system prompt's silence.
 */
export const SKILL_LIMITS = {
  maxSkills: 20,
  nameLength: 80,
  descriptionLength: 280,
  instructionsLength: 8000,
  /** Total instructions characters across all enabled skills. */
  totalInstructions: 24000,
} as const;

/** A request from the agent for the user to connect a service (PRD §16.2). */
export interface ConnectRequest {
  id: string;
  sessionId: string;
  connectorId: string;
  connectorName: string;
  reason: string;
  createdAt: number;
}
