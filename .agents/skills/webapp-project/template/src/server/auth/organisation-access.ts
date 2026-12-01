/**
 * Tenant-scoped access checks.
 *
 * Authentication answers "who is calling?"; this module answers "and what may
 * they touch?". Everything here resolves the caller's *membership* row before
 * granting anything, so a stolen or guessed organisation id is worthless on its
 * own: without a matching membership the request is refused.
 *
 * Server-only: it reads the database. Client components should import
 * `@/server/auth/permissions` instead.
 */

import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { memberships, organisations } from "@/db/schema";

import {
  AuthorisationError,
  hasOrganisationAccess,
  roleSatisfies,
} from "./authorisation";
import type { Role } from "./permissions";
import { getSession } from "./session";

/** The signed-in user, as far as authorisation is concerned. */
export interface AuthorisedUser {
  id: string;
  name: string;
  email: string;
  image?: string | null;
  emailVerified?: boolean;
}

/** The session the caller presented. */
export interface AuthorisedSession {
  id: string;
  userId: string;
  expiresAt: Date;
  activeOrganisationId: string | null;
}

/** The tenant the caller is acting inside. */
export interface AuthorisedOrganisation {
  id: string;
  name: string;
  slug: string;
}

/** The caller's membership of {@link AuthorisedContext.organisation}. */
export interface AuthorisedMembership {
  id: string;
  organisationId: string;
  userId: string;
  role: Role;
}

/**
 * Everything an authorised server action or route handler needs.
 *
 * `membership.organisationId` always equals `organisation.id`: the join is the
 * proof of tenancy, so downstream code can trust both without re-checking.
 */
export interface AuthorisedContext {
  user: AuthorisedUser;
  session: AuthorisedSession;
  organisation: AuthorisedOrganisation;
  membership: AuthorisedMembership;
  /** Convenience alias for `membership.role`. */
  role: Role;
}

/**
 * Where should we look for the tenant?
 *
 * An explicit id (route param) wins over the session's active organisation,
 * which wins over the caller's only membership. Returning `null` means the
 * caller is authenticated but has no tenant in context.
 */
async function resolveOrganisationId(
  session: AuthorisedSession,
  requestedId?: string,
): Promise<string | null> {
  if (requestedId) return requestedId;
  if (session.activeOrganisationId) return session.activeOrganisationId;

  const [only] = await db
    .select({ organisationId: memberships.organisationId })
    .from(memberships)
    .where(eq(memberships.userId, session.userId))
    .limit(1);

  return only?.organisationId ?? null;
}

/**
 * Load the caller's membership of `organisationId`.
 *
 * Returns `null` rather than throwing when the caller is a member of nothing or
 * of a different organisation, so callers that want a boolean (SSR guards) and
 * callers that want an exception ({@link requireOrganisationAccess}) can share
 * one query.
 */
export async function getOrganisationContext(
  organisationId?: string,
): Promise<AuthorisedContext | null> {
  const payload = await getSession();
  if (!payload?.user) return null;

  const session: AuthorisedSession = {
    id: payload.session.id,
    userId: payload.session.userId,
    expiresAt: payload.session.expiresAt,
    activeOrganisationId:
      (payload.session as { activeOrganizationId?: string | null })
        .activeOrganizationId ?? null,
  };

  const targetId = await resolveOrganisationId(session, organisationId);
  if (!targetId) return null;

  const [row] = await db
    .select({
      membershipId: memberships.id,
      organisationId: memberships.organisationId,
      userId: memberships.userId,
      role: memberships.role,
      organisationName: organisations.name,
      organisationSlug: organisations.slug,
    })
    .from(memberships)
    .innerJoin(organisations, eq(memberships.organisationId, organisations.id))
    .where(
      and(
        eq(memberships.organisationId, targetId),
        eq(memberships.userId, payload.user.id),
      ),
    )
    .limit(1);

  if (!row) return null;

  const membership: AuthorisedMembership = {
    id: row.membershipId,
    organisationId: row.organisationId,
    userId: row.userId,
    role: row.role,
  };

  // The join already proves the pairing; this keeps a corrupted row (unknown
  // role string) from being treated as access.
  if (!hasOrganisationAccess(membership, membership.organisationId)) {
    return null;
  }

  return {
    user: {
      id: payload.user.id,
      name: payload.user.name,
      email: payload.user.email,
      image: (payload.user as { image?: string | null }).image ?? null,
      emailVerified: (payload.user as { emailVerified?: boolean }).emailVerified,
    },
    session,
    organisation: {
      id: row.organisationId,
      name: row.organisationName,
      slug: row.organisationSlug,
    },
    membership,
    role: membership.role,
  };
}

/** Alias for {@link getOrganisationContext}, named for symmetry with it. */
export const getCurrentMembership = getOrganisationContext;

/**
 * Require a signed-in member of `organisationId` (or of the active one).
 *
 * Throws `UNAUTHENTICATED` when there is no session and `FORBIDDEN` when the
 * session exists but the caller is not a member — the two cases must stay
 * distinguishable, otherwise a 403 leaks nothing but a 401 is lost.
 */
export async function requireOrganisationAccess(
  organisationId?: string,
): Promise<AuthorisedContext> {
  const payload = await getSession();

  if (!payload?.user) {
    throw new AuthorisationError("You must be signed in to continue.", {
      status: 401,
      code: "UNAUTHENTICATED",
    });
  }

  const context = await getOrganisationContext(organisationId);
  if (!context) {
    throw new AuthorisationError(
      "You do not have access to this organisation.",
      { status: 403, code: "FORBIDDEN" },
    );
  }

  return context;
}

/**
 * Require the caller to hold at least `requiredRole` in `organisationId`.
 *
 * Roles are ordered `owner > admin > member`, so `requireRole("admin")` admits
 * owners too — the usual intent of "at least this much authority".
 */
export async function requireRole(
  requiredRole: Role,
  organisationId?: string,
): Promise<AuthorisedContext> {
  const context = await requireOrganisationAccess(organisationId);

  if (!roleSatisfies(context.role, requiredRole)) {
    throw new AuthorisationError(
      `This action requires the ${requiredRole} role or higher.`,
      { status: 403, code: "INSUFFICIENT_ROLE" },
    );
  }

  return context;
}

/**
 * Same ordering as `roleSatisfies`, under an explicit name because
 * "roleAtLeast" reads better at call sites.
 */
export const roleAtLeast = roleSatisfies;
