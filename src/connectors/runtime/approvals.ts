/**
 * Pending approvals and connect requests (PRD 05 §11.4, §16.2, §16.4).
 *
 * The broker splits one capability into two halves on purpose:
 *
 * - `request()` — used by the dispatcher on behalf of the agent. It creates a pending approval
 *   and returns a promise that settles when a *person* decides. It cannot settle its own promise.
 * - `resolve()` — used only by the UI (through `ConnectorService.resolveApproval`). The agent's
 *   tools never receive the broker, so no tool call, tool result or prompt text can approve
 *   anything.
 *
 * Pending requests live here, not in React state, so a re-render (or navigating to another
 * surface and back) cannot lose them. Cancelling the agent's run (its AbortSignal) withdraws the
 * request and counts as a rejection: the external side effect must not happen after the user
 * pressed Stop.
 */

import type { ApprovalDecision, ApprovalRequest, ConnectRequest } from "../core/types";

export interface InteractionBroker {
  /** Wait for the user's decision. Rejects never; aborted → "rejected". */
  request(details: Omit<ApprovalRequest, "id" | "createdAt">, signal?: AbortSignal): Promise<ApprovalDecision>;
  resolve(id: string, decision: ApprovalDecision): void;
  pending(): readonly ApprovalRequest[];
  /** Withdraw every pending approval of a session (conversation reset) or a connection (disconnect). */
  cancelWhere(predicate: (request: ApprovalRequest) => boolean): void;

  requestConnection(details: Omit<ConnectRequest, "id" | "createdAt">): ConnectRequest;
  dismissConnection(id: string): void;
  connectRequests(): readonly ConnectRequest[];

  subscribe(listener: () => void): () => void;
}

export function createInteractionBroker(options: { now?: () => number; id?: () => string } = {}): InteractionBroker {
  const now = options.now ?? Date.now;
  let counter = 0;
  const nextId = options.id ?? ((): string => `req_${now().toString(36)}_${String((counter += 1))}`);

  const approvals = new Map<string, { request: ApprovalRequest; settle: (decision: ApprovalDecision) => void }>();
  let connectRequests: ConnectRequest[] = [];
  let approvalList: readonly ApprovalRequest[] = [];
  const listeners = new Set<() => void>();
  const notify = (): void => {
    approvalList = [...approvals.values()].map((entry) => entry.request);
    for (const listener of [...listeners]) listener();
  };

  const settle = (id: string, decision: ApprovalDecision): void => {
    const entry = approvals.get(id);
    if (entry === undefined) return;
    approvals.delete(id);
    entry.settle(decision);
    notify();
  };

  return {
    request(details, signal) {
      if (signal?.aborted === true) return Promise.resolve("rejected");
      const request: ApprovalRequest = { ...details, id: nextId(), createdAt: now() };
      return new Promise<ApprovalDecision>((resolve) => {
        const onAbort = (): void => {
          settle(request.id, "rejected");
        };
        approvals.set(request.id, {
          request,
          settle: (decision) => {
            signal?.removeEventListener("abort", onAbort);
            resolve(decision);
          },
        });
        signal?.addEventListener("abort", onAbort, { once: true });
        notify();
      });
    },
    resolve(id, decision) {
      if (decision !== "approved" && decision !== "rejected") return;
      settle(id, decision);
    },
    pending() {
      return approvalList;
    },
    cancelWhere(predicate) {
      for (const entry of [...approvals.values()]) {
        if (predicate(entry.request)) settle(entry.request.id, "rejected");
      }
    },
    requestConnection(details) {
      const existing = connectRequests.find(
        (request) => request.sessionId === details.sessionId && request.connectorId === details.connectorId,
      );
      if (existing !== undefined) return existing;
      const request: ConnectRequest = { ...details, id: nextId(), createdAt: now() };
      connectRequests = [...connectRequests, request];
      notify();
      return request;
    },
    dismissConnection(id) {
      const next = connectRequests.filter((request) => request.id !== id);
      if (next.length === connectRequests.length) return;
      connectRequests = next;
      notify();
    },
    connectRequests() {
      return connectRequests;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Render arguments for the approval card: flat `name: value` strings, bounded, with anything
 * credential-shaped redacted. The card is a UI surface, not a place to dump a payload.
 */
export function summarizeParameters(
  args: Record<string, unknown>,
  redact: (text: string) => string,
  limits: { maxParameters?: number; maxValueLength?: number } = {},
): { name: string; value: string }[] {
  const maxParameters = limits.maxParameters ?? 12;
  const maxValueLength = limits.maxValueLength ?? 300;
  return Object.entries(args)
    .slice(0, maxParameters)
    .map(([name, value]) => {
      const text = typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
      const redacted = redact(text);
      return {
        name,
        value: redacted.length > maxValueLength ? `${redacted.slice(0, maxValueLength)}… (${String(redacted.length)} characters)` : redacted,
      };
    });
}

/** The parameter most likely to name what the operation acts on, for the card's "Target". */
export function guessTarget(args: Record<string, unknown>): string | undefined {
  const keys = ["to", "recipient", "recipients", "channel", "repo", "repository", "path", "file", "id", "url", "name", "title", "target"];
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim() !== "") return value.length > 200 ? `${value.slice(0, 200)}…` : value;
    if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value.join(", ").slice(0, 200);
  }
  return undefined;
}
