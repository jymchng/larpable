/**
 * The MCP connector client (PRD 05 §8.2–§8.5), built on the official SDK.
 *
 * One instance serves one connection. It connects lazily: the first call performs the MCP
 * lifecycle (initialize, protocol-version negotiation, capability exchange, `initialized`) and
 * the session is reused afterwards. Concurrent first calls share one connect; a failed connect
 * is forgotten so the next call tries again. A session the server has forgotten (HTTP 404 on a
 * live session) is re-established once, transparently.
 *
 * What leaves this module is plain data: capability definitions, account identities and
 * {@link ClientCallResult}s. The SDK client, the transport and the connection's fetch never
 * appear on a returned value (PRD §8.4: "never directly expose MCP transport objects").
 *
 * Server output is untrusted. Names and descriptions are cleaned and bounded on the way in;
 * tool *results* are passed through as data (bounded by `maxContentChars` as a safety cap), and
 * the runtime frames them for the model as external content.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  CallToolResultSchema,
  GetPromptResultSchema,
  PaginatedResultSchema,
  ReadResourceResultSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { jsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/types.js";

import { ConnectorError } from "@/connectors/core/errors";
import type {
  AccountIdentity,
  CapabilityDefinition,
  ClientCallResult,
  ConnectionFetch,
  ConnectorClient,
} from "@/connectors/core/types";

import { capabilityFromMcpTool } from "./discovery";
import { cleanUntrustedText } from "./schemas";
import { createMcpTransport, isSessionNotFound, mapMcpError, parseServerUrl, type McpTransportHandle } from "./transport";

export interface McpClientOptions {
  serverUrl: string;
  fetch: ConnectionFetch;
  now?: () => number;
  /** Per-request timeout. Default 60 000 ms. */
  requestTimeoutMs?: number;
  /** Most tools accepted from one server. Default 200. */
  maxTools?: number;
  /** Safety cap on one result's text. Default 100 000 characters. */
  maxContentChars?: number;
}

export interface McpServerInfo {
  name: string;
  version: string;
  title?: string;
  protocolVersion?: string;
}

export interface McpDiscovery {
  capabilities: CapabilityDefinition[];
  rejected: { name: string; reason: string }[];
}

