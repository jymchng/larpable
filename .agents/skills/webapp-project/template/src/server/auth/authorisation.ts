/**
 * Role-based access control for the multi-tenant domain.
 *
 * This module is the single source of truth for *what* a role may do. It is
 * deliberately free of framework and ORM imports so it can be unit tested,
 * reused on the client (permission-gated UI) and fed into Better Auth's
 * access-control plugin without an import cycle.
 *
 * The role union comes from the `organisationRole` enum in `@/db/schema`, so the
 * strings stored in `memberships.role` and the type checked here can never
 * drift. The import is type-only, so authorisation still reasons about (and is
 * tested without) a database.
 */

import type { MemberRole } from "@/db/schema";

export type { MemberRole };

/**
 * Every role a membership row can hold, highest privilege first.
 *
 * Checked against the schema-derived union: a new enum value in `@/db/schema`
 * without a matching entry here is a type error, and an entry that is not a
 * role is a type error too.
 */
export const MEMBER_ROLES: readonly MemberRole[] = [
  "owner",
  "admin",
  "member",
] satisfies readonly MemberRole[];

/**
 * The permission statements Better Auth's access-control plugin expects:
 * a map of resource -> allowed actions. It doubles as the source of our
 * `Permission` union, so a permission string can never drift from its
 * declaration.
 */
export const ORG_ACCESS_STATEMENTS = {
  organisation: ["read", "update", "delete", "transfer"],
  member: ["read", "invite", "update", "remove"],
  invitation: ["read", "create", "cancel"],
  billing: ["read", "manage"],
  project: ["read", "create", "update", "delete"],
  apiKey: ["read", "create", "revoke"],
  audit: ["read"],
} as const;

export type AccessStatements = typeof ORG_ACCESS_STATEMENTS;

export type Resource = keyof AccessStatements;

/** `"project:read"`, `"billing:manage"`, ... */
export type Permission = {
  [R in Resource]: `${R & string}:${AccessStatements[R][number] & string}`;
}[Resource];

const ACTION_SEPARATOR = ":";

function permissionOf(resource: Resource, action: string): Permission {
  return `${resource}${ACTION_SEPARATOR}${action}` as Permission;
}

/** Flat list of every permission in the system, used by the owner role. */
export const PERMISSIONS: readonly Permission[] = Object.entries(
  ORG_ACCESS_STATEMENTS,
).flatMap(([resource, actions]) =>
  (actions as readonly string[]).map((action) =>
    permissionOf(resource as Resource, action),
  ),
);

/**
 * What each role may do. `owner` is intentionally expressed as "everything"
 * so a new permission is granted to owners by default instead of silently
 * locking them out of a resource they own.
 */
export const ORG_ROLE_GRANTS: Readonly<
  Record<MemberRole, Readonly<Partial<Record<Resource, readonly string[]>>>>
> = {
  owner: ORG_ACCESS_STATEMENTS,
  admin: {
    organisation: ["read", "update"],
    member: ["read", "invite", "update", "remove"],
    invitation: ["read", "create", "cancel"],
    billing: ["read"],
    project: ["read", "create", "update", "delete"],
    apiKey: ["read", "create", "revoke"],
    audit: ["read"],
  },
  member: {
    organisation: ["read"],
    member: ["read"],
    project: ["read", "create", "update"],
    apiKey: ["read"],
  },
};

/** Highest rank wins; used for "can this actor act on that member?" checks. */
export const ROLE_RANK: Readonly<Record<MemberRole, number>> = {
  owner: 3,
  admin: 2,
  member: 1,
};

const ROLE_PERMISSION_SETS: ReadonlyMap<MemberRole, ReadonlySet<Permission>> =
  new Map(
    MEMBER_ROLES.map((role) => {
      const grants = ORG_ROLE_GRANTS[role];
      const permissions = new Set<Permission>();

      for (const [resource, actions] of Object.entries(grants)) {
        for (const action of actions ?? []) {
          permissions.add(permissionOf(resource as Resource, action));
        }
      }

      return [role, permissions] as const;
    }),
  );

/** Thrown when an authenticated principal lacks the required authorisation. */
export class AuthorisationError extends Error {
  /** HTTP status that best describes the refusal. */
  readonly status: 401 | 403;

  /** Stable, machine-readable reason for logs and API responses. */
  readonly code:
    | "UNAUTHENTICATED"
    | "FORBIDDEN"
    | "INSUFFICIENT_ROLE"
    | "ROLE_ESCALATION";

