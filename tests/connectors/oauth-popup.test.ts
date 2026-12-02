// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConnectorError } from "@/connectors/core/errors";
import type { OAuthVault } from "@/connectors/core/types";
import { createVaultCore } from "@/connectors/auth/vault-core";
import { createInProcessVault } from "@/connectors/auth/vault-client";
import {
  authorizeInPopup,
  defaultRedirectUri,
  OAUTH_BROADCAST_CHANNEL,
  OAUTH_CALLBACK_MESSAGE_TYPE,
  parseCallbackMessage,
  type PopupHandle,
} from "@/connectors/auth/oauth-popup";
import { createMockProvider, MCP_ORIGIN, MCP_URL } from "./vault-mock-provider";

const API_KEY = "fake-api-key-TOPSECRET-0123456789";

function fakePopup() {
  const navigations: string[] = [];
  const popup = {
    closed: false,
    close: vi.fn(() => {
      popup.closed = true;
    }),
    location: {
      get href() {
        return navigations.at(-1) ?? "about:blank";
      },
      set href(value: string) {
        navigations.push(value);
      },
    },
  };
  return { popup: popup as PopupHandle & { closed: boolean; close: ReturnType<typeof vi.fn> }, navigations };
}

function postFromPopup(source: unknown, data: unknown, origin = location.origin) {
  const event = new MessageEvent("message", { data, origin });
  Object.defineProperty(event, "source", { value: source });
  window.dispatchEvent(event);
}

