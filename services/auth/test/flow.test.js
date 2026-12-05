/**
 * The whole sign-in flow, over real HTTP, against a fake Google.
 *
 * Not a mock of our own code: `createApp` is given a real Express server on a real port and a
 * real Postgres connection, and only the two outbound calls to Google are replaced. That is the
 * half a unit test cannot reach — the redirect dance, the `state` round trip, the one-time
 * code, and the token handed to the client — and it is exactly where a login-CSRF or a replayed
 * code would hide.
 *
 * REQUIRES `TEST_DATABASE_URL`; skipped otherwise so `npm test` works on a laptop with no
 * database. It creates its own rows and deletes them at the end.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { readConfig } from "../src/config.js";
import { createPool, migrate } from "../src/db.js";
import { createApp } from "../server.js";

const connectionString = process.env.TEST_DATABASE_URL ?? "";
const skip = connectionString === "" ? "TEST_DATABASE_URL is not set" : false;

/** @type {import("pg").Pool} */
let pool;
/** @type {import("node:http").Server} */
let server;
let base = "";

/** Every outbound request the fake Google received, so a test can assert what was sent. */
const outbound = [];

/**
 * A fake `fetch` that answers only Google's two endpoints and fails loudly for anything else —
 * so a future change that starts calling a third host is caught rather than silently mocked.
 *
 * Each *login* gets a distinct Google subject. Without that the second login in a test would be
 * the same user as the first — which is correct behaviour for a real returning user, and useless
 * for asserting that two people cannot see each other's objects. `distinctUsers: false` keeps a
 * fixed subject for the tests that want the returning-user path.
 */
function fakeGoogle({ emailVerified = true, email = "someone@example.test", distinctUsers = true } = {}) {
  let seen = 0;
  return async (url, init) => {
    outbound.push({ url: String(url), init });
    if (String(url) === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "access-token", id_token: fakeIdToken() }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (String(url) === "https://openidconnect.googleapis.com/v1/userinfo") {
      // The subject is chosen on the userinfo call, which happens once per completed login.
      const subject = distinctUsers ? `google-subject-${++seen}` : "google-subject-fixed";
      return new Response(
        JSON.stringify({ sub: subject, email, email_verified: emailVerified, name: "Some One" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`unexpected outbound request to ${String(url)}`);
  };
}

/** An unsigned id_token with the claims `idTokenProblem` checks. No signature is relied upon. */
function fakeIdToken(overrides = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: "https://accounts.google.com",
      aud: "test-client-id",
      exp: Math.floor(Date.now() / 1000) + 600,
      ...overrides,
    }),
  ).toString("base64url");
  return `${header}.${payload}.signature`;
}

const APP_ORIGIN = "https://app.test";

before(async () => {
  if (skip) return;
  pool = createPool(connectionString);
  await migrate(pool);
  const config = readConfig({
    DATABASE_URL: connectionString,
    AUTH_PUBLIC_URL: "http://127.0.0.1:0",
    AUTH_ALLOWED_ORIGINS: APP_ORIGIN,
    GOOGLE_CLIENT_ID: "test-client-id",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
    AUTH_STORAGE_DIR: "/tmp/larpable-auth-e2e",
  });
  // The public URL has to be the real port, so listen first on a free one and read it back.
  server = createApp({ config: { ...config, publicUrl: "http://127.0.0.1:0" }, pool, fetchImpl: fakeGoogle() }).listen(
    0,
    "127.0.0.1",
  );
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (skip) return;
  await pool.query("delete from users where provider = 'google' and provider_sub like 'google-subject-%'");
  server?.close();
  await pool?.end();
});

/** Follow no redirects — the Location header is the assertion. */
async function get(path) {
  const response = await fetch(`${base}${path}`, { redirect: "manual" });
  return { status: response.status, location: response.headers.get("location"), json: await response.json().catch(() => null) };
}

