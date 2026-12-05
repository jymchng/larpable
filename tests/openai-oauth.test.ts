/**
 * The pure half of the OpenAI account feature: URLs, claims, sessions, the refresh taxonomy, and
 * the pending-login record.
 *
 * Nothing here opens a socket or a storage, which is the point — these are the rules a reviewer
 * should be able to check against `docs/openai-oauth.md` without running a sign-in. The values
 * asserted (the client id, the redirect URI, the claim names, the error codes) were measured on
 * 2026-12-05 and are quoted in that document with how they were obtained; a test failing here
 * means the code drifted from the measurement, and the document is what decides which is right.
 */

import { describe, expect, it } from "vitest";

import {
  OPENAI_AUTHORIZE_URL,
  OPENAI_CALLBACK_PORT,
  OPENAI_CLIENT_ID,
  OPENAI_CODEX_RESPONSES_PATH,
  OPENAI_REDIRECT_URI,
  OPENAI_SCOPE,
  OPENAI_TOKEN_PROXY_PATH,
  PENDING_LOGIN_TTL_MS,
  REFRESH_SKEW_MS,
  accountProblem,
  authClaim,
  buildAuthorizationRequest,
  codeExchangeBody,
  decodeJwtClaims,
  errorCodeOf,
  interpretCodeExchange,
  interpretRefresh,
  isDeadRefreshCode,
  needsRefresh,
  parseCallback,
  parsePendingLogin,
  redactToken,
  refreshBody,
  serializePendingLogin,
  sessionFromTokenResponse,
  type OpenAISession,
} from "../src/llm/openai-oauth";

/** A deterministic random source, so a verifier and a `state` are reproducible. */
function fixedRandom(fill: number) {
  return (array: Uint8Array): Uint8Array => {
    array.fill(fill);
    return array;
  };
}

