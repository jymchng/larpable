/**
 * React bindings for the workspace service: one service per app, provided by context, plus
 * the two hooks every consumer needs — listen to events, and keep reconciling while it is
 * useful to.
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

import { isWorkspaceError, toWorkspaceError, type WorkspaceError } from "./errors";
import type { WorkspaceEventListener, WorkspaceService } from "./types";

/** Null outside a provider (or before the machine exists): consumers render without it. */
export const WorkspaceServiceContext = createContext<WorkspaceService | null>(null);

export function useWorkspaceService(): WorkspaceService | null {
  return useContext(WorkspaceServiceContext);
}

/**
 * Subscribe `listener` to the service's events (the context's, unless one is passed). The
 * latest listener is always called, without re-subscribing on every render.
 */
export function useWorkspaceEvents(listener: WorkspaceEventListener, service?: WorkspaceService | null): void {
  const contextService = useWorkspaceService();
  const target = service === undefined ? contextService : service;
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => {
    if (target === null) return;
    return target.subscribe((event) => latest.current(event));
  }, [target]);
}

export interface ReconciliationOptions {
  /** Default 5 000 ms. 0 or less: no timer (call `reconcileNow`). */
  intervalMs?: number;
  /** Default true. */
  enabled?: boolean;
}

export interface ReconciliationControl {
  /** Reconcile now (coalesces with one in flight). Never rejects; failures land in `lastError`. */
  reconcileNow: () => Promise<void>;
  /** The last failure other than "not ready"/cancellation, or null after a success. */
  lastError: WorkspaceError | null;
}

function documentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/**
 * Call `service.reconcile()` every `intervalMs` while enabled, the machine is ready and the
 * tab is visible — and once right away when the tab becomes visible again, since that is
 * when a person looks. An in-flight reconciliation is cancelled on unmount.
 */
export function useReconciliation(service: WorkspaceService | null, options: ReconciliationOptions = {}): ReconciliationControl {
  const { intervalMs = 5_000, enabled = true } = options;
  const [lastError, setLastError] = useState<WorkspaceError | null>(null);
  const controller = useRef<AbortController | null>(null);

  const reconcileNow = useCallback(async () => {
    if (service === null || !service.available()) return;
    controller.current ??= new AbortController();
    try {
      await service.reconcile({ signal: controller.current.signal });
      setLastError(null);
    } catch (error) {
      if (isWorkspaceError(error, "CANCELLED") || isWorkspaceError(error, "UNAVAILABLE")) return;
      setLastError(toWorkspaceError(error));
    }
  }, [service]);

  useEffect(() => {
    if (service === null || !enabled) return;
    const own = new AbortController();
    controller.current = own;
    const tick = () => {
      if (documentVisible()) void reconcileNow();
    };
    const timer = intervalMs > 0 ? setInterval(tick, intervalMs) : null;
    const onVisibility = () => {
      if (documentVisible()) void reconcileNow();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timer !== null) clearInterval(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      own.abort();
      if (controller.current === own) controller.current = null;
    };
  }, [service, enabled, intervalMs, reconcileNow]);

  return { reconcileNow, lastError };
}