async function waitFor(check: () => boolean, ms = 2000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function setup() {
  const provider = createMockProvider({ expiresIn: 3600 });
  const vault = createInProcessVault(createVaultCore({ fetch: provider.fetch }));
  const { popup, navigations } = fakePopup();
  const opened: string[] = [];
  const openWindow = (url: string) => {
    opened.push(url);
    return popup;
  };
  return { provider, vault, popup, navigations, opened, openWindow };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("authorizeInPopup", () => {
  it("opens the popup synchronously, navigates it, and completes via window.postMessage", async () => {
    const { provider, vault, popup, navigations, opened, openWindow } = setup();
    const promise = authorizeInPopup({ vault, connectionId: "c1", serverUrl: MCP_URL, openWindow, detectClose: false });
    // Before any await: the window is already open (user-gesture preserved).
    expect(opened).toEqual(["about:blank"]);
    await waitFor(() => navigations.length === 1);
    const authUrl = new URL(navigations[0] as string);
    expect(authUrl.searchParams.get("redirect_uri")).toBe(defaultRedirectUri());
    const callback = await provider.approve(authUrl.href);

    // Wrong origin and wrong source are ignored.
    postFromPopup(popup, { type: OAUTH_CALLBACK_MESSAGE_TYPE, state: callback.state, code: "evil" }, "https://evil.example.com");
    postFromPopup(window, { type: OAUTH_CALLBACK_MESSAGE_TYPE, state: callback.state, code: "evil" });
    postFromPopup(popup, { type: "something-else", state: callback.state });
    postFromPopup(popup, { type: OAUTH_CALLBACK_MESSAGE_TYPE, state: "other-state", code: "evil" });

    postFromPopup(popup, { type: OAUTH_CALLBACK_MESSAGE_TYPE, state: callback.state, code: callback.code, iss: callback.iss });
    const result = await promise;
    expect(result.scopes).toEqual(["read", "write"]);
    expect(result.expiresAt).toBeGreaterThan(Date.now());
    expect(popup.close).toHaveBeenCalled();
    await expect(vault.status("c1")).resolves.toMatchObject({ present: true, kind: "oauth" });
  });

  it("completes via BroadcastChannel (the COOP fallback)", async () => {
    const { provider, vault, navigations, openWindow } = setup();
    const promise = authorizeInPopup({ vault, connectionId: "c1", serverUrl: MCP_URL, openWindow, detectClose: false });
    await waitFor(() => navigations.length === 1);
    const callback = await provider.approve(navigations[0] as string);
    const sender = new BroadcastChannel(OAUTH_BROADCAST_CHANNEL);
    sender.postMessage({ type: OAUTH_CALLBACK_MESSAGE_TYPE, state: "forged", code: "x" });
    sender.postMessage({ type: OAUTH_CALLBACK_MESSAGE_TYPE, state: callback.state, code: callback.code });
    await expect(promise).resolves.toMatchObject({ scopes: ["read", "write"] });
    sender.close();
  });

  it("reports a blocked popup", async () => {
    const vault = createInProcessVault(createVaultCore({ fetch: createMockProvider().fetch }));
    const error = await authorizeInPopup({ vault, connectionId: "c", serverUrl: MCP_URL, openWindow: () => null }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectorError);
    expect((error as ConnectorError).code).toBe("AUTH_REQUIRED");
    expect((error as ConnectorError).message).toMatch(/[Aa]llow popups/);
  });

  it("cancels and abandons when the popup is closed early", async () => {
    const { vault, popup, navigations, openWindow } = setup();
    const abandon = vi.spyOn(vault, "abandonOAuth");
    const promise = authorizeInPopup({ vault, connectionId: "c1", serverUrl: MCP_URL, openWindow, detectClose: true });
    await waitFor(() => navigations.length === 1);
    popup.closed = true;
    const error = await promise.catch((e: unknown) => e);
    expect((error as ConnectorError).code).toBe("CANCELLED");
    expect(abandon).toHaveBeenCalledWith(new URL(navigations[0] as string).searchParams.get("state"));
  });

  it("does not poll popup.closed when cross-origin isolated (COOP makes it lie)", async () => {
    vi.stubGlobal("crossOriginIsolated", true);
    try {
      const { provider, vault, popup, navigations, openWindow } = setup();
      const promise = authorizeInPopup({ vault, connectionId: "c1", serverUrl: MCP_URL, openWindow });
      await waitFor(() => navigations.length === 1);
      popup.closed = true; // what Chrome reports after the COOP browsing-context-group swap
      await new Promise((r) => setTimeout(r, 700));
      const callback = await provider.approve(navigations[0] as string);
      const sender = new BroadcastChannel(OAUTH_BROADCAST_CHANNEL);
      sender.postMessage({ type: OAUTH_CALLBACK_MESSAGE_TYPE, state: callback.state, code: callback.code });
      await expect(promise).resolves.toBeDefined();
      sender.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("times out and abandons", async () => {
    const vault: OAuthVault = {
      beginOAuth: () => Promise.resolve({ authorizationUrl: "https://auth.example.com/authorize?state=s1", state: "s1" }),
      completeOAuth: vi.fn(),
      abandonOAuth: vi.fn(),
    };
    const { popup, navigations } = fakePopup();
    const caught = authorizeInPopup({ vault, connectionId: "c1", serverUrl: MCP_URL, openWindow: () => popup, timeoutMs: 100, detectClose: false }).catch(
      (e: unknown) => e,
    );
    const error = await caught;
    expect(navigations).toHaveLength(1);
    expect((error as ConnectorError).code).toBe("TIMEOUT");
    expect(vault.abandonOAuth).toHaveBeenCalledWith("s1");
    expect(popup.close).toHaveBeenCalled();
  });

  it("aborts via signal, before and during the flow", async () => {
    const pre = new AbortController();
    pre.abort();
    const a = setup();
    const early = await authorizeInPopup({ vault: a.vault, connectionId: "c", serverUrl: MCP_URL, openWindow: a.openWindow, signal: pre.signal }).catch(
      (e: unknown) => e,
    );
    expect((early as ConnectorError).code).toBe("CANCELLED");
    expect(a.popup.close).toHaveBeenCalled();

    const b = setup();
    const controller = new AbortController();
    const abandon = vi.spyOn(b.vault, "abandonOAuth");
    const promise = authorizeInPopup({ vault: b.vault, connectionId: "c", serverUrl: MCP_URL, openWindow: b.openWindow, signal: controller.signal, detectClose: false });
    await waitFor(() => b.navigations.length === 1);
    controller.abort();
    expect(((await promise.catch((e: unknown) => e)) as ConnectorError).code).toBe("CANCELLED");
    expect(abandon).toHaveBeenCalled();
  });

  it("abandons a state that arrives after cancellation", async () => {
    let resolveBegin: ((v: { authorizationUrl: string; state: string }) => void) | undefined;
    const vault: OAuthVault = {
      beginOAuth: () => new Promise((r) => (resolveBegin = r)),
      completeOAuth: vi.fn(),
      abandonOAuth: vi.fn(),
    };
    const { popup } = fakePopup();
    const controller = new AbortController();
    const promise = authorizeInPopup({ vault, connectionId: "c", serverUrl: MCP_URL, openWindow: () => popup, signal: controller.signal });
    controller.abort();
    await expect(promise).rejects.toMatchObject({ code: "CANCELLED" });
    resolveBegin?.({ authorizationUrl: "https://auth.example.com/authorize", state: "late" });
    await waitFor(() => (vault.abandonOAuth as ReturnType<typeof vi.fn>).mock.calls.length === 1);
    expect(vault.abandonOAuth).toHaveBeenCalledWith("late");
  });

  it("refuses a non-http authorization URL and closes the popup when beginOAuth fails", async () => {
    const { popup } = fakePopup();
    const bad: OAuthVault = {
      beginOAuth: () => Promise.resolve({ authorizationUrl: "javascript:alert(1)", state: "s" }),
      completeOAuth: vi.fn(),
      abandonOAuth: vi.fn(),
    };
    await expect(authorizeInPopup({ vault: bad, connectionId: "c", serverUrl: MCP_URL, openWindow: () => popup })).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
    });
    expect(bad.abandonOAuth).toHaveBeenCalledWith("s");

    const failing: OAuthVault = {
      beginOAuth: () => Promise.reject(new ConnectorError("CONNECTION_FAILED", "nope")),
      completeOAuth: vi.fn(),
      abandonOAuth: vi.fn(),
    };
    const p2 = fakePopup();
    await expect(authorizeInPopup({ vault: failing, connectionId: "c", serverUrl: MCP_URL, openWindow: () => p2.popup })).rejects.toMatchObject({
      code: "CONNECTION_FAILED",
    });
    expect(p2.popup.close).toHaveBeenCalled();
  });

  it("surfaces completeOAuth errors (e.g. provider denial)", async () => {
    const { vault, popup, navigations, openWindow } = setup();
    const promise = authorizeInPopup({ vault, connectionId: "c1", serverUrl: MCP_URL, openWindow, detectClose: false });
    await waitFor(() => navigations.length === 1);
    const state = new URL(navigations[0] as string).searchParams.get("state");
    postFromPopup(popup, { type: OAUTH_CALLBACK_MESSAGE_TYPE, state, error: "access_denied", error_description: "no thanks" });
    const error = await promise.catch((e: unknown) => e);
    expect((error as ConnectorError).code).toBe("CANCELLED");
    expect((error as ConnectorError).message).toContain("no thanks");
  });

  it("passes scopes, client id and a custom redirect URI to the vault", async () => {
    const begin = vi.fn(() => Promise.resolve({ authorizationUrl: "https://auth.example.com/authorize", state: "s" }));
    const vault: OAuthVault = { beginOAuth: begin, completeOAuth: vi.fn(() => Promise.resolve({ connectionId: "c" })), abandonOAuth: vi.fn() };
    const { popup } = fakePopup();
    const promise = authorizeInPopup({
      vault,
      connectionId: "c",
      serverUrl: MCP_URL,
      openWindow: () => popup,
      scopes: ["a"],
      clientId: "cid",
      redirectUri: "https://x.test/cb",
      detectClose: false,
    });
    await waitFor(() => begin.mock.calls.length === 1);
    expect(begin).toHaveBeenCalledWith(expect.objectContaining({ scopes: ["a"], clientId: "cid", redirectUri: "https://x.test/cb" }));
    await new Promise((r) => setTimeout(r, 0));
    postFromPopup(popup, { type: OAUTH_CALLBACK_MESSAGE_TYPE, state: "s", code: "c" });
    await expect(promise).resolves.toEqual({});
  });
});

describe("parseCallbackMessage", () => {
  it("accepts only well-formed callback messages", () => {
    expect(parseCallbackMessage(null)).toBeUndefined();
    expect(parseCallbackMessage({ type: "x", state: "s" })).toBeUndefined();
    expect(parseCallbackMessage({ type: OAUTH_CALLBACK_MESSAGE_TYPE })).toBeUndefined();
    expect(parseCallbackMessage({ type: OAUTH_CALLBACK_MESSAGE_TYPE, state: "s", code: 5, iss: "i", error: "e", error_description: "d" })).toEqual({
      state: "s",
      iss: "i",
      error: "e",
      errorDescription: "d",
    });
    expect(parseCallbackMessage({ type: OAUTH_CALLBACK_MESSAGE_TYPE, state: "s".repeat(10_000) })?.state).toHaveLength(4096);
  });
});

describe("credential isolation in the browser environment", () => {
  it("leaves no credential in localStorage, sessionStorage, IndexedDB, cookies or window globals", async () => {
    const provider = createMockProvider({ expiresIn: 3600 });
    const vault = createInProcessVault(createVaultCore({ fetch: provider.fetch }));
    await vault.store("k", { kind: "api_key", secret: API_KEY, header: { name: "Authorization", scheme: "Bearer" }, allowedOrigins: [MCP_ORIGIN] });
    const begun = await vault.beginOAuth({ connectionId: "o", serverUrl: MCP_URL, redirectUri: defaultRedirectUri() });
    const cb = await provider.approve(begun.authorizationUrl);
    await vault.completeOAuth({ state: cb.state, code: cb.code });
    const secrets = [API_KEY, ...provider.validAccess, ...provider.validRefresh];
    expect(secrets.length).toBeGreaterThan(2);

    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
    const idb = (globalThis as { indexedDB?: { databases?: () => Promise<unknown[]> } }).indexedDB;
    if (idb?.databases !== undefined) await expect(idb.databases()).resolves.toEqual([]);

    const seen = new WeakSet<object>();
    const scan = (value: unknown, depth: number): string => {
      if (typeof value === "string") return value;
      if (value === null || typeof value !== "object" || depth > 2 || seen.has(value)) return "";
      seen.add(value);
      let out = "";
      for (const key of Object.keys(value)) {
        try {
          out += scan((value as Record<string, unknown>)[key], depth + 1);
        } catch {
          // Inaccessible property.
        }
      }
      return out;
    };
    const windowText = () =>
      Object.getOwnPropertyNames(window)
        .map((name) => {
          try {
            return scan((window as unknown as Record<string, unknown>)[name], 0);
          } catch {
            return "";
          }
        })
        .join("\n");
    const text = windowText();
    for (const secret of secrets) expect(text).not.toContain(secret);
    // Positive control: the scan does find a secret placed on a window global.
    (window as unknown as Record<string, unknown>).__leakProbe = { nested: { value: API_KEY } };
    try {
      expect(windowText()).toContain(API_KEY);
    } finally {
      delete (window as unknown as Record<string, unknown>).__leakProbe;
    }
  });
});
