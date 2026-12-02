/**
 * Which guest ports the browser may reach, decided from discovery (PRD 07 §15: "only route
 * approved workspace-local ports").
 *
 * A port is open when discovery lists it and it is not `unavailable`. The registry is a poll
 * behind the guest, so a server started a second ago is not in it yet: on a miss, discovery is
 * polled once more (`refreshNow`) before the answer is "no". Concurrent misses share one poll.
 *
 * Used twice with the same rule: by the gateway (`isPortAllowed`, per request) and by the
 * address bar (`resolve`, before the frame is pointed at a port), so the bar never shows a page
 * the gateway would then refuse.
 */

import type { PortDiscovery } from "./discovery";
import type { WorkspacePort } from "./registry";

export type PortResolution =
  | { kind: "open"; port: WorkspacePort }
  /** Nothing listens on the port (or discovery says it went away). */
  | { kind: "closed"; port: number; listed: WorkspacePort | null };

export interface PortAccess {
  /** Listed and not `unavailable`, from the registry as it is now. */
  isOpen(port: number): boolean;
  /** `isOpen`, re-polling discovery once on a miss. Never throws. */
  isPortAllowed(port: number): Promise<boolean>;
  /** The same decision with the record, for the browser's messages. */
  resolve(port: number): Promise<PortResolution>;
}

export function createPortAccess(discovery: Pick<PortDiscovery, "ports" | "refreshNow">): PortAccess {
  let refreshing: Promise<void> | null = null;

  const find = (port: number): WorkspacePort | null => discovery.ports().find((each) => each.port === port) ?? null;
  const isOpen = (port: number): boolean => {
    const listed = find(port);
    return listed !== null && listed.status !== "unavailable";
  };
  const refresh = (): Promise<void> => {
    refreshing ??= discovery
      .refreshNow()
      .catch(() => undefined)
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  };

  const resolve = async (port: number): Promise<PortResolution> => {
    if (!isOpen(port)) await refresh();
    const listed = find(port);
    return listed !== null && listed.status !== "unavailable"
      ? { kind: "open", port: listed }
      : { kind: "closed", port, listed };
  };

  return {
    isOpen,
    isPortAllowed: async (port) => (await resolve(port)).kind === "open",
    resolve,
  };
}

/** The sentence the browser shows for a port nothing listens on (PRD 07 §6.2). */
export function unableToConnectMessage(port: number): { title: string; detail: string } {
  return {
    title: `Unable to connect to localhost:${String(port)}`,
    detail: `No service is currently listening on port ${String(port)} in this workspace.`,
  };
}