/** A JWT whose payload is the given object. Signature is junk: nothing here verifies it. */
function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown): string =>
    btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode(payload)}.signature`;
}

const ID_TOKEN = jwt({
  email: "person@example.test",
  "https://api.openai.com/auth": {
    chatgpt_account_id: "809396a4-256d-49cf-bfc6-027991711d7a",
    chatgpt_plan_type: "plus",
  },
});

function session(overrides: Partial<OpenAISession> = {}): OpenAISession {
  return {
    accessToken: "access-token-value",
    refreshToken: "rt.1.refresh",
    idToken: ID_TOKEN,
    expiresAt: 10_000_000,
    accountId: "809396a4-256d-49cf-bfc6-027991711d7a",
    email: "person@example.test",
    planType: "plus",
    ...overrides,
  };
}

describe("the authorization request", () => {
  it("asks the Codex client for the only redirect URI the endpoint accepts", () => {
    // Measured: twelve other URIs answered 400 invalid_authorize_request. The port is the
    // registration, not a preference, so it is a constant and not an option.
    expect(OPENAI_REDIRECT_URI).toBe(`http://localhost:${String(OPENAI_CALLBACK_PORT)}/auth/callback`);
    expect(OPENAI_CLIENT_ID).toBe("app_EMoamEEZ73f0CkXaXp7hrann");
  });

  it("sends exactly the parameters the endpoint accepted, and no others", async () => {
    const request = await buildAuthorizationRequest({ random: fixedRandom(7) });
    const url = new URL(request.url);

    expect(url.origin + url.pathname).toBe(OPENAI_AUTHORIZE_URL);
    expect([...url.searchParams.keys()].sort()).toEqual(
      ["client_id", "code_challenge", "code_challenge_method", "redirect_uri", "response_type", "scope", "state"].sort(),
    );
    // The two params the CLI sends but this endpoint rejected when probed are absent, and that
    // is a decision with a measurement behind it rather than an omission.
    expect(url.searchParams.has("codex_cli_simplified_flow")).toBe(false);
    expect(url.searchParams.has("id_token_add_organizations")).toBe(false);
  });

  it("uses S256 and the full scope, including offline_access", async () => {
    const url = new URL((await buildAuthorizationRequest({ random: fixedRandom(1) })).url);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("response_type")).toBe("code");
    // Without `offline_access` there is no refresh token, so the session dies with the access
    // token — a defect that only shows up ten days later.
    expect(url.searchParams.get("scope")).toBe(OPENAI_SCOPE);
    expect(OPENAI_SCOPE).toContain("offline_access");
  });

  it("generates a fresh verifier and state on every attempt", async () => {
    // Same random source, different attempt: a *reused* verifier is the stale-slot bug, so the
    // property under test is that the function does not cache.
    const first = await buildAuthorizationRequest({ random: fixedRandom(7) });
    const second = await buildAuthorizationRequest({ random: fixedRandom(7) });
    expect(first.codeVerifier).toBe(second.codeVerifier); // same entropy in, same out
    const third = await buildAuthorizationRequest({ random: fixedRandom(8) });
    expect(third.codeVerifier).not.toBe(first.codeVerifier);
    expect(third.state).not.toBe(first.state);
  });

  it("binds the challenge to the verifier: a different verifier gives a different challenge", async () => {
    const first = await buildAuthorizationRequest({ random: fixedRandom(3) });
    const second = await buildAuthorizationRequest({ random: fixedRandom(4) });
    const challengeOf = (url: string): string => new URL(url).searchParams.get("code_challenge") ?? "";
    expect(challengeOf(first.url)).not.toBe(challengeOf(second.url));
  });

  it("posts a form body for the exchange and the refresh", () => {
    const exchange = codeExchangeBody("the-code", "a".repeat(43));
    expect(exchange.get("grant_type")).toBe("authorization_code");
    expect(exchange.get("code")).toBe("the-code");
    expect(exchange.get("code_verifier")).toBe("a".repeat(43));
    expect(exchange.get("redirect_uri")).toBe(OPENAI_REDIRECT_URI);
    expect(exchange.get("client_id")).toBe(OPENAI_CLIENT_ID);

    const refresh = refreshBody("rt.1.value");
    expect(refresh.get("grant_type")).toBe("refresh_token");
    expect(refresh.get("refresh_token")).toBe("rt.1.value");
    // No code or verifier: a refresh is not re-authorization.
    expect(refresh.has("code")).toBe(false);
  });

  it("routes the exchange through the app's own origin", () => {
    // Same path in dev and in production, because a deployment cannot call chatgpt.com
    // directly (measured: `400 Disallowed CORS origin`).
    expect(OPENAI_TOKEN_PROXY_PATH).toBe("/api/openai-codex/oauth/token");
    expect(OPENAI_CODEX_RESPONSES_PATH).toBe("/api/openai-codex/responses");
  });
});

describe("JWT claims", () => {
  it("reads the ChatGPT account from the namespaced claim, not the top level", () => {
    // The account id is in `https://api.openai.com/auth`, and inference needs it as its own
    // header — a top-level read would find nothing and fail at the first request.
    expect(authClaim(ID_TOKEN).chatgpt_account_id).toBe("809396a4-256d-49cf-bfc6-027991711d7a");
    expect(authClaim(ID_TOKEN).chatgpt_plan_type).toBe("plus");
    expect(decodeJwtClaims(ID_TOKEN)?.email).toBe("person@example.test");
  });

  it("returns null rather than throwing for a malformed token", () => {
    // A proxy's HTML error page can end up where a token should be.
    for (const broken of ["", "not-a-jwt", "a.b", "a.!!!.c", `${"x".repeat(10)}.${"y".repeat(10)}`]) {
      expect(() => decodeJwtClaims(broken)).not.toThrow();
      expect(decodeJwtClaims(broken)).toBeNull();
    }
    expect(authClaim("totally-invalid")).toEqual({});
  });
});

