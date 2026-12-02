import { describe, expect, it } from "vitest";

import { installPortGateway } from "../../src/gateway/install";
import type { PreviewWorkerContainer, PreviewWorkerRegistration } from "../../src/preview/client";
import { fakeConnect } from "./fake-socket";

function containerWith(register: PreviewWorkerContainer["register"]) {
  const listeners = new Set<unknown>();
  const container: PreviewWorkerContainer = {
    register,
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  };
  return { container, listeners };
}

const activeRegistration: PreviewWorkerRegistration = {
  active: { postMessage: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined },
  installing: null,
  waiting: null,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};

describe("installPortGateway", () => {
  it("registers the worker, listens on its container and builds route URLs", async () => {
    const calls: unknown[] = [];
    const { container, listeners } = containerWith((url, options) => {
      calls.push([url, options]);
      return Promise.resolve(activeRegistration);
    });
    const result = await installPortGateway({ container, connect: fakeConnect().connect, isPortAllowed: () => true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(calls).toEqual([["/preview-sw.js", { scope: "/__preview__/", type: "module" }]]);
    expect(listeners.size).toBe(1);
    expect(result.urlFor(3000)).toBe("/__preview__/port-3000/");
    expect(result.urlFor(5173, "/about?x=1")).toBe("/__preview__/port-5173/about?x=1");
    result.gateway.dispose();
    expect(listeners.size).toBe(0);
  });

  it("explains a browser without service workers", async () => {
    const result = await installPortGateway({ container: null, connect: fakeConnect().connect });
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("no service worker") });
  });

  it("explains a failed registration and stops listening", async () => {
    const { container, listeners } = containerWith(() => Promise.reject(new Error("blocked by policy")));
    const result = await installPortGateway({ container, connect: fakeConnect().connect, onError: () => undefined });
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("blocked by policy") });
    expect(listeners.size).toBe(0);
  });
});

describe("installPortGateway: the WebSocket tunnel", () => {
  it("attaches the bridge to the given window and disposes it with the gateway", async () => {
    const { container } = containerWith(() => Promise.resolve(activeRegistration));
    const windowListeners = new Set<unknown>();
    const win = {
      location: { origin: "https://app.test" },
      addEventListener: (_type: "message", listener: unknown) => windowListeners.add(listener),
      removeEventListener: (_type: "message", listener: unknown) => windowListeners.delete(listener),
    };
    const result = await installPortGateway({ container, connect: fakeConnect().connect, window: win, isPortAllowed: () => true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(windowListeners.size).toBe(1);
    expect(result.gateway.webSockets?.active()).toBe(0);
    expect(result.gateway.closePort(3000)).toBe(0);
    expect(result.gateway.answered()).toBe(0);
    expect(result.gateway.failures()).toEqual([]);
    result.gateway.dispose();
    expect(windowListeners.size).toBe(0);
  });

  it("has no tunnel without a window", async () => {
    const { container } = containerWith(() => Promise.resolve(activeRegistration));
    const result = await installPortGateway({ container, connect: fakeConnect().connect, window: null });
    expect(result.ok && result.gateway.webSockets).toBe(null);
    if (result.ok) expect(result.gateway.closePort(1)).toBe(0);
  });
});
