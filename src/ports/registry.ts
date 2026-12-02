/**
 * The lifecycle of a workspace's listening ports (PRD 07 §4.3).
 *
 * Discovery observes; this file decides what an observation *means*. `reconcilePorts` is a
 * pure function from (previous state, what the guest listens on now, the time) to the next
 * state plus the events that explain the difference, so every lifecycle rule — a new
 * port, a stopped service, a restart, a port reused by another process, a stale record —
 * is testable without a VM, a timer or a poll loop.
 *
 * Rules:
 *
 * - A port seen for the first time is `port.opened`.
 * - A port whose socket instance (inode) or process id differs from last time is
 *   `port.changed`: the service restarted or another process took the port. Its
 *   `detectedAt` restarts, because it is a different server.
 * - A port that disappears is marked `unavailable` at once — never assume it is still
 *   there (§4.3) — and removed with `port.closed` once it has been missing for
 *   `graceMs`. The grace period lets a watcher restart (`node --watch`, nodemon) come
 *   back as a `port.changed` instead of a close/open pair that would reset the browser.
 * - Any other difference (status, protocol, command text, preview URL) is `port.updated`.
 * - When the runtime disconnects, `markPortsUnavailable` keeps every record but marks it
 *   `unavailable`; the first observation after reconnection reconciles it.
 *
 * A registry belongs to one workspace. An observation for another workspace is a
 * programming error and throws rather than mixing two machines' ports.
 */

export type PortProtocol = "http" | "https" | "unknown";
export type PortStatus = "starting" | "ready" | "unavailable";

/** PRD §4.3, field for field. */
export interface WorkspacePort {
  id: string;
  workspaceId: string;
  port: number;
  protocol: PortProtocol;
  status: PortStatus;
  processId?: string;
  command?: string;
  detectedAt: number;
  lastCheckedAt?: number;
  previewUrl?: string;
}

/** One port as discovery saw it in a successful poll. */
export interface ObservedPort {
  port: number;
  protocol: PortProtocol;
  /** `unavailable` here means "listening, but the host could not reach it". */
  status: PortStatus;
  processId?: string;
  command?: string;
  previewUrl?: string;
  /**
   * Identity of the listening socket (its inode). A server that restarts between two polls
   * keeps the port but gets a new socket, so this catches a restart even when the pid
   * could not be read.
   */
  instance?: string;
}

export interface PortObservation {
  workspaceId: string;
  ports: readonly ObservedPort[];
}

export type PortEvent =
  | { type: "port.opened"; workspaceId: string; at: number; port: WorkspacePort }
  | {
      type: "port.changed";
      workspaceId: string;
      at: number;
      port: WorkspacePort;
      previous: WorkspacePort;
      /** `process` when the pid changed (reuse or restart); `socket` when only the inode did. */
      reason: "process" | "socket";
    }
  | {
      type: "port.updated";
      workspaceId: string;
      at: number;
      port: WorkspacePort;
      previous: WorkspacePort;
    }
  | { type: "port.closed"; workspaceId: string; at: number; port: WorkspacePort };

export interface PortRegistryState {
  readonly workspaceId: string;
  /** Sorted by port number. */
  readonly ports: readonly WorkspacePort[];
  /** When each port that is no longer listening was first missed. */
  readonly missingSince: Readonly<Record<number, number>>;
  /** Socket identity per port, from the last observation that carried one. */
  readonly instances: Readonly<Record<number, string>>;
}

export interface ReconcileOptions {
  /** How long a port may be missing before its record is removed. Default 5000 ms. */
  graceMs?: number;
}

export interface ReconcileResult {
  state: PortRegistryState;
  events: PortEvent[];
}

export const DEFAULT_PORT_GRACE_MS = 5_000;

export function portId(workspaceId: string, port: number): string {
  return `${workspaceId}:${port}`;
}

export function emptyPortState(workspaceId: string): PortRegistryState {
  return { workspaceId, ports: [], missingSince: {}, instances: {} };
}

