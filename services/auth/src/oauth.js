/**
 * OAuth, parameterised by provider.
 *
 * Google is the only provider configured today. GitHub and a password flow are planned, and the
 * shape below is what makes them additions rather than a rewrite: everything provider-specific
 * is a small descriptor (the two endpoint URLs, the scope, and how to turn the profile response
 * into `{ subject, email, emailVerified, name, picture }`), and everything hard — the `state`
 * round trip, the code exchange, the session mint — is shared and already tested.
 *
 * WHAT IS DELIBERATELY STRICT
 * ---------------------------
 * 1. **`state` is a database row, consumed by a conditional update.** Not a signed cookie or a
 *    JWT: a cookie can be planted by the attacker's own browser, and the point of `state` is to
 *    prove the callback belongs to a login *this* browser started. The row is single-use, so a
 *    replayed callback finds nothing.
 * 2. **`email_verified` must be true.** Google returns `email_verified: false` for some
 *    account types; an unverified address is not evidence of anything, and treating it as
 *    identity is how "sign in as someone else" bugs happen.
 * 3. **The token exchange happens server-to-server** with the client secret, and the id_token is
 *    not trusted until its `iss` and `aud` are checked.
 * 4. **The profile comes from the userinfo endpoint**, called with the access token, rather than
 *    parsed out of the id_token in the browser-facing path. Slower by one request; there is no
 *    unsigned claim anywhere in the flow to get wrong.
 */

import { randomBytes } from "node:crypto";

/** Where each provider sends us, and how to read its answer. */
export const PROVIDERS = {
  google: {
    label: "Google",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    userinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
    scope: "openid email profile",
    /** Extra parameters Google needs; `access_type=online` so no refresh token is issued. */
    authorizeParams: { access_type: "online", prompt: "select_account" },
    /**
     * @param {Record<string, unknown>} profile
     * @returns {{ subject: string, email: string, emailVerified: boolean, name: string | null, picture: string | null }}
     */
    identity(profile) {
      const email = typeof profile.email === "string" ? profile.email : "";
      return {
        subject: typeof profile.sub === "string" ? profile.sub : "",
        email,
        // Google sends a real boolean for this field. Anything other than `true` is "no":
        // `"true"`, `1`, absent, or null must all fail closed.
        emailVerified: profile.email_verified === true,
        name: typeof profile.name === "string" ? profile.name : null,
        picture: typeof profile.picture === "string" ? profile.picture : null,
      };
    },
  },
};

/** 24 bytes: 32 base64url characters. Guessing one is not a threat model; replay is. */
export function mintState() {
  return randomBytes(24).toString("base64url");
}

/** The one-time code the callback hands to the app. Short, single use, 60 s. */
export function mintCode() {
  return randomBytes(24).toString("base64url");
}

/**
 * The provider's authorization URL.
 *
 * @param {{ clientId: string, redirectUri: string }} options
 * @param {keyof typeof PROVIDERS} provider
 * @param {string} state
 * @returns {string}
 */
export function authorizeUrl({ clientId, redirectUri }, provider, state) {
  const descriptor = PROVIDERS[provider];
  if (descriptor === undefined) throw new Error(`Unknown provider ${provider}`);
  const url = new URL(descriptor.authorizeUrl);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", descriptor.scope);
  url.searchParams.set("state", state);
  for (const [name, value] of Object.entries(descriptor.authorizeParams)) {
    url.searchParams.set(name, value);
  }
  return url.toString();
}

/**
 * Exchange an authorization code for an access token, server to server.
 *
 * @param {typeof PROVIDERS[keyof typeof PROVIDERS]} descriptor
 * @param {{ clientId: string, clientSecret: string, redirectUri: string, code: string }} options
 * @param {typeof fetch} [fetchImpl] injectable so a test can observe the request
 * @returns {Promise<{ accessToken: string, idToken: string | null }>}
 */
export async function exchangeCode(descriptor, { clientId, clientSecret, redirectUri, code }, fetchImpl = fetch) {
  const response = await fetchImpl(descriptor.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || body === null || typeof body.access_token !== "string") {
    // The provider's own error is useful to an operator and must not reach the browser: it can
    // echo the redirect URI and, on some providers, part of the client secret.
    const reason = body && typeof body.error === "string" ? body.error : `HTTP ${response.status}`;
    throw new Error(`token exchange failed: ${reason}`);
  }
  return {
    accessToken: body.access_token,
    idToken: typeof body.id_token === "string" ? body.id_token : null,
  };
}

/**
 * Decode a JWT's payload *without verifying it*, for the `aud`/`iss` cross-check only.
 *
 * This is not a substitute for verification and must never be the source of identity — the
 * identity below comes from the userinfo endpoint over TLS with the access token. It exists
 * because the code was issued for one client and reading `aud` is how we notice a token minted
 * for another. Signature verification is omitted knowingly: we did not sign it, we cannot
 * usefully verify it without fetching Google's JWKS, and we do not rely on it.
 *
 * @param {string} token
 * @returns {Record<string, unknown> | null}
 */
export function decodeJwtPayload(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const parsed = JSON.parse(payload);
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Check the id_token was minted for us by the provider and has not expired.
 *
 * @param {Record<string, unknown> | null} claims
 * @param {{ clientId: string, issuer: string }} expected
 * @returns {string | null} why it is unacceptable, or null when it is fine
 */
export function idTokenProblem(claims, { clientId, issuer }) {
  if (claims === null) return "id_token is not a JWT";
  if (claims.iss !== issuer) return `id_token issuer is ${String(claims.iss)}, expected ${issuer}`;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(clientId)) return "id_token was issued for another client";
  if (typeof claims.exp === "number" && claims.exp * 1000 < Date.now()) return "id_token has expired";
  return null;
}

/** Google's issuer. A constant, so a config mistake cannot widen it. */
export const GOOGLE_ISSUER = "https://accounts.google.com";

/**
 * Fetch the signed-in user's profile with the access token.
 *
 * @param {typeof PROVIDERS[keyof typeof PROVIDERS]} descriptor
 * @param {string} accessToken
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<Record<string, unknown>>}
 */
export async function fetchProfile(descriptor, accessToken, fetchImpl = fetch) {
  const response = await fetchImpl(descriptor.userinfoUrl, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
  });
  if (!response.ok) throw new Error(`userinfo failed: HTTP ${response.status}`);
  const body = await response.json();
  if (typeof body !== "object" || body === null) throw new Error("userinfo returned no object");
  return body;
}
