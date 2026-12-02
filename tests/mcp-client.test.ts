import { describe, expect, it, vi } from "vitest";
import { createMcpProtocolHandler } from "../src/agent/mcp/worker";
import { McpClient } from "../src/agent/mcp/client";
import type { McpWorkerRequest, McpWorkerResponse } from "../src/agent/mcp/protocol";

function response(payload: unknown, headers: Record<string, string> = {}): Response { return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json", ...headers } }); }
function fakeWorker() {
  return { onmessage: null as ((event: MessageEvent<McpWorkerResponse>) => void) | null, onerror: null as (() => void) | null,
    postMessage: vi.fn(), terminate: vi.fn(), send(message: McpWorkerResponse) { this.onmessage?.({ data: message } as MessageEvent<McpWorkerResponse>); } };
}

describe("MCP worker protocol handler", () => {
  it("initializes and sends tools/list and tools/call with protected transport headers", async () => {
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.method === "initialize") return response({ jsonrpc: "2.0", id: body.id, result: {} }, { "Mcp-Session-Id": "session" });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      return response({ jsonrpc: "2.0", id: body.id, result: body.method === "tools/list" ? { tools: [] } : { content: [{ text: "ok" }] } });
    });
    const messages: McpWorkerResponse[] = []; const handle = createMcpProtocolHandler(fetcher, (message) => messages.push(message));
    await handle({ type: "connect", url: "https://mcp.example", headers: { Authorization: "Bearer token", Accept: "bad", "Content-Type": "bad", "Mcp-Session-Id": "bad" } });
    await handle({ type: "list", requestId: "1" }); await handle({ type: "call", requestId: "2", name: "hello", arguments: { x: 1 } });
    expect(messages.map((message) => message.type)).toEqual(["connected", "result", "result"]);
    expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body)).method).toBe("tools/list");
    expect(JSON.parse(String(fetcher.mock.calls[3][1]?.body)).params).toEqual({ name: "hello", arguments: { x: 1 } });
    expect(fetcher.mock.calls[2][1]?.headers).toMatchObject({ Accept: "application/json, text/event-stream", "Content-Type": "application/json", "Mcp-Session-Id": "session" });
  });
  it("incrementally reads SSE until matching RPC id and rejects mismatched envelopes", async () => {
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.method === "initialize") return response({ jsonrpc: "2.0", id: body.id, result: {} });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      const chunks = [`data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id + 100, result: "wrong" })}\n\n`, `data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: "right" })}\n\n`];
      return new Response(new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)); controller.close(); } }), { headers: { "content-type": "text/event-stream" } });
    });
    const messages: McpWorkerResponse[] = []; const handle = createMcpProtocolHandler(fetcher, (message) => messages.push(message));
    await handle({ type: "connect", url: "https://mcp.example" }); await handle({ type: "list", requestId: "x" });
    expect(messages.at(-1)).toMatchObject({ type: "result", result: "right" });
    fetcher.mockImplementation(async (_url, init) => { const body = JSON.parse(String(init?.body)); return response({ jsonrpc: "2.0", id: body.id + 1, result: {} }); });
    await handle({ type: "list", requestId: "bad-id" }); expect(messages.at(-1)).toMatchObject({ type: "error", requestId: "bad-id" });
  });
  it("rejects failed initialized notification and reports RPC error envelopes", async () => {
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => { const body = JSON.parse(String(init?.body)); if (body.method === "initialize") return response({ jsonrpc: "2.0", id: body.id, result: {} }); return new Response(null, { status: body.method === "notifications/initialized" ? 503 : 200 }); });
    const messages: McpWorkerResponse[] = []; const handle = createMcpProtocolHandler(fetcher, (message) => messages.push(message));
    await handle({ type: "connect", url: "https://mcp.example" }); expect(messages.at(-1)).toMatchObject({ type: "error", message: expect.stringContaining("503") });
    fetcher.mockImplementation(async (_url, init) => { const body = JSON.parse(String(init?.body)); if (body.method === "initialize") return response({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26" } }); if (body.method === "notifications/initialized") return new Response(null, { status: 202 }); return response({ jsonrpc: "2.0", id: body.id, error: { code: -1, message: "nope" } }); });
    await handle({ type: "connect", url: "https://mcp.example" }); await handle({ type: "list", requestId: "err" });
    expect(messages.at(-1)).toMatchObject({ type: "error", message: expect.stringContaining("nope") });
  });
  it("aborts cancelled requests and rejects commands after disconnect", async () => {
    let signal: AbortSignal | undefined;
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => { const body = JSON.parse(String(init?.body)); if (body.method === "initialize") return response({ jsonrpc: "2.0", id: body.id, result: {} }); if (body.method === "notifications/initialized") return new Response(null, { status: 202 }); signal = init?.signal as AbortSignal; return await new Promise<Response>((_resolve, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))); });
    const messages: McpWorkerResponse[] = []; const handle = createMcpProtocolHandler(fetcher, (message) => messages.push(message));
    await handle({ type: "connect", url: "https://mcp.example" }); const running = handle({ type: "list", requestId: "cancel-me" }); await Promise.resolve();
    await handle({ type: "cancel", requestId: "cancel-me" }); await running; expect(signal?.aborted).toBe(true); expect(messages.some((message) => message.type === "error")).toBe(true);
    await handle({ type: "disconnect" }); await handle({ type: "list", requestId: "after" }); expect(messages.at(-1)).toMatchObject({ type: "error", requestId: "after" });
  });
});

describe("McpClient lifecycle", () => {
  it("rejects conflicting endpoint, settles signal cancellation, and ignores late replies", async () => {
    const worker = fakeWorker(); const client = new McpClient(() => worker as unknown as Worker); const connecting = client.connect("https://one.example");
    await expect(client.connect("https://two.example")).rejects.toThrow("different URL"); worker.send({ type: "connected" }); await connecting;
    const controller = new AbortController(); const request = client.list(controller.signal); controller.abort(); await expect(request).rejects.toMatchObject({ name: "AbortError" });
    worker.send({ type: "result", requestId: "1", result: "late" }); expect(worker.postMessage.mock.calls.some((call) => (call[0] as McpWorkerRequest).type === "cancel")).toBe(true);
  });
  it("times out connection, terminates worker, and ignores late connected messages", async () => {
    vi.useFakeTimers(); const worker = fakeWorker(); const client = new McpClient(() => worker as unknown as Worker); const connecting = client.connect("https://one.example");
    const expectation = expect(connecting).rejects.toThrow("timed out"); await vi.advanceTimersByTimeAsync(15000); await expectation;
    expect(worker.terminate).toHaveBeenCalledOnce(); worker.send({ type: "connected" }); await expect(client.list()).rejects.toThrow("not connected"); vi.useRealTimers();
  });
  it("rejects a pending connection and in-flight requests if the worker fails", async () => {
    const worker = fakeWorker(); const client = new McpClient(() => worker as unknown as Worker);
    const connecting = client.connect("https://one.example"); client.disconnect();
    await expect(connecting).rejects.toThrow("disconnected");
    const nextWorker = fakeWorker(); const live = new McpClient(() => nextWorker as unknown as Worker);
    const connected = live.connect("https://one.example"); nextWorker.send({ type: "connected" }); await connected;
    const request = live.list(); nextWorker.onerror?.();
    await expect(request).rejects.toThrow("worker failed");
    expect(nextWorker.terminate).toHaveBeenCalledOnce();
  });
});
