import { describe, expect, it } from "vitest";

import { createHttpProbe } from "../../src/ports/http-probe";
import { fakeConnect, type FakeServer } from "../gateway/fake-socket";

const signal = () => new AbortController().signal;

function answer(text: string, end = true) {
  return async (server: FakeServer) => {
    await server.request();
    server.send(text);
    if (end) server.end();
  };
}

describe("createHttpProbe", () => {
  it("sends HEAD / and classifies a status line as http (any status)", async () => {
    const guest = fakeConnect(answer("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n"));
    const result = await createHttpProbe(guest.connect)(3000, { timeoutMs: 2000, signal: signal() });
    expect(result).toEqual({ reachable: true, statusLine: "HTTP/1.1 404 Not Found", protocol: "http" });
    expect(guest.servers[0]!.written()).toMatch(/^HEAD \/ HTTP\/1\.1\r\n/);
  });

  it("reports connection refused as not reachable", async () => {
    const guest = fakeConnect(undefined, { refuse: [3999] });
    const result = await createHttpProbe(guest.connect)(3999, { timeoutMs: 2000, signal: signal() });
    expect(result).toEqual({ reachable: false });
  });

  it("classifies a non-HTTP answer as unknown, never http", async () => {
    const guest = fakeConnect(answer("-ERR unknown command 'HEAD'\r\n"));
    const result = await createHttpProbe(guest.connect)(6379, { timeoutMs: 2000, signal: signal() });
    expect(result.reachable).toBe(true);
    expect(result.protocol).toBe("unknown");
  });

  it("treats a server that closes without answering as unknown", async () => {
    const guest = fakeConnect(async (server) => {
      await server.request();
      server.end();
    });
    const result = await createHttpProbe(guest.connect)(5432, { timeoutMs: 2000, signal: signal() });
    expect(result).toMatchObject({ reachable: true, protocol: "unknown" });
  });

  it("throws on a timeout so discovery probes again later (a cold dev server is not 'not HTTP')", async () => {
    const guest = fakeConnect(async (server) => {
      await server.request();
    });
    await expect(createHttpProbe(guest.connect)(3000, { timeoutMs: 400, signal: signal() })).rejects.toMatchObject({
      code: "timeout",
    });
  });
});
