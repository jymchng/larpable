import { MCP_PROTOCOL_VERSION, type FetchLike, type JsonRpcId, type McpWorkerRequest, type McpWorkerResponse } from "./protocol";

/** Incrementally reads SSE until the matching JSON-RPC response arrives. Reader cancellation
 * and the fetch AbortSignal ensure abandoning a call also closes its remote stream. */
async function readRpcResponse(response: Response, expectedId: JsonRpcId, signal: AbortSignal): Promise<unknown> {
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  let payload: unknown;
  if (contentType.includes("text/event-stream")) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("MCP SSE response has no body");
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        let delimiter: RegExpExecArray | null;
        while ((delimiter = /\r?\n\r?\n/.exec(buffer))) {
          const event = buffer.slice(0, delimiter.index); buffer = buffer.slice(delimiter.index + delimiter[0].length);
          const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
          if (!data || data === "[DONE]") continue;
          const candidate: unknown = JSON.parse(data);
          if (candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === expectedId) { payload = candidate; await reader.cancel(); return validateResponse(payload, expectedId); }
        }
        if (done) break;
      }
    } finally { try { await reader.cancel(); } catch { /* already closed */ } }
    throw new Error("MCP SSE ended without a matching JSON-RPC response");
  }
  const text = await response.text();
  if (!text) throw new Error("MCP response did not contain a JSON-RPC response");
  payload = JSON.parse(text);
  return validateResponse(payload, expectedId);
}

function validateResponse(value: unknown, id: JsonRpcId): unknown {
  if (!value || typeof value !== "object") throw new Error("Invalid JSON-RPC response envelope");
  const envelope = value as Record<string, unknown>;
  if (envelope.jsonrpc !== "2.0" || envelope.id !== id) throw new Error("JSON-RPC response id/version mismatch");
  if (Object.prototype.hasOwnProperty.call(envelope, "error")) {
    const rpcError = envelope.error;
    if (!rpcError || typeof rpcError !== "object" || typeof (rpcError as Record<string, unknown>).code !== "number" || typeof (rpcError as Record<string, unknown>).message !== "string") throw new Error("Invalid JSON-RPC error object");
    throw new Error(`JSON-RPC ${String((rpcError as { code: number }).code)}: ${(rpcError as { message: string }).message}`);
  }
  if (!Object.prototype.hasOwnProperty.call(envelope, "result")) throw new Error("JSON-RPC response has neither result nor error");
  return envelope.result;
}

export function createMcpProtocolHandler(fetcher: FetchLike, emit: (message: McpWorkerResponse) => void) {
  let url: string | undefined;
  let headers: Record<string, string> = {};
  let sessionId: string | undefined;
  let nextId = 1;
  let protocolVersion = MCP_PROTOCOL_VERSION;
  let closed = false;
  let initialized = false;
  let connectionController: AbortController | undefined;
  const pending = new Map<string, AbortController>();
  const postHeaders = () => {
    const protectedNames = new Set(["accept", "content-type", "mcp-session-id", "mcp-protocol-version"]);
    const custom = Object.fromEntries(Object.entries(headers).filter(([name]) => !protectedNames.has(name.toLowerCase())));
    return { ...custom, Accept: "application/json, text/event-stream", "Content-Type": "application/json", "MCP-Protocol-Version": protocolVersion, ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}) };
  };
  const rpc = async (method: string, params?: Record<string, unknown>, requestId?: string, suppliedController?: AbortController) => {
    if (!url || closed) throw new Error("MCP client is not connected");
    if (!initialized && method !== "initialize") throw new Error("MCP client is not initialized");
    const controller = suppliedController ?? new AbortController(); const id = nextId++;
    if (requestId) pending.set(requestId, controller);
    try {
      const response = await fetcher(url, { method: "POST", headers: postHeaders(), body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }), signal: controller.signal });
      if (!response.ok) throw new Error(`MCP HTTP ${response.status} ${response.statusText}`);
      const sid = response.headers.get("Mcp-Session-Id"); if (sid) sessionId = sid;
      return await readRpcResponse(response, id, controller.signal);
    } finally { if (requestId) pending.delete(requestId); }
  };
  return async (message: McpWorkerRequest): Promise<void> => {
    try {
      if (message.type === "connect") {
        closed = false; initialized = false; sessionId = undefined; protocolVersion = MCP_PROTOCOL_VERSION; url = message.url; headers = message.headers ?? {};
        const activeUrl = url; const controller = new AbortController(); connectionController = controller;
        const negotiated = await rpc("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "browser-mcp-client", version: "1.0.0" } }, undefined, controller) as { protocolVersion?: unknown };
        if (closed || connectionController !== controller || url !== activeUrl) return;
        if (typeof negotiated?.protocolVersion === "string") protocolVersion = negotiated.protocolVersion;
        const response = await fetcher(activeUrl, { method: "POST", headers: postHeaders(), body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), signal: controller.signal });
        if (!response.ok) throw new Error(`MCP notification HTTP ${response.status} ${response.statusText}`);
        if (closed || connectionController !== controller || url !== activeUrl) return;
        initialized = true; connectionController = undefined;
        emit({ type: "connected", ...(sessionId ? { sessionId } : {}) }); return;
      }
      if (message.type === "disconnect") { closed = true; initialized = false; connectionController?.abort(); connectionController = undefined; pending.forEach((controller) => controller.abort()); pending.clear(); url = undefined; sessionId = undefined; emit({ type: "disconnected" }); return; }
      if (message.type === "cancel") { pending.get(message.requestId)?.abort(); return; }
      const result = message.type === "list" ? await rpc("tools/list", undefined, message.requestId) : await rpc("tools/call", { name: message.name, arguments: message.arguments ?? {} }, message.requestId);
      emit({ type: "result", requestId: message.requestId, result });
    } catch (error) { emit({ type: "error", requestId: "requestId" in message ? message.requestId : undefined, message: error instanceof Error ? error.message : String(error) }); }
  };
}

const scope = globalThis as typeof globalThis & { onmessage?: (event: MessageEvent<McpWorkerRequest>) => void; postMessage?: (message: McpWorkerResponse) => void };
if (typeof scope.postMessage === "function" && typeof scope.document === "undefined") {
  const handler = createMcpProtocolHandler((input, init) => fetch(input, init), (message) => scope.postMessage?.(message));
  scope.onmessage = (event) => { void handler(event.data); };
}
