/**
 * The main thread's handle on the credential vault (PRD 05 §12.1).
 *
 * {@link createConnectorVault} starts the vault in a dedicated Web Worker, so credentials live in
 * a separate JavaScript heap: nothing on `window`, in localStorage, sessionStorage, IndexedDB or
 * any other origin storage ever holds one, and the main thread cannot read one back — no message
 * the worker sends has a field for it. OAuth tokens never enter the main thread at all.
 *
 * What this does **not** protect against (stated plainly; see `docs/security.md`): the preview
 * iframe is same-origin with the app, so previewed code can script this window. It could:
 *
 * - observe the API-key `<input>` while the user is typing a key (or patch
 *   `HTMLInputElement.prototype`), and see the key once on its way to the vault;
 * - patch `Worker.prototype.postMessage` / `MessagePort` before a key is stored, and see that one
 *   `store` message;
 * - use the vault as a confused deputy — ask it to `fetchFor(id)` an allowed origin — and read
 *   the *responses* (but not the credential).
 *
 * Capturing native references at module load does not change that against a same-origin
 * attacker that runs first or patches prototypes. The real fix is serving previews from an
 * isolated origin; until then, the worker keeps credentials out of every storage and global a
 * preview can enumerate, which is the PRD §12.2 "keep in memory" option, no more.
 */

import { ConnectorError } from "../core/errors";
import type { ConnectionFetch, ConnectorCredential, ConnectorVault, CredentialStatus, RequestLimits } from "../core/types";
import { defaultAllowLocalNetwork } from "../net/url-policy";
import { createVaultCore, type VaultCore } from "./vault-core";
import type {
  SerializedError,
  SerializedRequestInit,
  VaultMethod,
  VaultRequestMessage,
  VaultResponseMessage,
} from "./vault-protocol";

export interface VaultPort {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
  /** A `Worker` fires `error` when its script fails to load or throws at top level. */
  onerror?: ((event: Event) => void) | null;
  terminate?(): void;
}

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

export function deserializeError(error: SerializedError): Error {
  if (error.kind === "abort") return abortError();
  return new ConnectorError(error.code, error.message, {
    ...(error.details === undefined ? {} : { details: error.details }),
    ...(error.recovery === undefined ? {} : { recovery: error.recovery }),
    ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
    ...(error.status === undefined ? {} : { status: error.status }),
  });
}

/** Turn a `RequestInit` body into something `postMessage` can carry. Streams are refused. */
async function serializeBody(body: BodyInit | null | undefined): Promise<string | ArrayBuffer | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof ArrayBuffer) return body.slice(0);
  if (ArrayBuffer.isView(body)) {
    const view = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return view.slice().buffer;
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) return await body.arrayBuffer();
  throw new ConnectorError("INVALID_ARGUMENTS", "This request body type cannot be sent through the credential vault.");
}

