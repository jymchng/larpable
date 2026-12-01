/**
 * Request-scoped session helpers for server components, server actions and
 * route handlers.
 *
 * Every helper here reads the *cookie* through `next/headers`, so it is tied to
 * the incoming request and can never be imported by a client component. All of
 * them are thin wrappers over `auth.api.getSession()`: no session data is ever
 * trusted from a request body, a query string or an action argument.
 */

import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import type { SessionUser } from "@/types";

import { auth, type AuthSession, type AuthSessionPayload, type AuthUser } from "./index";

/** Where unauthenticated visitors are sent. */
export const SIGN_IN_PATH = "/sign-in";

/** Query parameter used to return the visitor to the page they wanted. */
export const NEXT_PARAM = "next";

/** Better Auth's `session.freshAge`, in seconds. */
export const FRESH_SESSION_AGE_SECONDS = 60 * 60;

export interface RequireSessionOptions {
  /** Page to return to after a successful sign-in. */
  returnTo?: string;
  /** Override the redirect target (defaults to `SIGN_IN_PATH`). */
  redirectTo?: string;
}

/**
 * Build a sign-in URL that preserves the original destination.
 *
 * Only same-origin, absolute *paths* are accepted — `//evil.example` and
 * `https://evil.example` are dropped so the parameter cannot be used as an open
 * redirect after login.
 */
export function buildSignInUrl(
  returnTo?: string | null,
  redirectTo: string = SIGN_IN_PATH,
): string {
  if (!returnTo || !isSafeReturnPath(returnTo)) return redirectTo;
  const separator = redirectTo.includes("?") ? "&" : "?";
  return `${redirectTo}${separator}${NEXT_PARAM}=${encodeURIComponent(returnTo)}`;
}

/** True for `"/dashboard"`, false for `"//host"`, `"/\\host"` or absolute URLs. */
export function isSafeReturnPath(path: string): boolean {
  if (!path.startsWith("/")) return false;
  if (path.startsWith("//")) return false;
  // `/\host` and `/%5C%5Chost` are treated as protocol-relative by browsers.
  if (path.startsWith("/\\")) return false;
  return true;
}

/**
 * The raw session payload (`{ session, user }`) or `null`.
 *
 * Wrapped in React's `cache` so several components in one render share a single
 * lookup instead of hitting the database once per component.
 */
export const getSession = cache(
  async (): Promise<AuthSessionPayload | null> => {
    const requestHeaders = await headers();
    const session = await auth.api.getSession({ headers: requestHeaders });
    return session ?? null;
  },
);

/**
 * Session lookup for code that already holds the request headers — route
 * handlers and `toNextJsHandler` wrappers. Not memoised, because the caller
 * owns the lifetime of those headers.
 */
export async function getSessionFromHeaders(
  requestHeaders: Headers,
): Promise<AuthSessionPayload | null> {
  const session = await auth.api.getSession({ headers: requestHeaders });
  return session ?? null;
}

export function getSessionUser(
  session: AuthSessionPayload | null,
): AuthUser | null {
  return session?.user ?? null;
}

export function getSessionRecord(
  session: AuthSessionPayload | null,
): AuthSession | null {
  return session?.session ?? null;
}

/** The signed-in user, or `null`. */
export async function getCurrentUser(): Promise<AuthUser | null> {
  const session = await getSession();
  return session?.user ?? null;
}

/** A minimal, serialisable view of the user for client components. */
export async function getCurrentSessionUser(): Promise<SessionUser | null> {
  const user = await getCurrentUser();
  if (!user) return null;

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    image: user.image ?? null,
  };
}

export async function isAuthenticated(): Promise<boolean> {
  return (await getSession()) !== null;
}

/**
 * True when the session was created recently enough for sensitive operations
 * (changing email, deleting the account, rotating API keys). Mirrors Better
 * Auth's `freshAge` window of one hour.
 */
export async function isSessionFresh(freshAgeSeconds = FRESH_SESSION_AGE_SECONDS): Promise<boolean> {
  const session = await getSession();
  if (!session) return false;

  const createdAt = new Date(session.session.createdAt).getTime();
  if (Number.isNaN(createdAt)) return false;

  return Date.now() - createdAt < freshAgeSeconds * 1000;
}

/**
 * Redirect to sign-in (preserving the destination) unless the visitor is
 * authenticated. Returns the session so callers can keep using it.
 */
export async function requireSession(
  options: RequireSessionOptions = {},
): Promise<AuthSessionPayload> {
  const session = await getSession();
  if (session) return session;

  redirect(buildSignInUrl(options.returnTo, options.redirectTo ?? SIGN_IN_PATH));
}

/** Like `requireSession`, but for API routes: no redirect, throws instead. */
export class UnauthenticatedError extends Error {
  readonly status = 401 as const;
  readonly code = "UNAUTHENTICATED" as const;

  constructor(message = "Authentication is required.") {
    super(message);
    this.name = "UnauthenticatedError";
  }
}

export async function requireSessionOrThrow(): Promise<AuthSessionPayload> {
  const session = await getSession();
  if (!session) throw new UnauthenticatedError();
  return session;
}

/**
 * The organisation the session is scoped to, if any.
 *
 * Better Auth's organisation plugin stores this on the session row, so it is
 * read defensively: a session created before the plugin was enabled has no such
 * column and must not crash an otherwise valid request.
 */
export function getActiveOrganisationId(
  session: AuthSessionPayload | null,
): string | null {
  const value = (session?.session as { activeOrganizationId?: string | null } | undefined)
    ?.activeOrganizationId;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Convenience wrapper that reads the cookie itself. */
export async function getCurrentOrganisationId(): Promise<string | null> {
  return getActiveOrganisationId(await getSession());
}

/** Redirect to the organogram picker when no organisation is active. */
export async function requireOrganisationId(
  options: RequireSessionOptions & { selectOrganisationTo?: string } = {},
): Promise<{ session: AuthSessionPayload; organisationId: string }> {
  const session = await requireSession(options);
  const organisationId = getActiveOrganisationId(session);

  if (!organisationId) {
    redirect(
      buildSignInUrl(
        options.returnTo,
        options.selectOrganisationTo ?? "/organisations",
      ),
    );
  }

  return { session, organisationId };
}

/** One call for components that need the user, session and tenant together. */
export async function getSessionContext(): Promise<{
  session: AuthSessionPayload;
  user: AuthUser;
  organisationId: string | null;
} | null> {
  const session = await getSession();
  if (!session) return null;

  return {
    session,
    user: session.user,
    organisationId: getActiveOrganisationId(session),
  };
}

/**
 * Server-side sign-out: revokes the current session row, then clears the cookie
 * through Better Auth's response headers before redirecting home.
 */
export async function signOut(options: { redirectTo?: string } = {}): Promise<void> {
  const requestHeaders = await headers();

  await auth.api.signOut({ headers: requestHeaders });

  redirect(options.redirectTo ?? "/");
}
