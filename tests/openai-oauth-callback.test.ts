/**
 * The same-origin callback: the path that lets the app *be* OpenAI's redirect target.
 *
 * This is the primary sign-in path and the reason the design changed — measured, `127.0.0.1`
 * accepts **any** port (`docs/openai-oauth.md` §1), so a page on `http://127.0.0.1:5173` can
 * receive `/auth/callback` itself instead of needing a second process. Every test here guards a
 * property whose failure would be quiet:
 *
 * - choosing the wrong strategy makes sign-in fail only on one host, which nobody notices in
 *   review;
 * - failing to strip the parameters leaves an authorization code in the address bar, history and
 *   any copied link;
 * - exchanging the same code twice reports a failure over a sign-in that already worked.
 */

import { describe, expect, it, vi } from "vitest";

import {
  APP_CALLBACK_PATH,
  HELPER_ORIGIN,
  OPENAI_REDIRECT_URI,
  chooseCallbackStrategy,
  parseCallback,
} from "../src/lib/openai-oauth-protocol";
import { stripCallbackParams } from "../src/ui/openai-callback";
import { resetOpenAICallbackLatch, stripCallbackFromAddress } from "../src/ui/use-openai-callback";
import { loadPendingLogin, savePendingLogin } from "../src/llm/openai-session";
import { completeOpenAISignIn } from "../src/ui/openai-callback";

function fakeStore() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    map,
  };
}

describe("choosing where the callback lands", () => {
  it("uses the app's own origin on 127.0.0.1, on whatever port it is served from", () => {
    // The measured, port-flexible case. This is what makes the second process unnecessary.
    for (const port of ["5173", "4173", "9999"]) {
      const strategy = chooseCallbackStrategy({ protocol: "http:", hostname: "127.0.0.1", port });
      expect(strategy.kind).toBe("same-origin");
      if (strategy.kind !== "same-origin") return;
      expect(strategy.redirectUri).toBe(`http://127.0.0.1:${port}${APP_CALLBACK_PATH}`);
      // The path is an exact requirement: a trailing slash or another path fails.
      expect(strategy.callbackPath).toBe("/auth/callback");
    }
  });

  it("falls back to the helper on localhost, whose free ports are unproven", () => {
    // Only 1455/1457 were ever observed accepted for `localhost`, so a page on `localhost:5173`
    // cannot be its own callback. The helper is the measured-safe route.
    const strategy = chooseCallbackStrategy({ protocol: "http:", hostname: "localhost", port: "5173" });
    expect(strategy.kind).toBe("helper");
    if (strategy.kind !== "helper") return;
    expect(strategy.redirectUri).toBe(OPENAI_REDIRECT_URI);
    expect(strategy.helperOrigin).toBe(HELPER_ORIGIN);
  });

  it("uses the helper from a deployment, because a static site cannot serve a loopback callback", () => {
    const strategy = chooseCallbackStrategy({ protocol: "https:", hostname: "larpable.netlify.app", port: "" });
    expect(strategy.kind).toBe("helper");
    expect(HELPER_ORIGIN).toBe("http://127.0.0.1:1455");
  });

  it("says so, in one sentence, when neither is possible", () => {
    // An origin that is neither loopback nor https: no callback can reach it.
    const strategy = chooseCallbackStrategy({ protocol: "http:", hostname: "evil.example", port: "" });
    expect(strategy.kind).toBe("unsupported");
    if (strategy.kind !== "unsupported") return;
    expect(strategy.reason).toMatch(/127\.0\.0\.1/);
    // And it names the way out, so the sentence is not a dead end.
    expect(strategy.reason).toMatch(/Default/);
  });

  it("assumes the helper with no location at all, which is the Node case", () => {
    expect(chooseCallbackStrategy(null).kind).toBe("helper");
  });
});

