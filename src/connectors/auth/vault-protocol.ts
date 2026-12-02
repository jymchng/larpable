/**
 * Messages between the main thread (`vault-client.ts`) and the vault worker (`vault-worker.ts`).
 *
 * Direction main → worker carries calls, fetch requests and aborts. Direction worker → main
 * carries results, errors and streamed responses. **No worker → main message has a field that
 * can hold a credential**: results are statuses, authorization URLs and connection ids; responses
 * carry an allowlisted set of headers and the body bytes the server sent.
 *
 * A response body streams: `response-start` (status + allowlisted headers), any number of
 * `response-chunk` (each an `ArrayBuffer`, transferred, not copied), then exactly one of
 * `response-end` / `response-error`. An `abort` from the main thread cancels the worker's fetch
 * (or a pending `beginOAuth`) and the worker sends nothing further for that id.
 */

import type { ConnectorErrorCode, RecoveryAction } from "../core/types";
import { RESPONSE_HEADER_ALLOWLIST } from "./vault-core";

export { RESPONSE_HEADER_ALLOWLIST };

/** Methods callable through a `call` message. Exactly the vault's non-fetch operations. */
export const VAULT_METHODS = [
  "store",
  "status",
  "refresh",
  "revoke",
  "delete",
  "rename",
  "beginOAuth",
  "completeOAuth",
  "abandonOAuth",
] as const;

export type VaultMethod = (typeof VAULT_METHODS)[number];

/** `RequestInit` reduced to what survives `postMessage`. */
export interface SerializedRequestInit {
  method?: string;
  headers?: [string, string][];
  body?: string | ArrayBuffer;
  timeoutMs?: number;
  maxBytes?: number;
}

export type VaultRequestMessage =
  | { type: "call"; id: number; method: VaultMethod; args: unknown[] }
  | { type: "fetch"; id: number; connectionId: string; url: string; init: SerializedRequestInit }
  | { type: "abort"; id: number };

/** A ConnectorError (or an abort) in structured-clone form. */
export type SerializedError =
  | { kind: "abort" }
  | {
      kind: "connector";
      code: ConnectorErrorCode;
      message: string;
      details?: string;
      recovery?: RecoveryAction;
      retryAfterMs?: number;
      status?: number;
    };

export type VaultResponseMessage =
  | { type: "result"; id: number; value: unknown }
  | { type: "error"; id: number; error: SerializedError }
  | { type: "response-start"; id: number; status: number; statusText: string; headers: [string, string][] }
  | { type: "response-chunk"; id: number; chunk: ArrayBuffer }
  | { type: "response-end"; id: number }
  | { type: "response-error"; id: number; error: SerializedError };

export function isVaultMethod(value: unknown): value is VaultMethod {
  return typeof value === "string" && (VAULT_METHODS as readonly string[]).includes(value);
}
