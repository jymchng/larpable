/**
 * Better Auth's catch-all endpoint.
 *
 * Every auth flow the client starts — OAuth callbacks, credential sign-in,
 * session refresh, organisation invites — lands here, which is also why this
 * route must never be cached: the response sets and rotates cookies.
 */

import { toNextJsHandler } from "better-auth/next-js";

import { auth } from "@/server/auth";

export const { GET, POST } = toNextJsHandler(auth);

/** Better Auth needs Node APIs (crypto for OAuth state, DB driver). */
export const runtime = "nodejs";

export const dynamic = "force-dynamic";
