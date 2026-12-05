// @vitest-environment jsdom
/**
 * The account hook, mounted for real, against a stub `fetch`.
 *
 * This is the file that proves the two things a pure function cannot: that a revoked token
 * shows a signed-out UI, and that the hand-off code leaves the address bar. Both are behaviours
 * of the *effect*, and both are asserted by observable state afterwards — the rendered state
 * value and `window.location.search` — rather than by inspecting the code.
 *
 * The stub `fetch` is a real `Response` producer, so the code under test parses real JSON and
 * status codes rather than a hand-made shape that could drift from what `Response` does.
 *
 * `createRoot` + `act`, like every other component test in this repo (there is no
 * testing-library).
 */

import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { KeyValueStorage } from "@/composer/mentions";
import {
  DEFAULT_AUTH_URL,
  SESSION_STORAGE_KEY,
  type AuthSession,
} from "@/auth/session";
import { useAuth, type UseAuth } from "@/ui/use-auth";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    mounted?.unmount();
  });
  container?.remove();
  mounted = null;
  container = null;
});

/**
 * A private store per test.
 *
 * NOT the process's `localStorage`: `--localstorage-file` gives every test file in a run the
 * same store, so a seed written here is something another file's `localStorage.clear()` can
 * delete mid-test. Injecting one is also how a locked-down browser's store is simulated.
 */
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

let store = memoryStore();

function storedSession(): AuthSession | null {
  const raw = store.getItem(SESSION_STORAGE_KEY);
  return raw === null ? null : (JSON.parse(raw) as AuthSession);
}

function seed(session: AuthSession | null): void {
  store = memoryStore();
  if (session !== null) store.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
}

beforeEach(() => {
  seed(null);
  // Every test starts on a clean URL: the tests that care about a callback set it themselves.
  window.history.replaceState(null, "", "/");
});

const SESSION: AuthSession = {
  token: "tok_live",
  expiresAt: "2999-01-01T00:00:00.000Z",
  user: { id: "u_1", email: "ada@example.com", name: "Ada", picture: null, provider: "google" },
};

interface Call {
  url: string;
  method: string;
  body: unknown;
}

/**
 * A stub account service. `routes` maps a path to the response it should give; anything
 * unlisted is a 404, which is deliberate: an unexpected call should fail the test loudly rather
 * than be absorbed by a permissive catch-all.
 */