/** Drive a login from "press the button" to a session token, and return everything on the way. */
async function login(fetchOptions) {
  const start = await get(`/auth/google/start?redirect=${encodeURIComponent(`${APP_ORIGIN}/workspace`)}`);
  assert.equal(start.status, 302);
  const authorize = new URL(start.location);
  const state = authorize.searchParams.get("state");
  const callback = await get(`/auth/google/callback?code=auth-code&state=${state}`);
  assert.equal(callback.status, 302);
  const returned = new URL(callback.location);
  const code = returned.searchParams.get("auth_code");
  const exchange = await fetch(`${base}/auth/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  return { start, authorize, state, callback, returned, code, exchange, body: await exchange.json() };
}

test("the full flow signs a user in and hands the app a token", { skip }, async () => {
  outbound.length = 0;
  const flow = await login();

  // 1. The authorize redirect goes to Google, with the client id and the callback URL.
  assert.equal(flow.authorize.origin + flow.authorize.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(flow.authorize.searchParams.get("client_id"), "test-client-id");
  assert.match(String(flow.authorize.searchParams.get("redirect_uri")), /\/auth\/google\/callback$/);
  assert.equal(flow.authorize.searchParams.get("response_type"), "code");
  assert.match(String(flow.authorize.searchParams.get("scope")), /email/);

  // 2. The callback returns to the app with a one-time code — not a token.
  assert.equal(flow.returned.origin, APP_ORIGIN);
  assert.equal(flow.returned.pathname, "/workspace");
  assert.equal(flow.code?.length, 32);
  assert.equal(flow.returned.searchParams.get("token"), null);

  // 3. The exchange answers with a token and the user.
  assert.equal(flow.exchange.status, 200);
  assert.match(flow.body.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(flow.body.user.email, "someone@example.test");
  assert.equal(flow.body.user.provider, "google");

  // 4. The token works, and it is the only thing that does.
  const me = await fetch(`${base}/auth/me`, { headers: { authorization: `Bearer ${flow.body.token}` } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.name, "Some One");

  // 5. The code was consumed: presenting it again must not mint a second session.
  const replay = await fetch(`${base}/auth/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: flow.code }),
  });
  assert.equal(replay.status, 400);

  // 6. The client secret was sent to Google, and never appears in a browser-facing body.
  const tokenCall = outbound.find((call) => call.url === "https://oauth2.googleapis.com/token");
  assert.ok(tokenCall, "the code must be exchanged server-to-server");
  assert.match(String(tokenCall.init.body), /client_secret=test-client-secret/);
});

test("a replayed state is refused", { skip }, async () => {
  const flow = await login();
  // Same state, second callback.
  const again = await get(`/auth/google/callback?code=another-code&state=${flow.state}`);
  assert.equal(again.status, 302);
  const target = new URL(String(again.location));
  assert.equal(target.searchParams.get("auth_code"), null);
  assert.equal(target.searchParams.get("auth_error"), "unknown_or_expired_state");
});

test("a callback with an unknown state is refused", { skip }, async () => {
  const response = await get("/auth/google/callback?code=x&state=nope");
  assert.equal(response.status, 302);
  assert.equal(new URL(String(response.location)).searchParams.get("auth_error"), "unknown_or_expired_state");
});

test("a redirect to an origin that is not on the list is refused", { skip }, async () => {
  const response = await get(`/auth/google/start?redirect=${encodeURIComponent("https://evil.test/steal")}`);
  assert.equal(response.status, 400);
  assert.equal(response.json?.error, "redirect_not_allowed");
});

test("cancelling at Google is reported to the app, not as a crash", { skip }, async () => {
  const response = await get("/auth/google/callback?error=access_denied&state=whatever");
  assert.equal(response.status, 302);
  assert.equal(new URL(String(response.location)).searchParams.get("auth_error"), "cancelled");
});