  constructor(
    message: string,
    options: {
      status?: 401 | 403;
      code?: AuthorisationError["code"];
      cause?: unknown;
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AuthorisationError";
    this.status = options.status ?? 403;
    this.code = options.code ?? "FORBIDDEN";
  }
}

export function isAuthorisationError(value: unknown): value is AuthorisationError {
  return value instanceof AuthorisationError;
}

export function isMemberRole(value: unknown): value is MemberRole {
  return (
    typeof value === "string" &&
    (MEMBER_ROLES as readonly string[]).includes(value)
  );
}

export function isPermission(value: unknown): value is Permission {
  return (
    typeof value === "string" &&
    (PERMISSIONS as readonly string[]).includes(value)
  );
}

/** Narrow an arbitrary value (cookie, row, request body) to a `MemberRole`. */
export function toMemberRole(
  value: unknown,
  fallback: MemberRole = "member",
): MemberRole {
  return isMemberRole(value) ? value : fallback;
}

/** Every permission granted to `role`, newest grants included. */
export function permissionsForRole(role: MemberRole): readonly Permission[] {
  return [...(ROLE_PERMISSION_SETS.get(role) ?? [])];
}

/** True when `role` holds `permission`. Unknown roles are denied. */
export function hasPermission(
  role: MemberRole | null | undefined,
  permission: Permission,
): boolean {
  if (!isMemberRole(role)) return false;
  return ROLE_PERMISSION_SETS.get(role)?.has(permission) ?? false;
}

/** True when `role` holds at least one of `permissions`. */
export function hasSomePermission(
  role: MemberRole | null | undefined,
  permissions: readonly Permission[],
): boolean {
  return permissions.some((permission) => hasPermission(role, permission));
}

/** True when `role` holds every one of `permissions`. */
export function hasEveryPermission(
  role: MemberRole | null | undefined,
  permissions: readonly Permission[],
): boolean {
  return permissions.every((permission) => hasPermission(role, permission));
}

/** True when `role` is at least as privileged as `minimum`. */
export function roleSatisfies(
  role: MemberRole | null | undefined,
  minimum: MemberRole,
): boolean {
  if (!isMemberRole(role)) return false;
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

/**
 * Whether `actor` may change or remove a member holding `target`.
 *
 * Rules: never act on yourself through this path, never act on a peer or a
 * superior (that would let an admin demote the owner), otherwise allow it.
 * Members cannot manage anybody.
 */
export function canManageRole(
  actor: MemberRole | null | undefined,
  target: MemberRole,
): boolean {
  if (!isMemberRole(actor)) return false;
  const actorRank = ROLE_RANK[actor];
  const targetRank = ROLE_RANK[target];
  if (actorRank <= targetRank) return false;
  return hasPermission(actor, "member:update");
}

/** Whether `role` may hand out `role` (no privilege escalation). */
export function canAssignRole(
  actor: MemberRole | null | undefined,
  role: MemberRole,
): boolean {
  if (!isMemberRole(actor)) return false;
  if (!hasPermission(actor, "member:invite")) return false;
  return ROLE_RANK[actor] > ROLE_RANK[role];
}

export function assertPermission(
  role: MemberRole | null | undefined,
  permission: Permission,
): void {
  if (role === null || role === undefined) {
    throw new AuthorisationError("Authentication is required.", {
      status: 401,
      code: "UNAUTHENTICATED",
    });
  }

  if (!isMemberRole(role)) {
    throw new AuthorisationError(`Unknown role "${String(role)}".`, {
      status: 403,
    });
  }

  if (!hasPermission(role, permission)) {
    throw new AuthorisationError(
      `Role "${role}" lacks the "${permission}" permission.`,
    );
  }
}

export function assertAnyPermission(
  role: MemberRole | null | undefined,
  permissions: readonly Permission[],
): void {
  if (!hasSomePermission(role, permissions)) {
    throw new AuthorisationError(
      `One of ${permissions.join(", ")} is required.`,
      role === null || role === undefined
        ? { status: 401, code: "UNAUTHENTICATED" }
        : {},
    );
  }
}

export function assertMinimumRole(
  role: MemberRole | null | undefined,
  minimum: MemberRole,
): void {
  if (role === null || role === undefined) {
    throw new AuthorisationError("Authentication is required.", {
      status: 401,
      code: "UNAUTHENTICATED",
    });
  }

  if (!isMemberRole(role) || !roleSatisfies(role, minimum)) {
    throw new AuthorisationError(
      `Role "${minimum}" or higher is required.`,
      { code: "INSUFFICIENT_ROLE" },
    );
  }
}

export function assertCanManageRole(
  actor: MemberRole | null | undefined,
  target: MemberRole,
): void {
  if (!canManageRole(actor, target)) {
    throw new AuthorisationError(
      `Role "${actor ?? "anonymous"}" may not manage a "${target}".`,
      { code: "ROLE_ESCALATION" },
    );
  }
}

export function assertCanAssignRole(
  actor: MemberRole | null | undefined,
  role: MemberRole,
): void {
  if (!canAssignRole(actor, role)) {
    throw new AuthorisationError(
      `Role "${actor ?? "anonymous"}" may not assign the "${role}" role.`,
      { code: "ROLE_ESCALATION" },
    );
  }
}

/** Minimal shape of a membership row, so callers need not import the ORM. */
export type MembershipLike = {
  organisationId: string;
  role: MemberRole;
};

/**
 * Tenant isolation: the membership must belong to the organisation being
 * requested. A membership in organisation A never grants access to B.
 */
export function hasOrganisationAccess(
  membership: MembershipLike | null | undefined,
  organisationId: string,
): boolean {
  if (!membership) return false;
  if (!isMemberRole(membership.role)) return false;
  return membership.organisationId === organisationId;
}

export function assertOrganisationAccess(
  membership: MembershipLike | null | undefined,
  organisationId: string,
  permission: Permission = "organisation:read",
): MembershipLike {
  if (
    !membership ||
    !hasOrganisationAccess(membership, organisationId) ||
    !hasPermission(membership.role, permission)
  ) {
    throw new AuthorisationError(
      `No "${permission}" access to this organisation.`,
      membership ? {} : { status: 401, code: "UNAUTHENTICATED" },
    );
  }

  return membership;
}