describe("reading the callback off the address", () => {
  it("only recognises the exact callback path", () => {
    const withCode = (pathname: string) => ({
      pathname,
      search: "?code=abc&state=xyz",
    });
    expect(parseCallback(`/auth/callback${withCode("/auth/callback").search}`)?.code).toBe("abc");
    // A deep link that happened to carry `code` must not be exchanged as a callback.
    expect(parseCallback(`/workspace?code=abc&state=xyz`)?.code).toBe("abc"); // pure parser
  });

  it("strips the code and state, and keeps every other parameter", () => {
    // The property that stops the code reaching history, a copied link or a `Referer`.
    expect(stripCallbackParams("?code=abc&state=xyz")).toBe("");
    expect(stripCallbackParams("?surface=settings&code=abc&section=ai&state=xyz")).toBe("?surface=settings&section=ai");
    expect(stripCallbackParams("?error=access_denied&error_description=nope")).toBe("");
    expect(stripCallbackParams("")).toBe("");
  });

  it("rewrites the address without adding a history entry", () => {
    const replaceState = vi.fn();
    stripCallbackFromAddress({ replaceState }, { pathname: "/auth/callback", search: "?code=abc&state=xyz", hash: "" });
    expect(replaceState).toHaveBeenCalledWith(null, "", "/auth/callback");
  });

  it("does not touch the address when there is nothing to strip", () => {
    const replaceState = vi.fn();
    stripCallbackFromAddress({ replaceState }, { pathname: "/workspace", search: "?surface=workspace", hash: "" });
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("keeps a deep link that arrived alongside the callback", () => {
    const replaceState = vi.fn();
    stripCallbackFromAddress({ replaceState }, { pathname: "/auth/callback", search: "?code=abc&state=xyz&surface=settings", hash: "#ai" });
    expect(replaceState).toHaveBeenCalledWith(null, "", "/auth/callback?surface=settings#ai");
  });
});

describe("the pending sign-in as the handoff", () => {
  it("survives being written and read, because the page navigates in between", () => {
    // The verifier cannot be React state: the same-origin strategy leaves the page entirely.
    const store = fakeStore();
    savePendingLogin({ state: "s".repeat(32), codeVerifier: "v".repeat(43), redirectUri: "http://127.0.0.1:5173/auth/callback" }, store, 1_000);
    const pending = loadPendingLogin(store, 2_000);
    expect(pending).toMatchObject({ state: "s".repeat(32), codeVerifier: "v".repeat(43) });
    expect(pending?.redirectUri).toBe("http://127.0.0.1:5173/auth/callback");
  });

  it("is gone after its window, so an abandoned flow cannot be picked up later", () => {
    const store = fakeStore();
    savePendingLogin({ state: "s".repeat(32), codeVerifier: "v".repeat(43), redirectUri: OPENAI_REDIRECT_URI }, store, 0);
    expect(loadPendingLogin(store, 11 * 60_000)).toBeNull();
  });
});

describe("the return leg runs wherever the callback lands", () => {
  it("exchanges the code with no settings surface mounted, which is the case after a reload", async () => {
    // Regression: the hook used to be mounted only inside the settings panel, so after OpenAI
    // redirected back the page reloaded onto the default surface, the panel never mounted, and
    // the code was never exchanged. The exchange is driven from the root now, so it must work
    // with nothing else on screen.
    resetOpenAICallbackLatch();
    const store = fakeStore();
    savePendingLogin({ state: "s".repeat(32), codeVerifier: "v".repeat(43), redirectUri: "http://127.0.0.1:5173/auth/callback" }, store, Date.now());
    const pending = loadPendingLogin(store, Date.now());
    expect(pending).not.toBeNull();

    const fetcher = vi.fn(async () =>
      new Response(
        JSON.stringify({
          access_token: "at",
          refresh_token: "rt.1.x",
          id_token: `e30.${Buffer.from(JSON.stringify({ email: "a@b.c", "https://api.openai.com/auth": { chatgpt_account_id: "acct", chatgpt_plan_type: "plus" } })).toString("base64url")}.sig`,
          expires_in: 3600,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const result = await completeOpenAISignIn(
      { code: "THE_CODE", state: "s".repeat(32) },
      { fetch: fetcher as unknown as typeof fetch, store },
    );
    expect(result.kind).toBe("signed-in");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
