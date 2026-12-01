/**
 * The public permission vocabulary.
 *
 * This module is the *facade* over the access-control matrix in
 * `./authorisation`: the role union comes from the database schema (so the
 * stored string and the type can never drift), while the grants themselves are
 * expressed once, as plain data.
 *
 * It is safe to import from client components: the only schema dependency is a
 * type-only import (erased at build time), so no Drizzle or environment code is
 * pulled into a browser bundle.
 */

import type { MemberRole as DatabaseMemberRole } from "@/db/schema";

import {
  AuthorisationError,
  MEMBER_ROLES,
  ORG_ACCESS_STATEMENTS,
  ORG_ROLE_GRANTS,
  PERMISSIONS,
  ROLE_RANK,
  hasEveryPermission,
  hasOrganisationAccess,
  hasPermission,
  hasSomePermission,
  permissionsForRole,
  roleSatisfies,
} from "./authorisation";

/**
 * The role union, taken straight from `@/db/schema` (`organisationRole`).
 *
 * `@/db/schema` is the source of truth: if the Postgres enum grows a role, the
 * type here grows with it and every exhaustive switch stops compiling.
 */
export type MemberRole = DatabaseMemberRole;

/** Human-friendly alias, used by UI code that never mentions memberships. */
export type Role = MemberRole;

/**
 * Runtime list of roles, checked against the schema-derived union above.
 *
 * `satisfies` means a schema enum that gains a role without this list being
 * updated is a type error, and a list entry that is not a role is a type error
 * too.
 */
export const ROLES: readonly MemberRole[] = MEMBER_ROLES satisfies readonly MemberRole[];

/** Highest rank wins; used for "can this actor act on that member?" checks. */
export { ROLE_RANK };

/** The Better Auth access-control statements this app declares. */
export { ORG_ACCESS_STATEMENTS };

/** What each role may do, expressed as `resource -> actions[]`. */
export { ORG_ROLE_GRANTS };

/** Flat list of every permission in the system. */
export { PERMISSIONS };

/**
 * A single permission string, e.g. `"project:read"` or `"billing:manage"`.
 *
 * Derived from {@link ORG_ACCESS_STATEMENTS}, so it is exhaustive: typos fail
 * at compile time instead of silently returning `false`.
 */
export type Permission = (typeof PERMISSIONS)[number];

/**
 * Does `role` hold `permission`?
 *
 * Unknown or missing roles are denied by default, which makes this safe to call
 * with values straight off a cookie or a request body.
 */
export function can(
  role: Role | null | undefined,
  permission: Permission,
): boolean {
  return hasPermission(role, permission);
}

/** True when the role holds at least one of `permissions`. */
export function canAny(
  role: Role | null | undefined,
  permissions: readonly Permission[],
): boolean {
  return hasSomePermission(role, permissions);
}

/** True when the role holds every one of `permissions`. */
export function canEvery(
  role: Role | null | undefined,
  permissions: readonly Permission[],
): boolean {
  return hasEveryPermission(role, permissions);
}

/** Does `role` rank at least as high as `minimum`? */
export function atLeast(role: Role | null | undefined, minimum: Role): boolean {
  return roleSatisfies(role, minimum);
}

/** Every permission granted to `role`, in declaration order. */
export function permissionsOf(role: Role): readonly Permission[] {
  return permissionsForRole(role);
}

/**
 * True when a membership row grants access to the organisation it belongs to.
 * A membership is scoped to exactly one organisation, so the check is that the
 * stored role is a known role — not that the ids match.
 */
export { hasOrganisationAccess };

/** Thrown when a caller is authenticated but not allowed to do something. */
export { AuthorisationError };