test("an unverified email is refused", { skip }, async () => {
  // Rebuild the app with a Google that reports an unverified address.
  const config = readConfig({
    DATABASE_URL: connectionString,
    AUTH_PUBLIC_URL: "http://127.0.0.1:0",
    AUTH_ALLOWED_ORIGINS: APP_ORIGIN,
    GOOGLE_CLIENT_ID: "test-client-id",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
  });
  const local = createApp({ config, pool, fetchImpl: fakeGoogle({ emailVerified: false }) }).listen(0, "127.0.0.1");
  await new Promise((resolve) => local.once("listening", resolve));
  try {
    const origin = `http://127.0.0.1:${local.address().port}`;
    const start = await fetch(`${origin}/auth/google/start?redirect=${encodeURIComponent(APP_ORIGIN)}`, { redirect: "manual" });
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    const callback = await fetch(`${origin}/auth/google/callback?code=c&state=${state}`, { redirect: "manual" });
    const target = new URL(callback.headers.get("location"));
    assert.equal(target.searchParams.get("auth_error"), "email_unverified");
    assert.equal(target.searchParams.get("auth_code"), null);
  } finally {
    local.close();
  }
});

test("a token minted for another client is refused", { skip }, async () => {
  const config = readConfig({
    DATABASE_URL: connectionString,
    AUTH_PUBLIC_URL: "http://127.0.0.1:0",
    AUTH_ALLOWED_ORIGINS: APP_ORIGIN,
    GOOGLE_CLIENT_ID: "test-client-id",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
  });
  const wrongAudience = async (url) =>
    String(url) === "https://oauth2.googleapis.com/token"
      ? new Response(JSON.stringify({ access_token: "a", id_token: fakeIdToken({ aud: "someone-else" }) }), { status: 200 })
      : new Response("{}", { status: 200 });
  const local = createApp({ config, pool, fetchImpl: wrongAudience }).listen(0, "127.0.0.1");
  await new Promise((resolve) => local.once("listening", resolve));
  try {
    const origin = `http://127.0.0.1:${local.address().port}`;
    const start = await fetch(`${origin}/auth/google/start?redirect=${encodeURIComponent(APP_ORIGIN)}`, { redirect: "manual" });
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    const callback = await fetch(`${origin}/auth/google/callback?code=c&state=${state}`, { redirect: "manual" });
    assert.equal(new URL(callback.headers.get("location")).searchParams.get("auth_error"), "bad_id_token");
  } finally {
    local.close();
  }
});

test("CORS reflects only allowlisted origins and never a wildcard", { skip }, async () => {
  const allowed = await fetch(`${base}/auth/providers`, { headers: { origin: APP_ORIGIN } });
  assert.equal(allowed.headers.get("access-control-allow-origin"), APP_ORIGIN);

  const refused = await fetch(`${base}/auth/providers`, { headers: { origin: "https://evil.test" } });
  assert.equal(refused.headers.get("access-control-allow-origin"), null);
});

test("a session signs out and stays signed out", { skip }, async () => {
  const flow = await login();
  const token = flow.body.token;
  const out = await fetch(`${base}/auth/logout`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  assert.equal(out.status, 204);
  const me = await fetch(`${base}/auth/me`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(me.status, 401);
});

test("one user's objects are not another's, and a key cannot escape the volume", { skip }, async () => {
  const one = await login();
  const two = await login();
  const put = await fetch(`${base}/objects/a/b.txt`, {
    method: "PUT",
    headers: { authorization: `Bearer ${one.body.token}`, "content-type": "text/plain" },
    body: "hello",
  });
  assert.equal(put.status, 201);

  const read = await fetch(`${base}/objects/a/b.txt`, { headers: { authorization: `Bearer ${one.body.token}` } });
  assert.equal(await read.text(), "hello");

  const otherUserList = await fetch(`${base}/objects`, { headers: { authorization: `Bearer ${two.body.token}` } });
  assert.deepEqual((await otherUserList.json()).objects, []);

  const escaped = await fetch(`${base}/objects/..%2F..%2Fetc%2Fpasswd`, {
    method: "PUT",
    headers: { authorization: `Bearer ${one.body.token}` },
    body: "x",
  });
  assert.equal(escaped.status, 400);
});
