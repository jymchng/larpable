/**
 * The Better Auth server instance — the single place where sessions,
 * social sign-in, credentials and organisation membership are configured.
 *
 * Server-only: importing this module pulls in the database and the validated
 * environment. Client components must talk to `./client` instead.
 */

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { createAccessControl } from "better-auth/plugins/access";
import { organization } from "better-auth/plugins";

import { db } from "@/db";
import { schemaWithRelations } from "@/db/schema";
import { env } from "@/lib/env";

import {
  ORG_ACCESS_STATEMENTS,
  ORG_ROLE_GRANTS,
  type MemberRole,
} from "./authorisation";
import { buildSocialProviders, listEnabledProviders } from "./providers";

/**
 * Table mapping for the adapter.
 *
 * Our tables are named after the domain (`organisations`, `memberships`, ...)
 * rather than after Better Auth's models, so the mapping is explicit instead of
 * relying on name guessing. The organisation plugin's invitation model is wired
 * up when the schema provides it, which keeps this module compiling against a
 * schema that has not grown invitations yet.
 */
/**
 * The Better Auth model map, written out one model at a time.
 *
 * `schemaWithRelations` is imported by name — never `import *` — so the adapter
 * can only see the tables enumerated below. A table that exists in
 * `@/db/schema` but is not listed here stays invisible to Better Auth, and a
 * model that is listed must exist at compile time or this file will not build.
 *
 * Names are column-exact: our plural table names (`users`, `sessions`, ...) are
 * mapped onto Better Auth's singular model names (`user`, `session`, ...),
 * which is why the mapping has to be explicit rather than inferred.
 *
 * `invitations` is deliberately absent: `@/db/schema` defines no invitations
 * table, so the organisation plugin's invitation model is left unmapped rather
 * than pointing at a table that does not exist.
 */
const adapterSchema = {
  user: schemaWithRelations.users,
  session: schemaWithRelations.sessions,
  account: schemaWithRelations.accounts,
  verification: schemaWithRelations.verifications,
  organization: schemaWithRelations.organisations,
  member: schemaWithRelations.memberships,
} as const;

/** The exact set of models handed to the Drizzle adapter. */
export type AdapterSchema = typeof adapterSchema;

/**
 * Access control shared by the server plugin and the browser client. The
 * statements and role grants live in `./authorisation` so REST handlers, server
 * actions and UI all agree on one matrix.
 */
const accessControl = createAccessControl(ORG_ACCESS_STATEMENTS);

type RoleStatementInput = Parameters<typeof accessControl.newRole>[0];

/** Our grants are plain records; widen them to the plugin's literal shape. */
function roleStatements(role: MemberRole): RoleStatementInput {
  return Object.fromEntries(
    Object.entries(ORG_ROLE_GRANTS[role]).map(([resource, actions]) => [
      resource,
      [...(actions ?? [])],
    ]),
  ) as RoleStatementInput;
}

export const organisationRoles = {
  owner: accessControl.newRole(roleStatements("owner")),
  admin: accessControl.newRole(roleStatements("admin")),
  member: accessControl.newRole(roleStatements("member")),
};

/**
 * Everything that is safe to expose to the browser: provider ids and labels
 * only, never a client secret. Sign-in forms receive this from a server
 * component so the buttons always match the configured environment.
 */
export const enabledSocialProviders = listEnabledProviders(env);