export function reconcilePorts(
  previous: PortRegistryState,
  observation: PortObservation,
  now: number,
  options: ReconcileOptions = {},
): ReconcileResult {
  const { workspaceId } = previous;
  if (observation.workspaceId !== workspaceId) {
    throw new Error(
      `Port observation for workspace "${observation.workspaceId}" applied to the registry of "${workspaceId}".`,
    );
  }
  const graceMs = options.graceMs ?? DEFAULT_PORT_GRACE_MS;
  const events: PortEvent[] = [];
  const byPort = new Map(previous.ports.map((entry) => [entry.port, entry]));
  const observed = new Map<number, ObservedPort>();
  for (const entry of observation.ports) observed.set(entry.port, entry);

  const next: WorkspacePort[] = [];
  const missingSince: Record<number, number> = {};
  const instances: Record<number, string> = {};

  for (const seen of observed.values()) {
    const before = byPort.get(seen.port);
    const instance = seen.instance ?? previous.instances[seen.port];
    if (instance !== undefined) instances[seen.port] = instance;

    if (!before) {
      const port = build(workspaceId, seen, now, now);
      next.push(port);
      events.push({ type: "port.opened", workspaceId, at: now, port });
      continue;
    }

    const reason = changeReason(before, seen, previous.instances[seen.port]);
    if (reason) {
      const port = build(workspaceId, seen, now, now);
      next.push(port);
      events.push({ type: "port.changed", workspaceId, at: now, port, previous: before, reason });
      continue;
    }

    // Same server: keep what the observation could not see (a failed `ss` loses the pid).
    const port = build(workspaceId, seen, before.detectedAt, now, before);
    next.push(port);
    if (differs(before, port)) {
      events.push({ type: "port.updated", workspaceId, at: now, port, previous: before });
    }
  }

  for (const before of previous.ports) {
    if (observed.has(before.port)) continue;
    const since = previous.missingSince[before.port] ?? now;
    if (now - since >= graceMs) {
      events.push({ type: "port.closed", workspaceId, at: now, port: before });
      continue;
    }
    missingSince[before.port] = since;
    const instance = previous.instances[before.port];
    if (instance !== undefined) instances[before.port] = instance;
    if (before.status === "unavailable") {
      next.push(before);
      continue;
    }
    const port: WorkspacePort = { ...before, status: "unavailable", lastCheckedAt: now };
    next.push(port);
    events.push({ type: "port.updated", workspaceId, at: now, port, previous: before });
  }

  next.sort((a, b) => a.port - b.port);
  return { state: { workspaceId, ports: next, missingSince, instances }, events };
}

/**
 * The runtime is gone (or discovery failed repeatedly): keep the records, but stop
 * claiming any of them is reachable.
 */
export function markPortsUnavailable(previous: PortRegistryState, now: number): ReconcileResult {
  const events: PortEvent[] = [];
  const ports = previous.ports.map((before) => {
    if (before.status === "unavailable") return before;
    const port: WorkspacePort = { ...before, status: "unavailable" };
    events.push({
      type: "port.updated",
      workspaceId: previous.workspaceId,
      at: now,
      port,
      previous: before,
    });
    return port;
  });
  if (events.length === 0) return { state: previous, events };
  return { state: { ...previous, ports }, events };
}

function changeReason(
  before: WorkspacePort,
  seen: ObservedPort,
  previousInstance: string | undefined,
): "process" | "socket" | null {
  if (seen.processId !== undefined && before.processId !== undefined) {
    if (seen.processId !== before.processId) return "process";
  }
  if (seen.instance !== undefined && previousInstance !== undefined) {
    if (seen.instance !== previousInstance) return "socket";
  }
  return null;
}

function build(
  workspaceId: string,
  seen: ObservedPort,
  detectedAt: number,
  now: number,
  before?: WorkspacePort,
): WorkspacePort {
  const processId = seen.processId ?? before?.processId;
  const command = seen.command ?? before?.command;
  return {
    id: portId(workspaceId, seen.port),
    workspaceId,
    port: seen.port,
    protocol: seen.protocol,
    status: seen.status,
    ...(processId !== undefined ? { processId } : {}),
    ...(command !== undefined ? { command } : {}),
    detectedAt,
    lastCheckedAt: now,
    ...(seen.previewUrl !== undefined ? { previewUrl: seen.previewUrl } : {}),
  };
}

/** Whether anything but the check time changed. */
function differs(a: WorkspacePort, b: WorkspacePort): boolean {
  return (
    a.protocol !== b.protocol ||
    a.status !== b.status ||
    a.processId !== b.processId ||
    a.command !== b.command ||
    a.previewUrl !== b.previewUrl
  );
}

export type PortListener = (ports: readonly WorkspacePort[], events: readonly PortEvent[]) => void;

/** A stateful holder around the pure functions, with change notification. */
export interface PortRegistry {
  readonly workspaceId: string;
  state(): PortRegistryState;
  /** Current ports, sorted by number. The array is replaced, never mutated. */
  ports(): readonly WorkspacePort[];
  get(port: number): WorkspacePort | undefined;
  apply(observation: PortObservation, now: number): PortEvent[];
  markUnavailable(now: number): PortEvent[];
  /** Forget every port (workspace deleted or replaced), emitting `port.closed` for each. */
  clear(now: number): PortEvent[];
  /** Called after every change that produced events. Returns the unsubscribe function. */
  subscribe(listener: PortListener): () => void;
}

export function createPortRegistry(
  workspaceId: string,
  options: ReconcileOptions = {},
): PortRegistry {
  let state = emptyPortState(workspaceId);
  const listeners = new Set<PortListener>();

  const commit = (result: ReconcileResult): PortEvent[] => {
    state = result.state;
    if (result.events.length > 0) {
      for (const listener of [...listeners]) listener(state.ports, result.events);
    }
    return result.events;
  };

  return {
    workspaceId,
    state: () => state,
    ports: () => state.ports,
    get: (port) => state.ports.find((entry) => entry.port === port),
    apply: (observation, now) => commit(reconcilePorts(state, observation, now, options)),
    markUnavailable: (now) => commit(markPortsUnavailable(state, now)),
    clear: (now) =>
      commit({
        state: emptyPortState(workspaceId),
        events: state.ports.map((port) => ({
          type: "port.closed" as const,
          workspaceId,
          at: now,
          port,
        })),
      }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