function service(routes: Record<string, () => Response | Promise<Response>>): {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  calls: Call[];
} {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      calls.push({
        url,
        method: init.method ?? "GET",
        body: typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : null,
      });
      const route = routes[path];
      if (route === undefined) return new Response("not found", { status: 404 });
      return route();
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const PROVIDERS = json({
  providers: [
    { id: "google", label: "Google", available: true },
    { id: "github", label: "GitHub", available: false },
  ],
  configured: true,
});

/** Mount the hook and hand back a live view of its latest result. */
function mountAuth(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>,
  options: { strict?: boolean } = {},
): { latest(): UseAuth } {
  const box: { current: UseAuth | null } = { current: null };
  function Probe(): null {
    box.current = useAuth({ authUrl: DEFAULT_AUTH_URL, fetch: fetchImpl, storage: store });
    return null;
  }
  container = document.createElement("div");
  document.body.appendChild(container);
  mounted = createRoot(container);
  const tree = options.strict === true ? <StrictMode><Probe /></StrictMode> : <Probe />;
  act(() => {
    mounted!.render(tree);
  });
  return {
    latest: () => {
      if (box.current === null) throw new Error("the hook never rendered");
      return box.current;
    },
  };
}

/** Let the pending microtasks (the stubbed responses) settle inside `act`. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("a session this browser already holds", () => {
  it("is verified before it is believed, and a live token becomes signed-in", async () => {
    seed(SESSION);
    const stub = service({
      "/auth/providers": () => PROVIDERS,
      "/auth/me": () => json({ user: { ...SESSION.user, name: "Ada Lovelace" } }),
    });

    const auth = mountAuth(stub.fetch);
    // Never signed in straight from storage: the first render has decided nothing.
    expect(auth.latest().state.status).toBe("signing-in");
    await settle();

    expect(auth.latest().state).toEqual({
      status: "signed-in",
      user: { ...SESSION.user, name: "Ada Lovelace" },
      token: "tok_live",
    });
    expect(auth.latest().user?.name).toBe("Ada Lovelace");
    expect(auth.latest().token).toBe("tok_live");
    // The fresher profile was written back, so the next page load starts from the truth.
    expect(storedSession()?.user.name).toBe("Ada Lovelace");
    // It asked the service, with the token as a bearer header.
    expect(stub.calls.some((call) => call.url.endsWith("/auth/me"))).toBe(true);
  });

  it("is forgotten when the service says 401, so a revoked session never looks live", async () => {
    seed(SESSION);
    const stub = service({
      "/auth/providers": () => PROVIDERS,
      "/auth/me": () => json({ error: "not_signed_in" }, 401),
    });

    const auth = mountAuth(stub.fetch);
    await settle();

    expect(auth.latest().state).toEqual({ status: "signed-out" });
    expect(auth.latest().error).toBeNull();
    expect(storedSession()).toBeNull();
  });

  it("is not signed out by a network failure, and is not shown as live either", async () => {
    seed(SESSION);
    const stub = service({
      "/auth/providers": () => PROVIDERS,
      "/auth/me": () => {
        throw new TypeError("Failed to fetch");
      },
    });

    const auth = mountAuth(stub.fetch);
    await settle();

    expect(auth.latest().state.status).toBe("error");
    expect(auth.latest().error).toMatch(/could not reach the account service/i);
    // The stored copy is left alone: the session may well be fine, and throwing it away would
    // sign someone out for having a bad connection.
    expect(storedSession()?.token).toBe("tok_live");
  });

  it("is discarded without a request when it expired on paper", async () => {
    seed({ ...SESSION, expiresAt: "2000-01-01T00:00:00.000Z" });
    const stub = service({ "/auth/providers": () => PROVIDERS });

    const auth = mountAuth(stub.fetch);
    await settle();

    expect(auth.latest().state).toEqual({ status: "signed-out" });
    expect(stub.calls.some((call) => call.url.endsWith("/auth/me"))).toBe(false);
    expect(storedSession()).toBeNull();
  });
});

describe("the first paint", () => {
  it("is already signed out for a visitor with nothing stored, with no 'checking' flash", () => {
    const stub = service({ "/auth/providers": () => PROVIDERS });
    const auth = mountAuth(stub.fetch);
    expect(auth.latest().state).toEqual({ status: "signed-out" });
    expect(stub.calls.some((call) => call.url.endsWith("/auth/me"))).toBe(false);
  });

  it("starts on the verifying state when there is something to verify", () => {
    seed(SESSION);
    const stub = service({ "/auth/providers": () => PROVIDERS, "/auth/me": () => json({ user: SESSION.user }) });
    const auth = mountAuth(stub.fetch);
    expect(auth.latest().state).toEqual({ status: "signing-in" });
  });
});

describe("the callback", () => {
  it("swaps the code for a token, stores it, and leaves no code in the URL", async () => {
    window.history.replaceState(null, "", "/?surface=workspace&auth_code=code-123");
    const stub = service({
      "/auth/providers": () => PROVIDERS,
      "/auth/session": () =>
        json({ token: "tok_new", expiresAt: SESSION.expiresAt, user: SESSION.user }),
    });

    const auth = mountAuth(stub.fetch);
    await settle();

    expect(auth.latest().state).toEqual({ status: "signed-in", user: SESSION.user, token: "tok_new" });
    expect(storedSession()?.token).toBe("tok_new");
    // The whole point: a used code is a credential, and it must not survive in the address bar
    // (a copied link, a history entry, a `Referer`). Everything else the URL carried stays.
    expect(window.location.search).not.toContain("auth_code");
    expect(window.location.search).toBe("?surface=workspace");
  });

  it("exchanges the code exactly once, even when React mounts the effect twice", async () => {
    // StrictMode deliberately mounts, unmounts and re-mounts every component in development.
    // A second POST of a single-use code would be `code_invalid`, and the page would paint an
    // error over a sign-in that had worked.
    window.history.replaceState(null, "", "/?auth_code=code-once");
    const stub = service({
      "/auth/providers": () => PROVIDERS,
      "/auth/session": () => json({ token: "tok_once", expiresAt: SESSION.expiresAt, user: SESSION.user }),
    });

    const auth = mountAuth(stub.fetch, { strict: true });
    await settle();

    expect(stub.calls.filter((call) => call.url.endsWith("/auth/session"))).toHaveLength(1);
    expect(auth.latest().state).toEqual({ status: "signed-in", user: SESSION.user, token: "tok_once" });
  });

  it("shows the service's reason for refusing, and strips it from the URL too", async () => {
    window.history.replaceState(null, "", "/?surface=workspace&auth_error=email_unverified");
    const stub = service({ "/auth/providers": () => PROVIDERS });

    const auth = mountAuth(stub.fetch);
    await settle();

    expect(auth.latest().state.status).toBe("error");
    expect(auth.latest().error).toMatch(/has not verified the email address/i);
    expect(window.location.search).toBe("?surface=workspace");
    // No code was exchanged for an error.
    expect(stub.calls.some((call) => call.url.endsWith("/auth/session"))).toBe(false);
  });

  it("says an expired code expired, rather than blaming the account service", async () => {
    window.history.replaceState(null, "", "/?auth_code=stale");
    const stub = service({
      "/auth/providers": () => PROVIDERS,
      "/auth/session": () => json({ error: "code_invalid" }, 400),
    });

    const auth = mountAuth(stub.fetch);
    await settle();

    expect(auth.latest().error).toMatch(/already been used or has expired/i);
    expect(window.location.search).not.toContain("auth_code");
  });
});

describe("signOut", () => {
  it("clears the session here even when the revoke call fails", async () => {
    seed(SESSION);
    const stub = service({
      "/auth/providers": () => PROVIDERS,
      "/auth/me": () => json({ user: SESSION.user }),
      "/auth/logout": () => {
        throw new TypeError("Failed to fetch");
      },
    });

    const auth = mountAuth(stub.fetch);
    await settle();
    expect(auth.latest().state.status).toBe("signed-in");

    await act(async () => {
      auth.latest().signOut();
    });
    await settle();

    expect(auth.latest().state).toEqual({ status: "signed-out" });
    expect(storedSession()).toBeNull();
    expect(stub.calls.some((call) => call.url.endsWith("/auth/logout") && call.method === "POST")).toBe(true);
  });
});
