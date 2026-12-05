/**
 * The service's rules, tested without a database or a network.
 *
 * The three things here that would be catastrophic to get wrong are the three that are pure
 * functions: which origins may receive a token, which keys may become paths, and what a
 * provider response is allowed to prove. Everything else in `server.js` is wiring around them.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  ConfigError,
  databaseUrlFrom,
  isAllowedRedirect,
  normaliseOrigin,
  parseAllowedOrigins,
  readConfig,
} from "../src/config.js";
import { keyProblem, normaliseKey, objectPath, resolveInside } from "../src/objects.js";
import { idTokenProblem, PROVIDERS } from "../src/oauth.js";
import { hashToken, mintToken, safeEqual } from "../src/sessions.js";

/** A minimal valid environment. */
const base = {
  DATABASE_URL: "postgresql://user:pw@127.0.0.1:5432/db",
  AUTH_PUBLIC_URL: "https://auth.wasmer.app",
  AUTH_ALLOWED_ORIGINS: "https://larpable.netlify.app",
};

// -------------------------------------------------------------------------------------
// Origins
// -------------------------------------------------------------------------------------

test("an origin is normalised to lower case without a trailing slash", () => {
  assert.equal(normaliseOrigin("https://Larpable.Netlify.App/"), "https://larpable.netlify.app");
});

test("a redirect target with a path is not an origin", () => {
  // Otherwise `https://evil.test/..%2f` could pass a check that looked like an allowlist.
  assert.equal(normaliseOrigin("https://larpable.netlify.app/workspace"), null);
});

test("a javascript: or data: URL is not an origin", () => {
  assert.equal(normaliseOrigin("javascript:alert(1)"), null);
  assert.equal(normaliseOrigin("data:text/html,x"), null);
});

test("the allowlist deduplicates and preserves order", () => {
  assert.deepEqual(
    parseAllowedOrigins("https://a.test, https://B.test/,https://a.test"),
    ["https://a.test", "https://b.test"],
  );
});

test("a redirect is accepted only on an exact origin match", () => {
  const allowed = parseAllowedOrigins("https://larpable.netlify.app");
  assert.equal(isAllowedRedirect("https://larpable.netlify.app/workspace?x=1", allowed), true);
  // The bug a startsWith check would have: this is a different origin.
  assert.equal(isAllowedRedirect("https://larpable.netlify.app.evil.test", allowed), false);
  assert.equal(isAllowedRedirect("https://evil.test/?u=https://larpable.netlify.app", allowed), false);
  assert.equal(isAllowedRedirect("not a url", allowed), false);
});

test("an empty allowlist is refused at startup, not at login", () => {
  assert.throws(
    () => readConfig({ ...base, AUTH_ALLOWED_ORIGINS: "" }),
    (error) => error instanceof ConfigError && /AUTH_ALLOWED_ORIGINS/.test(error.message),
  );
});

// -------------------------------------------------------------------------------------
// Google configuration
// -------------------------------------------------------------------------------------

test("no Google client is a valid configuration, reported as not configured", () => {
  const config = readConfig(base);
  assert.equal(config.google, null);
});

test("half a Google client is a startup failure, not 'not configured'", () => {
  // The distinction matters: treating a typo as "unconfigured" hides the mistake behind a
  // polite message that never mentions the missing variable.
  assert.throws(
    () => readConfig({ ...base, GOOGLE_CLIENT_ID: "abc" }),
    (error) => error instanceof ConfigError && /together/.test(error.message),
  );
  assert.throws(
    () => readConfig({ ...base, GOOGLE_CLIENT_SECRET: "secret" }),
    (error) => error instanceof ConfigError && /together/.test(error.message),
  );
});

test("a full Google client is accepted", () => {
  const config = readConfig({ ...base, GOOGLE_CLIENT_ID: "abc", GOOGLE_CLIENT_SECRET: "secret" });
  assert.deepEqual(config.google, { clientId: "abc", clientSecret: "secret" });
});

test("cookies are Secure whenever the public URL is https", () => {
  assert.equal(readConfig(base).cookieSecure, true);
  assert.equal(readConfig({ ...base, AUTH_PUBLIC_URL: "http://127.0.0.1:8791" }).cookieSecure, false);
});

test("a database URL is composed from the five Wasmer variables, with the password encoded", () => {
  const url = databaseUrlFrom({
    DB_HOST: "db.internal",
    DB_PORT: "5432",
    DB_NAME: "authdb",
    DB_USERNAME: "authuser",
    DB_PASSWORD: "p@ss:w/rd",
  });
  assert.equal(
    url,
    "postgresql://authuser:p%40ss%3Aw%2Frd@db.internal:5432/authdb?sslmode=require&uselibpqcompat=true",
  );
  // An unencoded `@` would turn the rest of the password into a hostname; prove it parses back.
  assert.equal(new URL(url).password, "p%40ss%3Aw%2Frd");
});

