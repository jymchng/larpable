"use client";

/**
 * The browser-side Better Auth client.
 *
 * Only this module may be imported from client components — `./index` pulls in
 * the database and server-only environment. Everything here talks to the
 * `/api/auth/*` route handler over `fetch`, so no secret ever reaches the
 * browser.
 */

import { createAuthClient } from "better-auth/react";
import { organizationClient } from "better-auth/client/plugins";
import { createAccessControl } from "better-auth/plugins/access";

import {
  ORG_ACCESS_STATEMENTS,
  ORG_ROLE_GRANTS,
  type MemberRole,
} from "./authorisation";

/**
 * The same access-control matrix the server enforces, so UI affordances and API
 * refusals cannot disagree. Hiding a button is a courtesy; the server check is
 * the authorisation.
 */
const accessControl = createAccessControl(ORG_ACCESS_STATEMENTS);

type RoleStatementInput = Parameters<typeof accessControl.newRole>[0];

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

/** Same-origin by default; `NEXT_PUBLIC_APP_URL` only matters for previews. */
const baseURL = process.env.NEXT_PUBLIC_APP_URL;

export const authClient = createAuthClient({
  baseURL,
  plugins: [
    organizationClient({
      ac: accessControl,
      roles: organisationRoles,
    }),
  ],
  fetchOptions: {
    credentials: "include",
    onError(context) {
      // Surface auth failures in the browser console during development; the
      // forms translate `context.error.code` into human copy themselves.
      if (process.env.NODE_ENV !== "production") {
        console.error(`[auth] ${context.response.status} ${context.error.message}`);
      }
    },
  },
});

export const { signIn, signUp, signOut, useSession, getSession } = authClient;

export const { useListOrganizations, useActiveOrganization } = authClient;

/** Server-inferred session shape, so client code never re-declares it. */
export type AuthClientSession = typeof authClient.$Infer.Session;

export interface SignInWithProviderOptions {
  /** Where Better Auth sends the browser back to after the callback. */
  callbackURL?: string;
  /** Where to land if the provider refuses; defaults to the sign-in page. */
  errorCallbackURL?: string;
  /** Ask the provider for extra scopes (e.g. offline access for calendars). */
  scopes?: string[];
}

/**
 * Start a social sign-in. Better Auth sets PKCE + state cookies, so the
 * callback can be trusted to belong to this browser.
 */
export async function signInWithProvider(
  provider: Parameters<typeof authClient.signIn.social>[0]["provider"],
  { callbackURL = "/dashboard", errorCallbackURL = "/sign-in", scopes }: SignInWithProviderOptions = {},
) {
  return authClient.signIn.social({
    provider,
    callbackURL,
    errorCallbackURL,
    ...(scopes ? { scopes } : {}),
  });
}

export async function signInWithEmail(email: string, password: string, callbackURL = "/dashboard") {
  return authClient.signIn.email({ email, password, callbackURL });
}

export interface SignUpWithEmailInput {
  name: string;
  email: string;
  password: string;
  callbackURL?: string;
}

export async function signUpWithEmail({
  name,
  email,
  password,
  callbackURL = "/dashboard",
}: SignUpWithEmailInput) {
  return authClient.signUp.email({ name, email, password, callbackURL });
}

export async function signOutOfAccount() {
  return authClient.signOut();
}

/**
 * Map a Better Auth error into copy that is safe to show a visitor: it never
 * echoes whether an address exists beyond what the provider already leaks.
 */
export function authErrorMessage(error: unknown): string {
  if (!error) return "Something went wrong. Please try again.";

  const message =
    typeof error === "object" && error !== null && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : String(error);

  const normalised = message.toLowerCase();

  if (normalised.includes("invalid password") || normalised.includes("invalid email or password")) {
    return "That email and password combination is not correct.";
  }
  if (normalised.includes("already exists") || normalised.includes("user already")) {
    return "An account with that email already exists. Try signing in instead.";
  }
  if (normalised.includes("password") && normalised.includes("least")) {
    return "Choose a password with at least 12 characters.";
  }
  if (normalised.includes("rate") || normalised.includes("too many")) {
    return "Too many attempts. Please wait a minute and try again.";
  }
  if (normalised.includes("email") && normalised.includes("invalid")) {
    return "Enter a valid email address.";
  }
  if (normalised.includes("network") || normalised.includes("fetch")) {
    return "We could not reach the server. Check your connection and try again.";
  }

  return message || "Something went wrong. Please try again.";
}
