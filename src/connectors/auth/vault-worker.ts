/**
 * The credential vault's Web Worker entry (PRD 05 §12.1).
 *
 * The worker owns the only {@link VaultCore}; credentials live in this worker's memory and are
 * never posted back. {@link createVaultWorkerHandler} is exported so tests can drive the exact
 * message handling over a `MessageChannel`.
 *
 * Importing this module outside a worker (tests, jsdom) does nothing: the bootstrap at the bottom
 * only runs where there is a worker global scope and no `document`.
 */

import { ConnectorError, isAbortError, normalizeError } from "../core/errors";
import type { ConnectorCredential } from "../core/types";
import { defaultAllowLocalNetwork } from "../net/url-policy";
import { createVaultCore, type OAuthBeginInput, type OAuthCompleteInput, type VaultCore } from "./vault-core";
import {
  isVaultMethod,
  type SerializedError,
  type SerializedRequestInit,
  type VaultRequestMessage,
  type VaultResponseMessage,
} from "./vault-protocol";

export type PostToMain = (message: VaultResponseMessage, transfer?: Transferable[]) => void;

export function serializeError(error: unknown): SerializedError {
  if (isAbortError(error)) return { kind: "abort" };
  const c = error instanceof ConnectorError ? error : normalizeError(error);
  return {
    kind: "connector",
    code: c.code,
    message: c.message,
    ...(c.details === undefined ? {} : { details: c.details }),
    ...(c.recovery === undefined ? {} : { recovery: c.recovery }),
    ...(c.retryAfterMs === undefined ? {} : { retryAfterMs: c.retryAfterMs }),
    ...(c.status === undefined ? {} : { status: c.status }),
  };
}

function toArrayBuffer(chunk: Uint8Array): ArrayBuffer {
  if (chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength && chunk.buffer instanceof ArrayBuffer) {
    return chunk.buffer;
  }
  return chunk.slice().buffer as ArrayBuffer;
}

function str(value: unknown): string {
  if (typeof value !== "string") throw new ConnectorError("INVALID_ARGUMENTS", "Malformed vault request.");
  return value;
}

/**
 * Handle one main-thread message. Returns a promise only so tests can await completion; the
 * worker bootstrap ignores it.
 */
export function createVaultWorkerHandler(core: VaultCore, post: PostToMain): (message: unknown) => Promise<void> {
  const controllers = new Map<number, AbortController>();

  const call = async (id: number, method: string, args: unknown[]): Promise<void> => {
    const controller = new AbortController();
    controllers.set(id, controller);
    try {
      let value: unknown;
      switch (method) {
        case "store":
          value = await core.store(str(args[0]), args[1] as ConnectorCredential);
          break;
        case "status":
          value = await core.status(str(args[0]));
          break;
        case "refresh":
          value = await core.refresh(str(args[0]));
          break;
        case "revoke":
          value = await core.revoke(str(args[0]));
          break;
        case "delete":
          value = await core.delete(str(args[0]));
          break;
        case "rename":
          value = await core.rename(str(args[0]), str(args[1]));
          break;
        case "beginOAuth":
          value = await core.beginOAuth({ ...(args[0] as OAuthBeginInput), signal: controller.signal });
          break;
        case "completeOAuth":
          value = await core.completeOAuth(args[0] as OAuthCompleteInput);
          break;
        case "abandonOAuth":
          core.abandonOAuth(str(args[0]));
          value = undefined;
          break;
        default:
          throw new ConnectorError("INVALID_ARGUMENTS", "Unknown vault method.");
      }
      if (!controller.signal.aborted) post({ type: "result", id, value });
    } catch (error) {
      if (!controller.signal.aborted) post({ type: "error", id, error: serializeError(error) });
    } finally {
      controllers.delete(id);
    }
  };

  const doFetch = async (id: number, connectionId: string, url: string, init: SerializedRequestInit): Promise<void> => {
    const controller = new AbortController();
    controllers.set(id, controller);
    let started = false;
    try {
      const response = await core.request(connectionId, url, {
        ...(init.method === undefined ? {} : { method: init.method }),
        ...(init.headers === undefined ? {} : { headers: init.headers }),
        ...(init.body === undefined ? {} : { body: init.body }),
        ...(init.timeoutMs === undefined ? {} : { timeoutMs: init.timeoutMs }),
        ...(init.maxBytes === undefined ? {} : { maxBytes: init.maxBytes }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        await response.body?.cancel().catch(() => undefined);
        return;
      }
      const headers: [string, string][] = [];
      response.headers.forEach((value, name) => headers.push([name, value]));
      post({ type: "response-start", id, status: response.status, statusText: response.statusText, headers });
      started = true;
      const reader = response.body?.getReader();
      if (reader !== undefined) {
        const onAbort = () => void reader.cancel().catch(() => undefined);
        controller.signal.addEventListener("abort", onAbort, { once: true });
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done || controller.signal.aborted) break;
            const buffer = toArrayBuffer(value);
            post({ type: "response-chunk", id, chunk: buffer }, [buffer]);
          }
        } finally {
          controller.signal.removeEventListener("abort", onAbort);
        }
      }
      if (!controller.signal.aborted) post({ type: "response-end", id });
    } catch (error) {
      if (controller.signal.aborted) return;
      const serialized = serializeError(error);
      post(started ? { type: "response-error", id, error: serialized } : { type: "error", id, error: serialized });
    } finally {
      controllers.delete(id);
    }
  };

  return async (raw: unknown): Promise<void> => {
    if (raw === null || typeof raw !== "object") return;
    const message = raw as Partial<VaultRequestMessage> & Record<string, unknown>;
    const id = message.id;
    if (typeof id !== "number" || !Number.isSafeInteger(id)) return;
    if (message.type === "abort") {
      controllers.get(id)?.abort();
      controllers.delete(id);
      return;
    }
    if (message.type === "call") {
      if (!isVaultMethod(message.method) || !Array.isArray(message.args)) {
        post({ type: "error", id, error: serializeError(new ConnectorError("INVALID_ARGUMENTS", "Unknown vault method.")) });
        return;
      }
      await call(id, message.method, message.args);
      return;
    }
    if (message.type === "fetch") {
      if (typeof message.connectionId !== "string" || typeof message.url !== "string") {
        post({ type: "error", id, error: serializeError(new ConnectorError("INVALID_ARGUMENTS", "Malformed vault request.")) });
        return;
      }
      const init = (message.init !== null && typeof message.init === "object" ? message.init : {}) as SerializedRequestInit;
      await doFetch(id, message.connectionId, message.url, init);
    }
  };
}

// Worker bootstrap. In a dedicated worker there is no `document`; in tests (node, jsdom) either
// `postMessage` is missing or `document` exists, so this does nothing.
const scope = globalThis as typeof globalThis & {
  onmessage?: ((event: MessageEvent) => void) | null;
  postMessage?: (message: unknown, transfer?: Transferable[]) => void;
  document?: unknown;
  WorkerGlobalScope?: unknown;
};
if (typeof scope.postMessage === "function" && typeof scope.document === "undefined" && typeof scope.WorkerGlobalScope !== "undefined") {
  const core = createVaultCore({ fetch: scope.fetch.bind(scope), allowLocalNetwork: defaultAllowLocalNetwork() });
  const post = scope.postMessage.bind(scope);
  const handle = createVaultWorkerHandler(core, (message, transfer) => post(message, transfer ?? []));
  scope.onmessage = (event: MessageEvent) => {
    void handle(event.data);
  };
}