describe("a session from a token response", () => {
  it("takes the account id, email and plan from the id_token, and the expiry from expires_in", () => {
    const parsed = sessionFromTokenResponse(
      { access_token: "at", id_token: ID_TOKEN, refresh_token: "rt.1.x", expires_in: 600 },
      1_000,
    );
    expect(parsed.accountId).toBe("809396a4-256d-49cf-bfc6-027991711d7a");
    expect(parsed.email).toBe("person@example.test");
    expect(parsed.planType).toBe("plus");
    expect(parsed.expiresAt).toBe(1_000 + 600_000);
  });

  it("refuses a response with no account id, because inference cannot be attempted", () => {
    const noAccount = jwt({ email: "x@example.test", "https://api.openai.com/auth": {} });
    expect(() => sessionFromTokenResponse({ access_token: "at", id_token: noAccount })).toThrow(/chatgpt_account_id/);
  });

  it("refuses a response with no access or id token", () => {
    expect(() => sessionFromTokenResponse({ access_token: "at" })).toThrow(/id token/);
    expect(() => sessionFromTokenResponse({ id_token: ID_TOKEN })).toThrow(/access token/);
  });

  it("does not trust a missing or absurd expires_in", () => {
    const parsed = sessionFromTokenResponse({ access_token: "at", id_token: ID_TOKEN }, 0);
    expect(parsed.expiresAt).toBe(600_000);
    const absurd = sessionFromTokenResponse({ access_token: "at", id_token: ID_TOKEN, expires_in: -5 }, 0);
    expect(absurd.expiresAt).toBe(600_000);
  });
});

describe("refresh timing", () => {
  it("refreshes a minute before expiry, not after", () => {
    const expiring = session({ expiresAt: 100_000 });
    expect(needsRefresh(expiring, 100_000 - REFRESH_SKEW_MS)).toBe(true);
    expect(needsRefresh(expiring, 100_000 - REFRESH_SKEW_MS - 1)).toBe(false);
    // A slow request must not start on a token that dies in flight.
    expect(needsRefresh(expiring, 99_999)).toBe(true);
  });
});

describe("the refresh taxonomy", () => {
  it("keeps the refresh token when the response omits a new one", () => {
    const outcome = interpretRefresh({
      status: 200,
      previous: session({ refreshToken: "rt.1.old" }),
      body: { access_token: "new-at", id_token: ID_TOKEN, expires_in: 600 },
    });
    expect(outcome.kind).toBe("refreshed");
    if (outcome.kind !== "refreshed") return;
    expect(outcome.session.accessToken).toBe("new-at");
    // A provider that rotates only the access token must not leave the session unable to renew.
    expect(outcome.session.refreshToken).toBe("rt.1.old");
  });

  it("ends the session when the refreshed token belongs to a different account", () => {
    // The worst possible outcome silently: inference billed to somebody else's subscription.
    const other = jwt({
      "https://api.openai.com/auth": { chatgpt_account_id: "a-different-account", chatgpt_plan_type: "pro" },
    });
    const outcome = interpretRefresh({
      status: 200,
      previous: session(),
      body: { access_token: "at2", id_token: other, refresh_token: "rt.2" },
    });
    expect(outcome.kind).toBe("reauthenticate");
    if (outcome.kind !== "reauthenticate") return;
    expect(outcome.reason).toMatch(/different account/);
  });

  it("treats a dead refresh token as a sign-in, and a server problem as a retry", () => {
    const codes = ["invalid_refresh_token_encoding", "refresh_token_expired", "refresh_token_reused", "refresh_token_invalidated"];
    for (const code of codes) {
      const outcome = interpretRefresh({
        status: 400,
        previous: session(),
        body: { error: { message: "Invalid refresh token.", type: "invalid_request_error", code } },
      });
      expect(outcome.kind, code).toBe("reauthenticate");
    }
    // A dropped packet, a 502 from a proxy, or an HTML page must not throw away a working
    // session: signing in again is the user's cost, and it must be paid only when necessary.
    expect(interpretRefresh({ status: 502, previous: session(), body: null }).kind).toBe("retry");
    expect(interpretRefresh({ status: 500, previous: session(), body: {} }).kind).toBe("retry");
    expect(
      interpretRefresh({ status: 400, previous: session(), body: { error: { message: "rate limited", code: "rate_limit_exceeded" } } }).kind,
    ).toBe("retry");
  });

  it("reads the code from either nesting the endpoint uses", () => {
    expect(errorCodeOf({ error: { code: "refresh_token_expired" } })).toBe("refresh_token_expired");
    expect(errorCodeOf({ error_code: "refresh_token_expired" })).toBe("refresh_token_expired");
    // A bare `error` string is a type, and is what the endpoint sends when it has nothing more
    // specific. It is returned rather than dropped — `invalid_grant` lives there — but it is not
    // in the dead-token list, so it keeps the session.
    expect(errorCodeOf({ error: "invalid_request_error" })).toBe("invalid_request_error");
    expect(isDeadRefreshCode(errorCodeOf({ error: "invalid_request_error" }))).toBe(false);
    expect(isDeadRefreshCode(errorCodeOf({ error: "invalid_grant" }))).toBe(true);
    expect(errorCodeOf(null)).toBe("");
  });

  it("reports a failed exchange as a sentence, not a status code", () => {
    const verdict = interpretCodeExchange(400, {
      error: { message: "Could not validate your token. Please try signing in again.", code: "token_expired" },
    });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.message).toContain("Could not validate your token");
    expect(interpretCodeExchange(200, {}).ok).toBe(true);
  });
});

