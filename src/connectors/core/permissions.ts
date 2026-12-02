/**
 * Permission evaluation (PRD 05 §10.1, §11).
 *
 * One function decides whether a capability may be used, and it is called twice: when the
 * agent's tool list is built (a disabled capability is *absent*, not hidden) and again at
 * execution time (a tool the model remembered from an earlier turn, or invented, is refused).
 * Both callers get the same answer because they ask the same question.
 */

import type {
  CapabilityDefinition,
  ConnectorConnection,
  ConnectorDefinition,
  ConnectorErrorCode,
} from "./types";
import { isReadPermission } from "./types";
import type { CapabilityPermissions, SessionSelection } from "./service";

/** What a fresh connection enables. Deleting is opt-in; everything else starts on. */
export function defaultEnabled(capability: CapabilityDefinition): boolean {
  return capability.defaultEnabled ?? capability.permission !== "delete";
}

export function defaultPermissions(capabilities: readonly CapabilityDefinition[]): Record<string, boolean> {
  return Object.fromEntries(capabilities.map((capability) => [capability.name, defaultEnabled(capability)]));
}

export function isCapabilityEnabled(
  permissions: CapabilityPermissions | undefined,
  capability: CapabilityDefinition,
): boolean {
  const explicit = permissions?.[capability.name];
  return explicit ?? defaultEnabled(capability);
}

/**
 * Whether running the capability needs the user's approval first (PRD §11.4).
 *
 * The initial policy has no trust settings: anything that is not a pure read needs approval.
 * `sensitive` can only make a read *stricter*, never make a write lenient.
 */
export function requiresApproval(capability: CapabilityDefinition): boolean {
  return capability.sensitive || !isReadPermission(capability.permission);
}

export function isSessionConnectionEnabled(session: SessionSelection | undefined, connectionId: string): boolean {
  return !(session?.disabledConnections.includes(connectionId) ?? false);
}

export type PermissionVerdict =
  | { allowed: true; approval: boolean }
  | { allowed: false; code: ConnectorErrorCode; reason: string };

export interface PermissionQuery {
  connector: ConnectorDefinition | undefined;
  connection: ConnectorConnection | undefined;
  capabilityName: string;
  permissions: CapabilityPermissions | undefined;
  session: SessionSelection | undefined;
}

/** The single permission check. Order matters: the first failing rule is the one reported. */
export function evaluatePermission(query: PermissionQuery): PermissionVerdict {
  const { connector, connection } = query;
  if (connection === undefined) {
    return { allowed: false, code: "AUTH_REQUIRED", reason: "That app is not connected." };
  }
  if (connector === undefined) {
    return { allowed: false, code: "CAPABILITY_NOT_FOUND", reason: "That connector no longer exists." };
  }
  if (connector.disabled === true) {
    return { allowed: false, code: "PERMISSION_DENIED", reason: `${connector.name} is disabled.` };
  }
  if (connector.status === "planned" || connector.status === "unavailable") {
    return { allowed: false, code: "PERMISSION_DENIED", reason: `${connector.name} is not available.` };
  }
  if (connection.status === "expired") {
    return { allowed: false, code: "AUTH_EXPIRED", reason: `${connector.name} needs to be reconnected.` };
  }
  if (connection.status !== "connected") {
    return { allowed: false, code: "AUTH_REQUIRED", reason: `${connector.name} is not connected (${connection.status}).` };
  }
  if (!isSessionConnectionEnabled(query.session, connection.id)) {
    return {
      allowed: false,
      code: "PERMISSION_DENIED",
      reason: `${connector.name} is switched off for this conversation.`,
    };
  }
  const capability = connection.capabilities.find((candidate) => candidate.name === query.capabilityName);
  if (capability === undefined) {
    return {
      allowed: false,
      code: "CAPABILITY_NOT_FOUND",
      reason: `${connector.name} does not offer ${JSON.stringify(query.capabilityName)}.`,
    };
  }
  if (!isCapabilityEnabled(query.permissions, capability)) {
    return {
      allowed: false,
      code: "PERMISSION_DENIED",
      reason: `The user has disabled "${capability.title}" for ${connector.name}.`,
    };
  }
  return { allowed: true, approval: requiresApproval(capability) };
}

/** "5 of 7 tools enabled · 2 need approval" — for Connected Apps. */
export function summarizePermissions(
  capabilities: readonly CapabilityDefinition[],
  permissions: CapabilityPermissions | undefined,
): { enabled: number; total: number; needApproval: number } {
  let enabled = 0;
  let needApproval = 0;
  for (const capability of capabilities) {
    if (!isCapabilityEnabled(permissions, capability)) continue;
    enabled += 1;
    if (requiresApproval(capability)) needApproval += 1;
  }
  return { enabled, total: capabilities.length, needApproval };
}
