import { describe, expect, it } from "vitest";

import {
  GuestConnectError,
  assertGuestPort,
  guestConnectFrom,
  isValidGuestPort,
  toGuestConnectError,
  unsupportedGuestConnect,
} from "../../src/env/guest-connect";
import { fakeSocketPair } from "./fake-socket";

describe("port validation", () => {
  it("accepts integers 1–65535 only", () => {
    expect(isValidGuestPort(1)).toBe(true);
    expect(isValidGuestPort(65_535)).toBe(true);
    for (const bad of [0, 65_536, -80, 80.5, Number.NaN, Infinity, "80", null]) {
      expect(isValidGuestPort(bad)).toBe(false);
    }
    expect(assertGuestPort(3000)).toBe(3000);
    expect(() => assertGuestPort("3000")).toThrow(GuestConnectError);
    try {
      assertGuestPort(0);
    } catch (error) {
      expect((error as GuestConnectError).code).toBe("invalid-port");
      expect((error as GuestConnectError).port).toBeNull();
    }
  });
});

describe("toGuestConnectError", () => {
  it.each([
    ["ECONNREFUSED", "connection-refused", "Nothing is listening on port 3000"],
    ["ETIMEDOUT", "timeout", "did not accept a connection to port 3000"],
    ["ABORTED", "aborted", "was cancelled"],
    ["ECONNRESET", "reset", "reset the connection"],
    ["ECONNABORTED", "reset", "reset the connection"],
    ["EREMOTE", "failed", "Could not connect to port 3000"],
  ])("maps unkernel's %s to %s", (raw, code, sentence) => {
    const error = toGuestConnectError(Object.assign(new Error("kwtty says no"), { code: raw }), 3000);
    expect(error.code).toBe(code);
    expect(error.port).toBe(3000);
    expect(error.message).toContain(sentence);
    expect(error.cause).toBeInstanceOf(Error);
  });

  it("recognises DOM abort and timeout errors and non-errors", () => {
    expect(toGuestConnectError(Object.assign(new Error("x"), { name: "AbortError" }), 1).code).toBe("aborted");
    expect(toGuestConnectError(Object.assign(new Error("x"), { name: "TimeoutError" }), 1).code).toBe("timeout");
    expect(toGuestConnectError("plain string", 1)).toMatchObject({ code: "failed", message: expect.stringContaining("plain string") });
    const own = new GuestConnectError("unsupported", "no", 1);
    expect(toGuestConnectError(own, 1)).toBe(own);
  });
});

describe("guestConnectFrom", () => {
  it("passes port, timeout and signal through and returns the socket", async () => {
    const pair = fakeSocketPair(3000);
    const seen: unknown[] = [];
    const connect = guestConnectFrom((port, opts) => {
      seen.push([port, opts]);
      return Promise.resolve(pair.socket);
    });
    const signal = new AbortController().signal;
    expect(await connect(3000, { signal, timeoutMs: 100 })).toBe(pair.socket);
    expect(await connect(3000)).toBe(pair.socket);
    expect(seen).toEqual([
      [3000, { timeout: 100, signal }],
      [3000, {}],
    ]);
  });

  it("refuses an aborted signal and a bad port without calling the kernel", async () => {
    let calls = 0;
    const connect = guestConnectFrom(() => {
      calls += 1;
      return Promise.reject(new Error("unreachable"));
    });
    const controller = new AbortController();
    controller.abort();
    await expect(connect(3000, { signal: controller.signal })).rejects.toMatchObject({ code: "aborted" });
    await expect(connect(99_999)).rejects.toMatchObject({ code: "invalid-port" });
    expect(calls).toBe(0);
  });

  it("translates the kernel's failures", async () => {
    const connect = guestConnectFrom(() => Promise.reject(Object.assign(new Error("refused"), { code: "ECONNREFUSED" })));
    await expect(connect(5173)).rejects.toMatchObject({ code: "connection-refused", port: 5173 });
  });
});

describe("unsupportedGuestConnect", () => {
  it("rejects every valid port with unsupported and invalid ones with invalid-port", async () => {
    const connect = unsupportedGuestConnect("no vsock");
    await expect(connect(3000)).rejects.toMatchObject({ code: "unsupported", message: "no vsock", port: 3000 });
    await expect(connect(0)).rejects.toMatchObject({ code: "invalid-port" });
  });
});