describe("the pending sign-in", () => {
  const pending = { state: "state-value", codeVerifier: "a".repeat(43), redirectUri: OPENAI_REDIRECT_URI, expiresAt: 5_000 };

  it("round-trips a usable slot", () => {
    expect(parsePendingLogin(serializePendingLogin(pending), 1_000)).toEqual(pending);
  });

  it("refuses an expired slot so the next attempt generates a fresh verifier", () => {
    // This is the mechanism that prevents a cancelled flow's verifier being reused.
    expect(parsePendingLogin(serializePendingLogin(pending), 5_000)).toBeNull();
  });

  it("refuses a slot without a verifier of the RFC's shape", () => {
    for (const verifier of ["", "short", "x".repeat(42), "x".repeat(129), "has spaces in it".padEnd(43, "x")]) {
      const raw = JSON.stringify({ ...pending, codeVerifier: verifier });
      expect(parsePendingLogin(raw, 1_000), verifier).toBeNull();
    }
    for (const raw of [null, "", "{", "[]", JSON.stringify({ state: "" })]) {
      expect(parsePendingLogin(raw, 1_000)).toBeNull();
    }
  });

  it("expires a slot after the declared window", () => {
    expect(PENDING_LOGIN_TTL_MS).toBeGreaterThan(60_000);
  });
});

describe("a callback", () => {
  it("parses the query string the helper redirects with", () => {
    const parsed = parseCallback("http://localhost:1455/auth/callback?code=abc&state=xyz");
    expect(parsed).toMatchObject({ state: "xyz", code: "abc" });
  });

  it("parses the helper's JSON answer, including an error", () => {
    expect(parseCallback({ state: "s", code: "c" })).toMatchObject({ state: "s", code: "c" });
    const failed = parseCallback({ state: "s", error: "access_denied", error_description: "You cancelled." });
    expect(failed?.error).toBe("access_denied");
    expect(failed?.errorDescription).toBe("You cancelled.");
  });

  it("refuses a callback with no state, which cannot be tied to a sign-in", () => {
    expect(parseCallback("http://localhost:1455/auth/callback?code=abc")).toBeNull();
    expect(parseCallback({ code: "abc" })).toBeNull();
    expect(parseCallback(null)).toBeNull();
    expect(parseCallback(42)).toBeNull();
  });

  it("bounds a field so a hostile URL cannot become a large string", () => {
    const parsed = parseCallback(`http://localhost:1455/auth/callback?state=xyz&code=${"c".repeat(50_000)}`);
    expect(parsed?.code?.length).toBeLessThanOrEqual(4096);
  });
});

describe("what the panel may show", () => {
  it("never shows a whole token", () => {
    const token = "eyJhbGciOiJSUzI1NiIsImtpZCI6ImtleSJ9.payload.signature";
    const shown = redactToken(token);
    expect(shown).not.toContain("payload");
    expect(shown.length).toBeLessThan(token.length);
    expect(redactToken("short")).toBe("…");
    expect(redactToken("")).toBe("");
  });

  it("names the way out when there is no session, and says nothing when there is one", () => {
    expect(accountProblem(null)).toMatch(/Sign in with your ChatGPT account/);
    expect(accountProblem(null)).toMatch(/Default/);
    expect(accountProblem(session())).toBeNull();
    expect(accountProblem(session({ accountId: "" }))).toMatch(/no account id/);
  });
});
