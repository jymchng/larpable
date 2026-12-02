/**
 * The tree's side effects: listing directories through the service and applying workspace
 * events to the pure state in `tree-state.ts`.
 *
 * Listings are lazy (a directory is listed when it becomes visible) and deduplicated (one request
 * per directory in flight). Events mark at most their parent directory stale; stale directories
 * are re-listed in one batch shortly after, so a burst of events (an `npm install` reconciled)
 * becomes a handful of `list` calls for the folders on screen, never a full re-walk.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import type { WorkspaceEvent, WorkspaceService } from "@/workspace/types";
import {
  applyEvent,
  createTreeState,
  directoriesToLoad,
  expandTo,
  setExpanded,
  setListing,
  setListingError,
  setLoading,
  type TreeState,
} from "@/ui/explorer/tree-state";
import { errorCode, errorMessage } from "@/ui/explorer/operations";
import { parentOf } from "@/ui/explorer/paths";

const RELIST_DELAY_MS = 40;

export interface ExplorerTree {
  state: TreeState;
  toggle: (directory: string, expand?: boolean) => void;
  reveal: (path: string, includeSelf?: boolean) => void;
  relist: (directory: string) => void;
  /** Re-list every cached directory (the Refresh button, after reconciling). */
  relistAll: () => Promise<void>;
  handleEvent: (event: WorkspaceEvent) => void;
}

export function useExplorerTree(service: WorkspaceService | null, initialExpanded: readonly string[]): ExplorerTree {
  const [state, setState] = useState<TreeState>(() => createTreeState(initialExpanded));
  const stateRef = useRef(state);
  const inFlight = useRef(new Map<string, Promise<void>>());
  const pending = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const serviceRef = useRef(service);
  const mounted = useRef(true);

  const commit = useCallback((next: TreeState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const load = useCallback(
    (directory: string): Promise<void> => {
      const current = serviceRef.current;
      if (current === null) return Promise.resolve();
      const existing = inFlight.current.get(directory);
      if (existing !== undefined) return existing;
      commit(setLoading(stateRef.current, directory));
      const request = current
        .list(directory)
        .then((entries) => {
          if (!mounted.current || serviceRef.current !== current) return;
          commit(setListing(stateRef.current, directory, entries));
        })
        .catch((error: unknown) => {
          if (!mounted.current || serviceRef.current !== current) return;
          const code = errorCode(error);
          if ((code === "NOT_FOUND" || code === "NOT_A_DIRECTORY") && directory !== "") {
            // The folder is gone: forget it instead of showing an error row under nothing.
            const next = new Map(stateRef.current.listings);
            next.delete(directory);
            commit({ listings: next, expanded: new Set([...stateRef.current.expanded].filter((path) => path !== directory)) });
            if (next.has(parentOf(directory))) void load(parentOf(directory));
            return;
          }
          commit(setListingError(stateRef.current, directory, `Could not list this folder: ${errorMessage(error)}.`));
        })
        .finally(() => {
          inFlight.current.delete(directory);
        });
      inFlight.current.set(directory, request);
      return request;
    },
    [commit],
  );

  // A new service (or the machine coming up) starts the cache over.
  useEffect(() => {
    serviceRef.current = service;
    inFlight.current.clear();
    pending.current.clear();
    commit({ listings: new Map(), expanded: stateRef.current.expanded });
  }, [service, commit]);

  // Load whatever became visible.
  useEffect(() => {
    if (service === null) return;
    for (const directory of directoriesToLoad(state)) {
      if (!inFlight.current.has(directory)) void load(directory);
    }
  }, [state, service, load]);

  useEffect(() => {
    // Set here, not only at creation: StrictMode runs cleanup and the effect again.
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);

  const relist = useCallback(
    (directory: string) => {
      pending.current.add(directory);
      if (timer.current !== null) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        const directories = [...pending.current];
        pending.current.clear();
        for (const each of directories) if (stateRef.current.listings.has(each)) void load(each);
      }, RELIST_DELAY_MS);
    },
    [load],
  );

  const handleEvent = useCallback(
    (event: WorkspaceEvent) => {
      const result = applyEvent(stateRef.current, event);
      commit(result.state);
      for (const directory of result.relist) relist(directory);
    },
    [commit, relist],
  );

  const toggle = useCallback(
    (directory: string, expand?: boolean) => {
      const value = expand ?? !stateRef.current.expanded.has(directory);
      commit(setExpanded(stateRef.current, directory, value));
    },
    [commit],
  );

  const reveal = useCallback(
    (path: string, includeSelf = false) => {
      commit(expandTo(stateRef.current, path, includeSelf));
    },
    [commit],
  );

  const relistAll = useCallback(async () => {
    await Promise.all([...stateRef.current.listings.keys()].map((directory) => load(directory)));
  }, [load]);

  return { state, toggle, reveal, relist, relistAll, handleEvent };
}
