/** Browser MCP support: Streamable HTTP (2025-03-26) only. Browser workers cannot spawn
 * stdio processes; remote endpoints must permit CORS. Optional authorization headers are sent
 * directly by the worker and are never persisted by this client.
 */
export const MCP_PROTOCOL_VERSION = "2025-03-26" as const;
export const MCP_TRANSPORT = "streamable-http" as const;

export type JsonRpcId = number | string;
export interface JsonRpcRequest { jsonrpc: "2.0"; id: JsonRpcId; method: string; params?: Record<string, unknown> }
export interface JsonRpcSuccess { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
export interface JsonRpcFailure { jsonrpc: "2.0"; id: JsonRpcId; error: { code: number; message: string; data?: unknown } }
export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;
export type McpWorkerRequest =
  | { type: "connect"; url: string; headers?: Record<string, string> }
  | { type: "list"; requestId: string }
  | { type: "call"; requestId: string; name: string; arguments?: Record<string, unknown> }
  | { type: "cancel"; requestId: string }
  | { type: "disconnect" };
export type McpWorkerResponse =
  | { type: "connected"; sessionId?: string }
  | { type: "result"; requestId: string; result: unknown }
  | { type: "error"; requestId?: string; message: string }
  | { type: "disconnected" };
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
