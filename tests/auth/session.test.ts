/**
 * The account session's rules, without a browser.
 *
 * Every assertion here is written so that it fails if the behaviour is removed rather than
 * merely reworded:
 *
 * - the callback parser is checked for the three real inputs (code, error, neither) *and* for
 *   the two inputs that are easy to get wrong (an empty parameter, and both present at once);
 * - the reason mapping is checked for coverage and for distinctness — a reason that collapses
 *   onto another reason's sentence is a reason nobody wrote copy for;
 * - the storage helpers are driven through a store that throws, which is what Safari's private
 *   mode and a blocked-storage iframe really do, because a `localStorage` that only ever works
 *   proves nothing about the code that has to survive one that does not;
 * - the `fetch` wrappers are given stub responses, including a 401, a 400 `code_invalid` and a
 *   response whose body is not JSON at all.
 */

import { describe, expect, it } from "vitest";

import type { KeyValueStorage } from "@/composer/mentions";
import {
  CODE_INVALID_MESSAGE,
  DEFAULT_AUTH_URL,
  SESSION_STORAGE_KEY,
  SERVICE_UNREACHABLE_MESSAGE,
  SIGN_IN_REASONS,
  authServiceUrl,
  clearSession,
  endSession,
  exchangeCode,
  fetchProviders,
  loadSession,
  normaliseAuthUrl,
  parseAuthCallback,
  saveSession,
  sessionIsFresh,
  signInErrorMessage,
  signInUrl,
  startSignIn,
  stripAuthParams,
  verifySession,
  workspaceReturnTo,
  type AuthSession,
  type FetchLike,
} from "@/auth/session";

/* ------------------------------------------------------------------ fixtures */

function session(overrides: Partial<AuthSession> = {}): AuthSession {
  return {
    token: "tok_abc",
    expiresAt: "2999-01-01T00:00:00.000Z",
    user: { id: "u_1", email: "ada@example.com", name: "Ada", picture: null, provider: "google" },
    ...overrides,
  };
}

/** An in-memory store, for the cases where the store *works*. */
function memoryStore(): KeyValueStorage & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value);
    },
    removeItem: (key) => {
      entries.delete(key);
    },
  };
}

/** A store that refuses everything, the way a locked-down browser does. */
function throwingStore(): KeyValueStorage {
  return {
    getItem: () => {
      throw new Error("storage is blocked");
    },
    setItem: () => {
      throw new Error("storage is blocked");
    },
    removeItem: () => {
      throw new Error("storage is blocked");
    },
  };
}

