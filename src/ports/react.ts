/**
 * `usePorts(discovery)`: the workspace's ports for a React component (the Ports panel).
 *
 * The array identity changes only when the registry reports a lifecycle event, not on
 * every poll (a poll refreshes `lastCheckedAt` without notifying), so a component re-renders
 * when something a person would notice changed.
 */

import { useCallback, useRef, useSyncExternalStore } from "react";

import type { PortDiscovery } from "./discovery";
import type { WorkspacePort } from "./registry";

const NO_PORTS: readonly WorkspacePort[] = Object.freeze([]);

type PortSource = Pick<PortDiscovery, "ports" | "subscribe">;

export function usePorts(discovery: PortSource | null | undefined): readonly WorkspacePort[] {
  const snapshot = useRef<{ source: PortSource | null; ports: readonly WorkspacePort[] }>({
    source: null,
    ports: NO_PORTS,
  });

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!discovery) return () => undefined;
      const unsubscribe = discovery.subscribe((ports) => {
        snapshot.current = { source: discovery, ports };
        onChange();
      });
      // An event may have fired between the first render's read and this subscription.
      const latest = discovery.ports();
      if (snapshot.current.source === discovery && !samePorts(snapshot.current.ports, latest)) {
        snapshot.current = { source: discovery, ports: latest };
        onChange();
      }
      return unsubscribe;
    },
    [discovery],
  );

  const getSnapshot = useCallback((): readonly WorkspacePort[] => {
    if (!discovery) return NO_PORTS;
    if (snapshot.current.source !== discovery) {
      snapshot.current = { source: discovery, ports: discovery.ports() };
    }
    return snapshot.current.ports;
  }, [discovery]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Same ports in the same states, ignoring `lastCheckedAt`. */
function samePorts(a: readonly WorkspacePort[], b: readonly WorkspacePort[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((port, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      port.id === other.id &&
      port.status === other.status &&
      port.protocol === other.protocol &&
      port.processId === other.processId &&
      port.command === other.command &&
      port.detectedAt === other.detectedAt &&
      port.previewUrl === other.previewUrl
    );
  });
}
