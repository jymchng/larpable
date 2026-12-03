/**
 * The workspace's ports and the gateway that reaches them, for the browser UI (PRD 07 §4, §6.2).
 *
 * One discovery per booted machine and workspace (the active project id, or `default`), with
 * the HTTP probe over `guestConnect`, and one port gateway (the preview worker's `port-<n>`
 * routes) installed once the machine exists. Both are torn down when the machine is replaced or
 * the workspace changes, so a stale poll never talks to a stopped kernel and a stale gateway
 * never answers for the wrong workspace.
 *
 * The gateway admits a port only when discovery lists it and it is not `unavailable`
 * (`src/ports/access.ts`), re-polling once on a miss so a server started a second ago works.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ExecutionEnvironment } from "@/env/execution";
import type { GuestConnect } from "@/env/guest-connect";
import { installPortGateway } from "@/gateway/install";
import { portRouteUrl } from "@/gateway/port-route";
import type { PreviewWorkerContainer } from "@/preview/client";
import { createPortAccess, type PortAccess, type PortResolution } from "@/ports/access";
import { createPortDiscovery, type PortDiscovery, type PortDiscoveryOptions } from "@/ports/discovery";
import { createHttpProbe } from "@/ports/http-probe";
import { usePorts } from "@/ports/react";
import type { PortEvent, WorkspacePort } from "@/ports/registry";
import { stopPortProcess, type StopPortResult } from "@/ports/stop";

/** Probe budget: a cold dev server answers its first `HEAD /` slowly. */
const PROBE_TIMEOUT_MS = 5_000;

export type PortGatewayState =
  | { kind: "idle" }
  | { kind: "installing" }
  | { kind: "ready" }
  | { kind: "failed"; message: string };

export interface WorkspacePortsControl {
  discovery: PortDiscovery | null;
  ports: readonly WorkspacePort[];
  gateway: PortGatewayState;
  /** The frame URL for a guest path (`/__preview__/port-3000/a?b`). */
  urlFor: (port: number, path?: string) => string;
  /** Is the port open (re-polling once on a miss)? `closed` when there is no machine. */
  resolve: (port: number) => Promise<PortResolution>;
  /**
   * SIGTERM the process discovery lists as the owner of `port` (it must still be `pid`), through
   * the same `executeArgv` transport discovery polls with, then re-poll. Never throws.
   */
  stop: (port: number, pid: string) => Promise<StopPortResult>;
}

export interface UseWorkspacePortsOptions {
  environment: ExecutionEnvironment | null;
  workspaceId: string;
  /** Called with each batch of lifecycle events (new-port notices). */
  onEvents?: (events: readonly PortEvent[], ports: readonly WorkspacePort[]) => void;
  /** Injected by tests. */
  createDiscovery?: (options: PortDiscoveryOptions) => PortDiscovery;
  installGateway?: typeof installPortGateway;
  container?: PreviewWorkerContainer | null;
}

/** The environment's `guestConnect`, or null when it has none. */
export function connectOf(environment: ExecutionEnvironment | null): GuestConnect | null {
  if (environment === null || typeof environment.guestConnect !== "function") return null;
  return (port, options) => (environment.guestConnect as NonNullable<ExecutionEnvironment["guestConnect"]>)(port, options);
}

export function useWorkspacePorts(options: UseWorkspacePortsOptions): WorkspacePortsControl {
  const { environment, workspaceId } = options;
  const [discovery, setDiscovery] = useState<PortDiscovery | null>(null);
  const [gateway, setGateway] = useState<PortGatewayState>({ kind: "idle" });
  const onEventsRef = useRef(options.onEvents);
  onEventsRef.current = options.onEvents;
  const createRef = useRef(options.createDiscovery ?? createPortDiscovery);
  const installRef = useRef(options.installGateway ?? installPortGateway);
  const containerRef = useRef(options.container);

  // Discovery: created in an effect (not a memo) so a strict-mode double mount disposes the
  // first one instead of leaking its timer.
  useEffect(() => {
    if (environment === null) {
      setDiscovery(null);
      return undefined;
    }
    const connect = connectOf(environment);
    const created = createRef.current({
      environment,
      workspaceId,
      ...(connect === null ? {} : { probe: createHttpProbe(connect), probeTimeoutMs: PROBE_TIMEOUT_MS }),
      previewUrl: (port) => portRouteUrl(port, "/"),
    });
    const unsubscribe = created.subscribe((ports, events) => {
      if (events.length > 0) onEventsRef.current?.(events, ports);
    });
    setDiscovery(created);
    return () => {
      unsubscribe();
      created.dispose();
    };
  }, [environment, workspaceId]);

  const access = useMemo<PortAccess | null>(() => (discovery === null ? null : createPortAccess(discovery)), [discovery]);

  // The gateway: one per machine and discovery (its port policy is that discovery's).
  useEffect(() => {
    const connect = connectOf(environment);
    if (connect === null || access === null) {
      setGateway({ kind: "idle" });
      return undefined;
    }
    let disposed = false;
    let dispose: (() => void) | null = null;
    let unsubscribe: (() => void) | null = null;
    setGateway({ kind: "installing" });
    void installRef
      .current({
        connect,
        isPortAllowed: (port) => access.isPortAllowed(port),
        ...(containerRef.current === undefined ? {} : { container: containerRef.current }),
      })
      .then((result) => {
        if (!result.ok) {
          if (!disposed) setGateway({ kind: "failed", message: result.message });
          return;
        }
        if (disposed) {
          result.gateway.dispose();
          return;
        }
        dispose = () => result.gateway.dispose();
        // A port that stopped listening takes its tunnelled WebSockets with it (PRD §16).
        const closePort = (result.gateway as { closePort?: (port: number) => number }).closePort;
        if (typeof closePort === "function" && discovery !== null) {
          unsubscribe = discovery.subscribe((_ports, events) => {
            for (const event of events) if (event.type === "port.closed") closePort.call(result.gateway, event.port.port);
          });
        }
        setGateway({ kind: "ready" });
      })
      .catch((error: unknown) => {
        if (!disposed) setGateway({ kind: "failed", message: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      disposed = true;
      unsubscribe?.();
      dispose?.();
    };
  }, [environment, access, discovery]);

  const ports = usePorts(discovery);

  const resolve = useCallback(
    async (port: number): Promise<PortResolution> =>
      access === null ? { kind: "closed", port, listed: null } : access.resolve(port),
    [access],
  );

  const stop = useCallback(
    async (port: number, pid: string): Promise<StopPortResult> => {
      if (environment === null || discovery === null) {
        return { ok: false, port, message: "The Linux machine is not running, so no process can be stopped." };
      }
      return stopPortProcess({
        discovery,
        port,
        pid,
        run: (file, args, run) => environment.executeArgv(file, args, { timeoutMs: run.timeoutMs, signal: run.signal }),
      });
    },
    [environment, discovery],
  );

  return { discovery, ports, gateway, urlFor: portRouteUrl, resolve, stop };
}