const deps = (fetchImpl: FetchLike, overrides: { timeoutMs?: number } = {}) => ({
  authUrl: DEFAULT_AUTH_URL,
  fetch: fetchImpl,
  ...overrides,
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/* ------------------------------------------------------------------ the service URL */

describe("the account service's address", () => {
  it("defaults to production when nothing is configured", () => {
    expect(authServiceUrl()).toBe(DEFAULT_AUTH_URL);
  });

  it("accepts a configured URL with a trailing slash, which would otherwise double every path", () => {
    expect(normaliseAuthUrl("https://staging.example/")).toBe("https://staging.example");
    expect(normaliseAuthUrl("  https://staging.example//  ")).toBe("https://staging.example");
  });

  it("falls back rather than resolving to an empty base", () => {
    expect(normaliseAuthUrl("   ")).toBe(DEFAULT_AUTH_URL);
  });
});

/* ------------------------------------------------------------------ the callback */

describe("parseAuthCallback", () => {
  it("reads the hand-off code", () => {
    expect(parseAuthCallback("?auth_code=abc123")).toEqual({ code: "abc123" });
    expect(parseAuthCallback("auth_code=abc123")).toEqual({ code: "abc123" });
  });

  it("reads the refusal reason", () => {
    expect(parseAuthCallback("?auth_error=cancelled")).toEqual({ error: "cancelled" });
  });

  it("is null for a page that no sign-in reached", () => {
    expect(parseAuthCallback("")).toBeNull();
    expect(parseAuthCallback("?surface=workspace&pane=preview")).toBeNull();
  });

  it("treats an empty parameter as absent, because an empty code cannot be exchanged", () => {
    expect(parseAuthCallback("?auth_code=")).toBeNull();
    expect(parseAuthCallback("?auth_error=")).toBeNull();
  });

  it("believes the error when both are present, rather than guessing the code is usable", () => {
    expect(parseAuthCallback("?auth_code=abc&auth_error=email_unverified")).toEqual({
      error: "email_unverified",
    });
  });
});

describe("stripAuthParams", () => {
  it("removes both callback parameters and keeps every other one", () => {
    expect(stripAuthParams("?surface=workspace&auth_code=abc&pane=preview")).toBe(
      "?surface=workspace&pane=preview",
    );
    expect(stripAuthParams("?auth_error=cancelled")).toBe("");
  });

  it("leaves a query string with no callback parameters alone", () => {
    expect(stripAuthParams("?surface=projects")).toBe("?surface=projects");
  });
});

/* ------------------------------------------------------------------ the sentences */

describe("signInErrorMessage", () => {
  it("has a sentence for every reason the service can send", () => {
    for (const reason of SIGN_IN_REASONS) {
      const message = signInErrorMessage(reason);
      expect(message.length).toBeGreaterThan(20);
      // A sentence, not the service's identifier echoed back. (`cancelled` is an English word
      // and legitimately appears in its own sentence; the snake_case keys are not.)
      if (reason.includes("_")) expect(message).not.toContain(reason);
    }
  });

  it("gives each reason its own words", () => {
    const sentences = SIGN_IN_REASONS.map((reason) => signInErrorMessage(reason));
    expect(new Set(sentences).size).toBe(SIGN_IN_REASONS.length);
  });

  it("does not tell an operator's misconfiguration to a visitor as something they can retry", () => {
    expect(signInErrorMessage("not_configured")).toMatch(/not set up on this deployment/i);
    expect(signInErrorMessage("not_configured")).toMatch(/whoever runs this site/i);
    expect(signInErrorMessage("not_configured")).not.toMatch(/try again/i);
  });

  it("covers the provider failures the service prefixes rather than lists", () => {
    expect(signInErrorMessage("provider_boom")).toBe(signInErrorMessage("provider_ECONNRESET"));
    expect(signInErrorMessage("provider_boom")).toMatch(/Google/i);
  });

  it("does not pretend to know a reason it has never seen, and says which one", () => {
    const message = signInErrorMessage("something_new");
    expect(message).toContain("something_new");
    // Not the generic lie the fallback exists to avoid repeating for known reasons.
    expect(message).not.toMatch(/^Something went wrong\.?$/);
  });
});

/* ------------------------------------------------------------------ storage */

describe("the stored session", () => {
  it("round-trips through a working store", () => {
    const store = memoryStore();
    saveSession(session(), store);
    expect(loadSession(store)).toEqual(session());
    expect(store.entries.has(SESSION_STORAGE_KEY)).toBe(true);
  });

  it("is gone after clearSession", () => {
    const store = memoryStore();
    saveSession(session(), store);
    clearSession(store);
    expect(loadSession(store)).toBeNull();
    expect(store.entries.size).toBe(0);
  });

  it("survives in memory when the browser refuses to store anything", () => {
    const store = throwingStore();
    saveSession(session(), store);
    // The read throws too, so the only copy left is the page's own memory. A session that
    // cannot be stored is still a session for as long as this page lives.
    expect(loadSession(store)).toEqual(session());
    clearSession(store);
    expect(loadSession(store)).toBeNull();
  });

  it("does not resurrect a session the store says is absent", () => {
    const store = memoryStore();
    saveSession(session(), store);
    store.entries.clear();
    // The store answered "nothing here", which outranks memory: a cleared profile cannot be
    // brought back by a stale in-memory copy.
    expect(loadSession(store)).toBeNull();
  });

  it("ignores a record it cannot use, instead of half-reading it", () => {
    const store = memoryStore();
    store.entries.set(SESSION_STORAGE_KEY, "{not json");
    expect(loadSession(store)).toBeNull();

    store.entries.set(SESSION_STORAGE_KEY, JSON.stringify({ token: "t", expiresAt: "later", user: {} }));
    expect(loadSession(store)).toBeNull();

    store.entries.set(
      SESSION_STORAGE_KEY,
      JSON.stringify({ ...session(), expiresAt: "whenever" }),
    );
    expect(loadSession(store)).toBeNull();
  });

  it("copes with no store at all", () => {
    saveSession(session(), null);
    expect(loadSession(null)).toEqual(session());
    clearSession(null);
    expect(loadSession(null)).toBeNull();
  });
});

describe("sessionIsFresh", () => {
  it("compares the expiry as a date, not as a string", () => {
    const live = session({ expiresAt: "2030-06-01T12:00:00.000Z" });
    expect(sessionIsFresh(live, Date.parse("2030-06-01T11:59:59.000Z"))).toBe(true);
    expect(sessionIsFresh(live, Date.parse("2030-06-01T12:00:01.000Z"))).toBe(false);
    expect(sessionIsFresh(live, Date.parse("2030-06-01T12:00:00.000Z"))).toBe(false);
  });
});

/* ------------------------------------------------------------------ navigation */

describe("where sign-in sends the browser", () => {
  it("names the workspace as the return address, not whatever the page happens to be", () => {
    // The app switches surfaces without rewriting the URL, so "where I was" is not in it.
    expect(workspaceReturnTo({ origin: "https://larpable.netlify.app", pathname: "/", search: "" })).toBe(
      "https://larpable.netlify.app/?surface=workspace",
    );
    expect(
      workspaceReturnTo({ origin: "https://larpable.netlify.app", pathname: "/", search: "?surface=landing&pane=preview" }),
    ).toBe("https://larpable.netlify.app/?surface=workspace&pane=preview");
  });

  it("drops a spent callback from the return address", () => {
    expect(
      workspaceReturnTo({ origin: "https://larpable.netlify.app", pathname: "/", search: "?auth_code=abc" }),
    ).toBe("https://larpable.netlify.app/?surface=workspace");
  });

  it("encodes the return address so the service sees one parameter", () => {
    const url = signInUrl(DEFAULT_AUTH_URL, "https://larpable.netlify.app/?surface=workspace");
    expect(url).toBe(
      `${DEFAULT_AUTH_URL}/auth/google/start?redirect=https%3A%2F%2Flarpable.netlify.app%2F%3Fsurface%3Dworkspace`,
    );
    // The decoded value is a URL the service's `isAllowedRedirect` accepts (an origin match).
    expect(new URL(new URL(url).searchParams.get("redirect") ?? "").origin).toBe("https://larpable.netlify.app");
  });

  it("navigates once, through a full page load, and returns the URL it used", () => {
    const assigned: string[] = [];
    const used = startSignIn(DEFAULT_AUTH_URL, "https://larpable.netlify.app/?surface=workspace", {
      assign: (url) => assigned.push(url),
    });
    expect(assigned).toEqual([used]);
    expect(assigned[0]).toContain("/auth/google/start?redirect=");
  });
});

/* ------------------------------------------------------------------ the wire */

describe("fetchProviders", () => {
  it("reads the providers and whether the deployment is configured", async () => {
    const outcome = await fetchProviders(
      deps(async () =>
        jsonResponse({
          providers: [
            { id: "google", label: "Google", available: false },
            { id: "github", label: "GitHub", available: false },
          ],
          configured: false,
        }),
      ),
    );
    expect(outcome).toEqual({
      kind: "ready",
      configured: false,
      providers: [
        { id: "google", label: "Google", available: false },
        { id: "github", label: "GitHub", available: false },
      ],
    });
  });

  it("asks the configured base URL, with no credentials, because the service uses bearer headers", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    await fetchProviders({
      authUrl: "https://auth.example/",
      fetch: async (url, init) => {
        calls.push({ url, init });
        return jsonResponse({ providers: [], configured: false });
      },
    });
    expect(calls[0]?.url).toBe("https://auth.example/auth/providers");
    expect(calls[0]?.init.credentials).toBeUndefined();
    expect(calls[0]?.init.signal).toBeDefined();
  });

  it("reports an unreachable service as a sentence, not as an empty list", async () => {
    const outcome = await fetchProviders(
      deps(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    expect(outcome).toEqual({ kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE });
  });

  it("treats a body that is not the expected JSON as a failure", async () => {
    const outcome = await fetchProviders(
      deps(async () => new Response("<html>gateway</html>", { status: 200, headers: { "content-type": "text/html" } })),
    );
    expect(outcome.kind).toBe("failed");
  });
});

describe("exchangeCode", () => {
  it("posts the code as JSON and returns the session the service issued", async () => {
    let seen: { url: string; body: unknown; method: string | undefined } | null = null;
    const outcome = await exchangeCode(
      deps(async (url, init) => {
        seen = { url, method: init.method, body: JSON.parse(String(init.body)) as unknown };
        return jsonResponse({
          token: "tok_abc",
          expiresAt: "2999-01-01T00:00:00.000Z",
          user: { id: "u_1", email: "ada@example.com", name: "Ada", picture: null, provider: "google" },
        });
      }),
      "code-123",
    );

    expect(outcome).toEqual({ kind: "session", session: session() });
    expect(seen).not.toBeNull();
    const call = seen as unknown as { url: string; body: unknown; method: string | undefined };
    expect(call.url).toBe(`${DEFAULT_AUTH_URL}/auth/session`);
    expect(call.method).toBe("POST");
    expect(call.body).toEqual({ code: "code-123" });
  });

  it("gives an expired or already-used code its own sentence", async () => {
    const outcome = await exchangeCode(deps(async () => jsonResponse({ error: "code_invalid" }, 400)), "code-123");
    expect(outcome).toEqual({ kind: "invalid", message: CODE_INVALID_MESSAGE });
  });

  it("does not blame the user for a service failure", async () => {
    const outcome = await exchangeCode(deps(async () => new Response("", { status: 500 })), "code-123");
    expect(outcome).toEqual({ kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE });
  });

  it("refuses a 200 whose body is not a session", async () => {
    const outcome = await exchangeCode(deps(async () => jsonResponse({ token: "t" })), "code-123");
    expect(outcome.kind).toBe("failed");
  });
});

describe("verifySession", () => {
  it("sends the token as a bearer header and returns the service's fresh user", async () => {
    let header: string | null = null;
    const outcome = await verifySession(
      deps(async (url, init) => {
        header = (init.headers as Record<string, string>)["authorization"] ?? null;
        expect(url).toBe(`${DEFAULT_AUTH_URL}/auth/me`);
        return jsonResponse({
          user: { id: "u_1", email: "ada@new.example", name: "Ada L", picture: "https://img", provider: "google" },
        });
      }),
      session(),
    );

    expect(header).toBe("Bearer tok_abc");
    expect(outcome).toEqual({
      kind: "valid",
      session: session({
        user: { id: "u_1", email: "ada@new.example", name: "Ada L", picture: "https://img", provider: "google" },
      }),
    });
  });

  it("reads a 401 as a revoked session, which is a fact and not an error", async () => {
    const outcome = await verifySession(deps(async () => jsonResponse({ error: "not_signed_in" }, 401)), session());
    expect(outcome).toEqual({ kind: "revoked" });
  });

  it("reads a network failure as not knowing, so the caller cannot pretend either way", async () => {
    const outcome = await verifySession(
      deps(async () => {
        throw new TypeError("Failed to fetch");
      }),
      session(),
    );
    expect(outcome).toEqual({ kind: "failed", message: SERVICE_UNREACHABLE_MESSAGE });
  });

  it("keeps the issued token and expiry even when the profile changed", async () => {
    const outcome = await verifySession(
      deps(async () =>
        jsonResponse({ user: { id: "u_1", email: "a@b.c", name: null, picture: null, provider: "google" } }),
      ),
      session({ expiresAt: "2030-01-01T00:00:00.000Z" }),
    );
    expect(outcome.kind === "valid" && outcome.session.expiresAt).toBe("2030-01-01T00:00:00.000Z");
    expect(outcome.kind === "valid" && outcome.session.token).toBe("tok_abc");
  });
});

describe("endSession", () => {
  it("posts the bearer token and resolves even when the network refuses", async () => {
    const calls: string[] = [];
    await endSession(
      deps(async (url, init) => {
        calls.push(`${init.method ?? "GET"} ${url} ${String((init.headers as Record<string, string>)["authorization"])}`);
        return new Response(null, { status: 204 });
      }),
      "tok_abc",
    );
    expect(calls).toEqual([`POST ${DEFAULT_AUTH_URL}/auth/logout Bearer tok_abc`]);

    await expect(
      endSession(
        deps(async () => {
          throw new TypeError("Failed to fetch");
        }),
        "tok_abc",
      ),
    ).resolves.toBeUndefined();
  });
});