async function serializeInit(init: (RequestInit & RequestLimits) | undefined): Promise<SerializedRequestInit> {
  if (init === undefined) return {};
  const headers: [string, string][] = [];
  if (init.headers !== undefined) new Headers(init.headers).forEach((value, name) => headers.push([name, value]));
  const body = await serializeBody(init.body);
  return {
    ...(init.method === undefined ? {} : { method: init.method }),
    ...(headers.length === 0 ? {} : { headers }),
    ...(body === undefined ? {} : { body }),
    ...(init.timeoutMs === undefined ? {} : { timeoutMs: init.timeoutMs }),
    ...(init.maxBytes === undefined ? {} : { maxBytes: init.maxBytes }),
  };
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface PendingFetch {
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  cleanup: () => void;
}

/** A {@link ConnectorVault} that talks to a vault worker over `port`. */
export function createVaultClient(port: VaultPort): ConnectorVault & { dispose(): void } {
  let nextId = 1;
  const calls = new Map<number, PendingCall>();
  const fetches = new Map<number, PendingFetch>();
  const post = (message: VaultRequestMessage, transfer?: Transferable[]) =>
    transfer === undefined ? port.postMessage(message) : port.postMessage(message, transfer);
  /** Set once the worker has failed: every pending and later call rejects instead of hanging. */
  let broken: ConnectorError | null = null;

  const failAll = (error: ConnectorError) => {
    for (const call of calls.values()) call.reject(error);
    calls.clear();
    for (const pending of fetches.values()) {
      pending.cleanup();
      if (pending.controller === undefined) pending.reject(error);
      else {
        try {
          pending.controller.error(error);
        } catch {
          // Stream already closed.
        }
      }
    }
    fetches.clear();
  };

  port.onerror = (event: Event) => {
    event.preventDefault?.();
    broken = new ConnectorError(
      "CONNECTION_FAILED",
      "The credential vault stopped working. Reload the page, then reconnect your apps.",
    );
    failAll(broken);
  };

  port.onmessage = (event: MessageEvent) => {
    const message = event.data as VaultResponseMessage | null;
    if (message === null || typeof message !== "object" || typeof message.id !== "number") return;
    const { id } = message;
    switch (message.type) {
      case "result": {
        const call = calls.get(id);
        calls.delete(id);
        call?.resolve(message.value);
        return;
      }
      case "error": {
        const call = calls.get(id);
        if (call !== undefined) {
          calls.delete(id);
          call.reject(deserializeError(message.error));
          return;
        }
        const pending = fetches.get(id);
        fetches.delete(id);
        pending?.cleanup();
        pending?.reject(deserializeError(message.error));
        return;
      }
      case "response-start": {
        const pending = fetches.get(id);
        if (pending === undefined) return;
        const init = { status: message.status, statusText: message.statusText, headers: message.headers };
        if (NULL_BODY_STATUSES.has(message.status)) {
          pending.resolve(new Response(null, init));
          return;
        }
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            pending.controller = controller;
          },
          cancel() {
            if (fetches.get(id) === pending) {
              fetches.delete(id);
              pending.cleanup();
              post({ type: "abort", id });
            }
          },
        });
        pending.resolve(new Response(body, init));
        return;
      }
      case "response-chunk": {
        fetches.get(id)?.controller?.enqueue(new Uint8Array(message.chunk));
        return;
      }
      case "response-end": {
        const pending = fetches.get(id);
        fetches.delete(id);
        pending?.cleanup();
        pending?.controller?.close();
        return;
      }
      case "response-error": {
        const pending = fetches.get(id);
        fetches.delete(id);
        pending?.cleanup();
        pending?.controller?.error(deserializeError(message.error));
        return;
      }
      default:
        return;
    }
  };

  const invoke = <T>(method: VaultMethod, args: unknown[], signal?: AbortSignal): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (broken !== null) {
        reject(broken);
        return;
      }
      if (signal?.aborted === true) {
        reject(abortError());
        return;
      }
      const id = nextId++;
      const onAbort = () => {
        if (!calls.has(id)) return;
        calls.delete(id);
        post({ type: "abort", id });
        reject(abortError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      calls.set(id, {
        resolve: (value) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(value as T);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      });
      post({ type: "call", id, method, args });
    });

  const fetchFor =
    (connectionId: string): ConnectionFetch =>
    async (url, init) => {
      const signal = init?.signal ?? undefined;
      if (broken !== null) throw broken;
      if (signal?.aborted === true) throw abortError();
      const serialized = await serializeInit(init);
      // Re-read: the signal may have fired while the body was being serialized.
      if (isAborted(signal)) throw abortError();
      if (broken !== null) throw broken;
      return await new Promise<Response>((resolve, reject) => {
        const id = nextId++;
        const onAbort = () => {
          const pending = fetches.get(id);
          if (pending === undefined) return;
          fetches.delete(id);
          post({ type: "abort", id });
          const error = abortError();
          // Before the response: reject the fetch. After: error the body, as fetch does.
          if (pending.controller === undefined) reject(error);
          else {
            try {
              pending.controller.error(error);
            } catch {
              // Stream already closed.
            }
          }
        };
        const pending: PendingFetch = {
          resolve,
          reject,
          cleanup: () => signal?.removeEventListener("abort", onAbort),
        };
        fetches.set(id, pending);
        signal?.addEventListener("abort", onAbort, { once: true });
        const transfer = serialized.body instanceof ArrayBuffer ? [serialized.body] : undefined;
        post({ type: "fetch", id, connectionId, url, init: serialized }, transfer);
      });
    };

  return {
    store: (connectionId: string, credential: ConnectorCredential) => invoke<void>("store", [connectionId, credential]),
    status: (connectionId: string) => invoke<CredentialStatus>("status", [connectionId]),
    fetchFor,
    refresh: (connectionId: string) => invoke<CredentialStatus>("refresh", [connectionId]),
    revoke: (connectionId: string) => invoke<void>("revoke", [connectionId]),
    delete: (connectionId: string) => invoke<void>("delete", [connectionId]),
    rename: (from: string, to: string) => invoke<void>("rename", [from, to]),
    beginOAuth: ({ signal, ...input }) => invoke("beginOAuth", [input], signal),
    completeOAuth: (input) => invoke("completeOAuth", [input]),
    abandonOAuth: (state: string) => {
      void invoke<void>("abandonOAuth", [state]).catch(() => undefined);
    },
    dispose: () => {
      failAll(new ConnectorError("CANCELLED", "The credential vault was shut down."));
      port.onmessage = null;
      port.onerror = null;
      port.terminate?.();
    },
  };
}

/** The same API directly over a core (tests, jsdom, environments without `Worker`). */
export function createInProcessVault(core: VaultCore): ConnectorVault {
  return {
    store: (id, credential) => core.store(id, credential),
    status: (id) => core.status(id),
    fetchFor: (id) => (url, init) => core.request(id, url, init),
    refresh: (id) => core.refresh(id),
    revoke: (id) => core.revoke(id),
    delete: (id) => core.delete(id),
    rename: (from, to) => core.rename(from, to),
    beginOAuth: (input) => core.beginOAuth(input),
    completeOAuth: (input) => core.completeOAuth(input),
    abandonOAuth: (state) => core.abandonOAuth(state),
  };
}

export interface ConnectorVaultOptions {
  /** Override worker creation (tests). Return `null` to force the in-process fallback. */
  createWorker?: () => VaultPort | null;
  /** For the in-process fallback only. */
  fetch?: typeof fetch;
  allowLocalNetwork?: boolean;
}

/**
 * The app's vault: a dedicated worker when `Worker` exists, otherwise in-process (tests, SSR).
 *
 * Note that the worker decides local-network access by its own `location` (the app's origin), so
 * `allowLocalNetwork` only applies to the in-process fallback.
 */
export function createConnectorVault(options: ConnectorVaultOptions = {}): ConnectorVault {
  const factory =
    options.createWorker ??
    (() =>
      typeof Worker === "undefined"
        ? null
        : (new Worker(new URL("./vault-worker.ts", import.meta.url), { type: "module", name: "larpable-vault" }) as unknown as VaultPort));
  const port = factory();
  if (port !== null) return createVaultClient(port);
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  return createInProcessVault(
    createVaultCore({ fetch: fetchImpl, allowLocalNetwork: options.allowLocalNetwork ?? defaultAllowLocalNetwork() }),
  );
}