test("a partial set of Wasmer variables yields no URL rather than a guess", () => {
  assert.equal(databaseUrlFrom({ DB_HOST: "h", DB_NAME: "d" }), null);
});

// -------------------------------------------------------------------------------------
// Object keys
// -------------------------------------------------------------------------------------

test("a traversing key is refused and is never silently rewritten", () => {
  for (const key of ["../etc/passwd", "a/../../b", "./a", "a/./b"]) {
    assert.notEqual(keyProblem(key), null, `${key} should be refused`);
    assert.throws(() => normaliseKey(key));
  }
});

test("a key with a backslash, an empty segment or a control character is refused", () => {
  assert.notEqual(keyProblem("a\\b"), null);
  assert.notEqual(keyProblem("a//b"), null);
  assert.notEqual(keyProblem("a/\u0007/b"), null);
  assert.notEqual(keyProblem("/leading"), null);
  assert.notEqual(keyProblem("trailing/"), null);
  assert.notEqual(keyProblem(""), null);
});

test("an ordinary key with slashes is accepted unchanged", () => {
  assert.equal(keyProblem("notes/2026/hello world.txt"), null);
  assert.equal(normaliseKey("notes/hello.txt"), "notes/hello.txt");
});

test("resolveInside refuses a prefix that merely looks like the root", () => {
  // `/data/objects/alice-evil` starts with `/data/objects/alice` — the reason for the separator.
  assert.throws(() => resolveInside("/data/objects/alice", "../alice-evil/x"));
  assert.equal(resolveInside("/data/objects", "alice/x"), "/data/objects/alice/x");
});

test("an object path is the user's directory, whatever the key says", () => {
  assert.equal(objectPath("/data/objects", "u_abc", "a/b.txt"), "/data/objects/u_abc/a/b.txt");
  assert.throws(() => objectPath("/data/objects", "u_abc", "../../other-user/secret"));
});

// -------------------------------------------------------------------------------------
// Provider responses
// -------------------------------------------------------------------------------------

test("only a literal true counts as a verified email", () => {
  // `"true"`, `1` and absent all fail closed. Google sends a boolean, so anything else is a
  // shape we do not understand.
  const identity = PROVIDERS.google.identity;
  assert.equal(identity({ sub: "s", email: "a@b.c", email_verified: true }).emailVerified, true);
  assert.equal(identity({ sub: "s", email: "a@b.c", email_verified: "true" }).emailVerified, false);
  assert.equal(identity({ sub: "s", email: "a@b.c", email_verified: 1 }).emailVerified, false);
  assert.equal(identity({ sub: "s", email: "a@b.c" }).emailVerified, false);
});

test("an id_token for another client is refused", () => {
  const claims = { iss: "https://accounts.google.com", aud: "someone-else", exp: 9999999999 };
  assert.match(
    String(idTokenProblem(claims, { clientId: "ours", issuer: "https://accounts.google.com" })),
    /another client/,
  );
});

test("an id_token with the wrong issuer or an expired one is refused", () => {
  const issuer = "https://accounts.google.com";
  assert.match(String(idTokenProblem({ iss: "https://evil.test", aud: "ours", exp: 9999999999 }, { clientId: "ours", issuer })), /issuer/);
  assert.match(String(idTokenProblem({ iss: issuer, aud: "ours", exp: 1 }, { clientId: "ours", issuer })), /expired/);
  assert.equal(idTokenProblem({ iss: issuer, aud: "ours", exp: 9999999999 }, { clientId: "ours", issuer }), null);
});

test("a token that is not a JWT is refused rather than treated as empty", () => {
  assert.match(String(idTokenProblem(null, { clientId: "o", issuer: "i" })), /not a JWT/);
});

// -------------------------------------------------------------------------------------
// Session tokens
// -------------------------------------------------------------------------------------

test("minted tokens are URL- and cookie-safe and do not repeat", () => {
  const tokens = new Set(Array.from({ length: 64 }, () => mintToken()));
  assert.equal(tokens.size, 64);
  for (const token of tokens) assert.match(token, /^[A-Za-z0-9_-]{43}$/);
});

test("only the hash of a token would be stored", () => {
  const token = mintToken();
  const hash = hashToken(token);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.notEqual(hash, token);
  assert.equal(hashToken(token), hash);
});

test("constant-time comparison answers correctly for equal and unequal values", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
});