export const auth = betterAuth({
  appName: "webapp-template",
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,

  database: drizzleAdapter(db, {
    provider: "pg",
    schema: adapterSchema,
  }),

  /**
   * Only providers with complete credentials are registered, so an operator
   * who has not configured Apple sees fifteen buttons instead of a crash.
   */
  socialProviders: buildSocialProviders(env),

  account: {
    /**
     * Linking is limited to *trusted* providers: signing in with Google after
     * registering with a password links the account only when Google has
     * verified the same email address. An untrusted provider must never be
     * able to take over an existing account.
     */
    accountLinking: {
      enabled: true,
      trustedProviders: ["google", "github", "gitlab", "microsoft", "apple"],
      allowDifferentEmails: false,
      updateUserInfoOnLink: true,
    },
  },

  emailAndPassword: {
    enabled: true,
    minPasswordLength: 12,
    maxPasswordLength: 128,
    autoSignIn: true,
    /**
     * Verification mail is the email worker's responsibility; leaving this off
     * keeps sign-up usable until that transport is wired up. Flip it to `true`
     * once transactional email is configured.
     */
    requireEmailVerification: false,
    revokeSessionsOnPasswordReset: true,
  },

  session: {
    expiresIn: 60 * 60 * 24 * 30, // 30 days
    updateAge: 60 * 60 * 24, // refresh the expiry once a day
    freshAge: 60 * 60, // re-authenticate for sensitive operations after 1h
    /**
     * The cookie cache keeps `getSession()` off the database for the vast
     * majority of requests while still re-reading the row every five minutes.
     * Server-side revocation therefore takes effect within that window.
     */
    cookieCache: {
      enabled: true,
      maxAge: 60 * 5,
    },
  },

  user: {
    changeEmail: { enabled: true },
    deleteUser: { enabled: true },
  },

  /**
   * CSRF defence: only same-origin and explicitly trusted origins may start an
   * auth flow, so a hostile site cannot silently drive a sign-in.
   */
  trustedOrigins: [env.NEXT_PUBLIC_APP_URL, env.BETTER_AUTH_URL],

  advanced: {
    useSecureCookies: env.NODE_ENV === "production",
    defaultCookieAttributes: {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
    },
    /**
     * IP-derived rate limiting is meaningless behind a proxy unless the
     * forwarded header is trusted; Better Auth reads them only when told to.
     */
    ipAddress: {
      ipAddressHeaders: ["x-forwarded-for", "x-real-ip"],
    },
  },

  rateLimit: {
    enabled: true,
    window: 60,
    max: 100,
    customRules: {
      // Credential stuffing is cheap; make it expensive.
      "/sign-in/email": { window: 60, max: 5 },
      "/sign-up/email": { window: 60, max: 3 },
      "/sign-in/social": { window: 60, max: 20 },
      "/request-password-reset": { window: 300, max: 3 },
      "/send-verification-email": { window: 300, max: 3 },
    },
  },

  plugins: [
    organization({
      ac: accessControl,
      roles: organisationRoles,
      creatorRole: "owner",
      allowUserToCreateOrganization: true,
      organizationLimit: 5,
      invitationExpiresIn: 60 * 60 * 48,
      /**
       * Invitations render in the UI and can be re-sent; delivery is handled by
       * the email worker so this module stays free of a transport dependency.
       */
    }),
  ],
});

export type Auth = typeof auth;

/** The shape returned by `auth.api.getSession()`. */
export type AuthSessionPayload = typeof auth.$Infer.Session;

/** The authenticated user attached to a session. */
export type AuthUser = AuthSessionPayload["user"];

/** The session row (expiry, active organisation, IP, ...). */
export type AuthSession = AuthSessionPayload["session"];

/**
 * Convenience re-exports so callers can guard a handler without importing the
 * whole authorisation module: `import { assertPermission } from "@/server/auth"`.
 */
export {
  AuthorisationError,
  MEMBER_ROLES,
  PERMISSIONS,
  ROLE_RANK,
  assertAnyPermission,
  assertCanAssignRole,
  assertCanManageRole,
  assertMinimumRole,
  assertOrganisationAccess,
  assertPermission,
  canAssignRole,
  canManageRole,
  hasEveryPermission,
  hasOrganisationAccess,
  hasPermission,
  hasSomePermission,
  isAuthorisationError,
  isMemberRole,
  isPermission,
  permissionsForRole,
  roleSatisfies,
  toMemberRole,
} from "./authorisation";

export type {
  MembershipLike,
  Permission,
  Resource,
} from "./authorisation";

export { getProviderDefinition, listEnabledProviders, listProviderStatuses } from "./providers";

export type {
  SocialProviderId,
  SocialProviderStatus,
  SocialProviderSummary,
} from "./providers";

/**
 * Tenant-scoped guards.
 *
 * These are what server actions and route handlers should reach for: each one
 * resolves the caller's membership row before granting anything, so an
 * organisation id taken from the URL is never trusted on its own.
 */
export {
  getCurrentMembership,
  getOrganisationContext,
  requireOrganisationAccess,
  requireRole,
  roleAtLeast,
} from "./organisation-access";

export type {
  AuthorisedContext,
  AuthorisedMembership,
  AuthorisedOrganisation,
  AuthorisedSession,
  AuthorisedUser,
} from "./organisation-access";

/**
 * Client-safe permission helpers, re-exported so server code has a single
 * import site. Browser code should import `@/server/auth/permissions`
 * directly — that module is free of database and `next/headers` imports.
 */
export {
  ROLES,
  atLeast,
  can,
  canAny,
  canEvery,
  permissionsOf,
} from "./permissions";

export type { Role } from "./permissions";