export interface McpConnectorClient extends ConnectorClient {
  /** Like `discover`, plus the tools that were refused and why. */
  discoverDetailed(signal?: AbortSignal): Promise<McpDiscovery>;
  /** The server's identity after initialize; null before the first successful connect. */
  serverInfo(): McpServerInfo | null;
  listResources(signal?: AbortSignal): Promise<readonly { uri: string; name: string; description?: string }[]>;
  readResource(uri: string, signal?: AbortSignal): Promise<ClientCallResult>;
  listPrompts(signal?: AbortSignal): Promise<readonly { name: string; description?: string }[]>;
  getPrompt(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<ClientCallResult>;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_TOOLS = 200;
export const DEFAULT_MAX_CONTENT_CHARS = 100_000;
/** Upper bound on pages of a list method (tools, resources, prompts), whatever the cursors say. */
export const MAX_LIST_PAGES = 50;
const MAX_LISTED_ITEMS = 500;

const CLIENT_INFO = { name: "larpable", version: "1.0.0" } as const;

/**
 * Tool output schemas are informational here (`structuredContent` is passed through, not
 * validated), so the SDK's default Ajv validator is replaced: compiling a server-supplied schema
 * would be untrusted code generation (`new Function`, blocked by a strict CSP) and a schema Ajv
 * cannot compile would fail the whole `tools/list`.
 */
const PASS_THROUGH_VALIDATOR: jsonSchemaValidator = {
  getValidator: () => (input: unknown) => ({ valid: true, data: input as never, errorMessage: undefined }),
};

interface Session {
  client: Client;
  handle: McpTransportHandle;
  info: McpServerInfo;
  capabilities: { tools: boolean; resources: boolean; prompts: boolean };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new ConnectorError("CANCELLED");
}

/** Resolve with `promise`, or reject with CANCELLED as soon as `signal` aborts. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new ConnectorError("CANCELLED"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

// ---------------------------------------------------------------------------------------------
// Result rendering
// ---------------------------------------------------------------------------------------------

function base64Bytes(data: unknown): number {
  if (typeof data !== "string") return 0;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

function oneLine(value: unknown, max: number): string {
  return typeof value === "string" ? cleanUntrustedText(value.replace(/\s+/g, " "), max) : "";
}

/** One MCP content block as text for the model. */
export function renderContentBlock(block: unknown): string {
  if (!isRecord(block)) return "";
  switch (block.type) {
    case "text":
      return typeof block.text === "string" ? block.text : "";
    case "image":
    case "audio":
      return `[${block.type}: ${oneLine(block.mimeType, 100) || "unknown type"}, ${String(base64Bytes(block.data))} bytes omitted]`;
    case "resource": {
      const resource = isRecord(block.resource) ? block.resource : {};
      if (typeof resource.text === "string") return resource.text;
      return `[binary resource ${oneLine(resource.uri, 500)}]`;
    }
    case "resource_link":
      return `[resource: ${oneLine(block.name, 200)} ${oneLine(block.uri, 500)}]`;
    default:
      return `[unsupported content: ${oneLine(block.type, 50) || "unknown"}]`;
  }
}

function boundContent(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n[truncated: ${String(text.length - max)} characters omitted]`;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------

export function createMcpClient(options: McpClientOptions): McpConnectorClient {
  const serverUrl = parseServerUrl(options.serverUrl);
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const maxTools = options.maxTools ?? DEFAULT_MAX_TOOLS;
  const maxContentChars = options.maxContentChars ?? DEFAULT_MAX_CONTENT_CHARS;

  let session: Session | null = null;
  let connecting: Promise<Session> | null = null;
  let closed = false;

  async function openSession(): Promise<Session> {
    const handle = createMcpTransport({
      serverUrl: serverUrl.href,
      fetch: options.fetch,
      requestTimeoutMs,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    const client = new Client(CLIENT_INFO, { capabilities: {}, jsonSchemaValidator: PASS_THROUGH_VALIDATOR });
    // Transport errors also reject the request that caused them; nothing to do here.
    client.onerror = () => undefined;
    try {
      await client.connect(handle.transport, { timeout: requestTimeoutMs });
    } catch (error) {
      await client.close().catch(() => undefined);
      throw mapMcpError(error, { phase: "connect", observations: handle.observations });
    }
    const version = client.getServerVersion();
    const capabilities = client.getServerCapabilities() ?? {};
    const name = oneLine(version?.name, 128) || serverUrl.host;
    const title = oneLine((version as { title?: unknown } | undefined)?.title, 128);
    const protocolVersion = handle.transport.protocolVersion;
    const info: McpServerInfo = {
      name,
      version: oneLine(version?.version, 64),
      ...(title === "" ? {} : { title }),
      ...(protocolVersion === undefined ? {} : { protocolVersion }),
    };
    const opened: Session = {
      client,
      handle,
      info,
      capabilities: {
        tools: capabilities.tools !== undefined,
        resources: capabilities.resources !== undefined,
        prompts: capabilities.prompts !== undefined,
      },
    };
    client.onclose = () => {
      if (session === opened) session = null;
    };
    return opened;
  }

  async function connect(signal: AbortSignal | undefined): Promise<Session> {
    if (closed) throw new ConnectorError("CONNECTION_FAILED", "This MCP client has been closed.");
    throwIfAborted(signal);
    if (session !== null) return session;
    if (connecting === null) {
      const attempt = openSession().then(
        (opened) => {
          if (connecting === attempt) connecting = null;
          if (closed) {
            void opened.client.close().catch(() => undefined);
            throw new ConnectorError("CONNECTION_FAILED", "This MCP client has been closed.");
          }
          session = opened;
          return opened;
        },
        (error: unknown) => {
          // A failed connect is not cached.
          if (connecting === attempt) connecting = null;
          throw error;
        },
      );
      connecting = attempt;
    }
    return raceAbort(connecting, signal);
  }

  function invalidate(stale: Session): void {
    if (session === stale) session = null;
    void stale.client.close().catch(() => undefined);
  }

  /** Run one request on the session, re-establishing a forgotten session once. */
  async function run<T>(signal: AbortSignal | undefined, operation: (current: Session) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      const current = await connect(signal);
      try {
        return await operation(current);
      } catch (error) {
        if (attempt === 0 && isSessionNotFound(error) && signal?.aborted !== true) {
          invalidate(current);
          continue;
        }
        throw mapMcpError(error, { phase: "request", signal, observations: current.handle.observations });
      }
    }
  }

  const requestOptions = (signal: AbortSignal | undefined): { timeout: number; signal?: AbortSignal } => ({
    timeout: requestTimeoutMs,
    ...(signal === undefined ? {} : { signal }),
  });

  /** Page through a list method (tools, resources, prompts), bounded in pages and items. */
  async function listAll(
    current: Session,
    method: "tools/list" | "resources/list" | "prompts/list",
    key: "tools" | "resources" | "prompts",
    limit: number,
    signal: AbortSignal | undefined,
  ): Promise<{ items: unknown[]; truncated: boolean }> {
    const items: unknown[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const result = await current.client.request(
        { method, params: cursor === undefined ? {} : { cursor } },
        PaginatedResultSchema,
        requestOptions(signal),
      );
      const pageItems = (result as Record<string, unknown>)[key];
      if (!Array.isArray(pageItems)) {
        throw new ConnectorError("INVALID_RESPONSE", `The MCP server's ${method} response has no "${key}" list.`);
      }
      for (const item of pageItems) {
        if (items.length >= limit) return { items, truncated: true };
        items.push(item);
      }
      const next = result.nextCursor;
      if (typeof next !== "string" || next === "" || seenCursors.has(next)) return { items, truncated: false };
      seenCursors.add(next);
      cursor = next;
    }
    return { items, truncated: true };
  }

  async function discoverDetailed(signal?: AbortSignal): Promise<McpDiscovery> {
    return run(signal, async (current) => {
      if (!current.capabilities.tools) return { capabilities: [], rejected: [] };
      // Read one past the limit so "exactly maxTools" is not reported as truncated.
      const { items, truncated } = await listAll(current, "tools/list", "tools", maxTools + 1, signal);
      const capabilities: CapabilityDefinition[] = [];
      const rejected: { name: string; reason: string }[] = [];
      const names = new Set<string>();
      for (const raw of items) {
        const converted = capabilityFromMcpTool(raw);
        if (!converted.ok) {
          rejected.push({ name: converted.name, reason: converted.reason });
          continue;
        }
        const { capability } = converted;
        if (names.has(capability.name)) {
          rejected.push({ name: capability.name, reason: "another tool already has this name" });
          continue;
        }
        if (capabilities.length >= maxTools) {
          rejected.push({ name: capability.name, reason: `the server offers more than ${String(maxTools)} tools` });
          continue;
        }
        names.add(capability.name);
        capabilities.push(capability);
      }
      if (truncated) {
        rejected.push({ name: "(more tools)", reason: `the server offers more than ${String(maxTools)} tools; the rest were not read` });
      }
      return { capabilities, rejected };
    });
  }

  async function execute(capability: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ClientCallResult> {
    return run(signal, async (current) => {
      if (!current.capabilities.tools) throw new ConnectorError("CAPABILITY_NOT_FOUND", "This MCP server offers no tools.");
      const result = await current.client.request(
        { method: "tools/call", params: { name: capability, arguments: args } },
        CallToolResultSchema,
        requestOptions(signal),
      );
      const blocks: unknown[] = Array.isArray(result.content) ? result.content : [];
      let text = blocks.map(renderContentBlock).filter((part) => part.length > 0).join("\n");
      const structured = isRecord(result.structuredContent) ? result.structuredContent : undefined;
      if (text === "" && structured !== undefined) text = safeJson(structured);
      return {
        content: boundContent(text, maxContentChars),
        ...(structured === undefined ? {} : { structuredContent: structured }),
        ...(result.isError === true ? { isError: true } : {}),
      };
    });
  }

  function requireCapability(current: Session, kind: "resources" | "prompts"): void {
    if (!current.capabilities[kind]) {
      throw new ConnectorError("CAPABILITY_NOT_FOUND", `This MCP server does not offer ${kind}.`);
    }
  }

  return {
    serverInfo: () => (session === null ? null : { ...session.info }),

    async identify(signal?: AbortSignal): Promise<AccountIdentity> {
      const current = await connect(signal);
      return {
        id: `${serverUrl.host}/${current.info.name}`,
        name: current.info.title ?? current.info.name,
      };
    },

    async discover(signal?: AbortSignal): Promise<CapabilityDefinition[]> {
      return (await discoverDetailed(signal)).capabilities;
    },

    discoverDetailed,
    execute,

    async listResources(signal?: AbortSignal) {
      return run(signal, async (current) => {
        requireCapability(current, "resources");
        const { items } = await listAll(current, "resources/list", "resources", MAX_LISTED_ITEMS, signal);
        const out: { uri: string; name: string; description?: string }[] = [];
        for (const item of items) {
          if (!isRecord(item) || typeof item.uri !== "string") continue;
          const uri = oneLine(item.uri, 2048);
          const name = oneLine(item.name, 200) || uri;
          const description = typeof item.description === "string" ? cleanUntrustedText(item.description, 1024) : "";
          out.push({ uri, name, ...(description === "" ? {} : { description }) });
        }
        return out;
      });
    },

    async readResource(uri: string, signal?: AbortSignal): Promise<ClientCallResult> {
      return run(signal, async (current) => {
        requireCapability(current, "resources");
        const result = await current.client.request(
          { method: "resources/read", params: { uri } },
          ReadResourceResultSchema,
          requestOptions(signal),
        );
        const text = result.contents
          .map((entry) =>
            "text" in entry && typeof entry.text === "string"
              ? entry.text
              : `[binary resource ${oneLine(entry.uri, 500)}${entry.mimeType === undefined ? "" : `, ${oneLine(entry.mimeType, 100)}`}]`,
          )
          .join("\n");
        return { content: boundContent(text, maxContentChars) };
      });
    },

    async listPrompts(signal?: AbortSignal) {
      return run(signal, async (current) => {
        requireCapability(current, "prompts");
        const { items } = await listAll(current, "prompts/list", "prompts", MAX_LISTED_ITEMS, signal);
        const out: { name: string; description?: string }[] = [];
        for (const item of items) {
          if (!isRecord(item) || typeof item.name !== "string") continue;
          const name = oneLine(item.name, 128);
          if (name === "") continue;
          const description = typeof item.description === "string" ? cleanUntrustedText(item.description, 1024) : "";
          out.push({ name, ...(description === "" ? {} : { description }) });
        }
        return out;
      });
    },

    async getPrompt(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<ClientCallResult> {
      return run(signal, async (current) => {
        requireCapability(current, "prompts");
        const result = await current.client.request(
          { method: "prompts/get", params: { name, arguments: args } },
          GetPromptResultSchema,
          requestOptions(signal),
        );
        const text = result.messages
          .map((message) => `${message.role}: ${renderContentBlock(message.content)}`)
          .join("\n\n");
        return { content: boundContent(text, maxContentChars) };
      });
    },

    async close(): Promise<void> {
      closed = true;
      const pending = connecting;
      if (pending !== null) await pending.catch(() => undefined);
      const current = session;
      session = null;
      if (current === null) return;
      try {
        await current.handle.transport.terminateSession();
      } catch {
        // Best effort: the server may not support DELETE, or be gone.
      }
      await current.client.close().catch(() => undefined);
    },
  };
}
