/**
 * Workspace port discovery (PRD 07 §4.2-4.3, §11.1, §16-17).
 *
 * The Unkernel SDK emits no "a port started listening" event (audit D8), so discovery polls
 * the guest:
 *
 * 1. every `intervalMs` (default 3 s) it reads `/proc/net/tcp` — one `cat`, 0.2-0.4 s —
 *    and keeps the LISTEN sockets the gateway can reach (loopback and wildcard binds);
 * 2. only when that set changes (a port or a socket inode differs) it runs `ss -ltnpH`
 *    (~0.6 s) to learn the owning pid, then `cat /proc/<pid>/cmdline` once per new pid
 *    for a readable command (`node server.js 3000` rather than `node-MainThread`);
 * 3. it reconciles the result into the workspace's `PortRegistry` (`registry.ts` holds
 *    every lifecycle rule), first as `starting`, then — after the optional injected
 *    `probe` answers — as `ready` with a protocol.
 *
 * Failure policy: a failed or timed-out poll never drops a known port. After
 * `failureThreshold` consecutive failures every port is marked `unavailable` (still
 * listed); the next successful poll reconciles them. While the environment is not `ready`
 * no command is sent at all, every port is `unavailable`, and the moment it reports
 * `ready` again discovery polls immediately and reconciles (pids from a previous boot
 * mean nothing, so the pid/probe caches are dropped).
 *
 * What is hidden, and why (nothing else is): sockets bound to an address the gateway
 * cannot dial (anything but 127.x / 0.0.0.0 — `connect()` always targets 127.0.0.1), and
 * Larpable's own static preview server, recognised by its command line
 * (`.larpable/preview-server.mjs`), because its content is already the Preview and it is
 * not a service the user started. The kernel's kwtty bridge speaks vsock, not TCP, so it
 * never appears in `/proc/net/tcp` in the first place.
 */

import type { ExecutionEnvironment } from "../env/execution";
import { PREVIEW_SERVER_DIR, PREVIEW_SERVER_SCRIPT } from "../preview/guest-server";
import { isForwardableAddress, parseProcNetTcp } from "./proc-net-tcp";
import {
  createPortRegistry,
  DEFAULT_PORT_GRACE_MS,
  type ObservedPort,
  type PortEvent,
  type PortListener,
  type PortProtocol,
  type PortRegistry,
  type WorkspacePort,
} from "./registry";
import { parseSsListening } from "./ss";

export interface GuestCommandResult {
  stdout: string;
  stderr?: string;
  exitCode: number | null;
}

/** Runs one argv in the guest. Never a shell string: nothing here needs quoting. */
export type GuestCommandRunner = (
  file: string,
  args: readonly string[],
  options: { timeoutMs: number; signal: AbortSignal },
) => Promise<GuestCommandResult>;

export interface PortProbeResult {
  /** False when nothing accepted the connection (yet). */
  reachable: boolean;
  /** The first line the server answered with, e.g. `HTTP/1.1 200 OK`. */
  statusLine?: string | null;
  /** Set to override the classification of `statusLine`. */
  protocol?: PortProtocol;
}

/** Checks a port from the host side; the gateway provides the real one (HTTP over `connect`). */
export type PortProbe = (
  port: number,
  options: { timeoutMs: number; signal: AbortSignal },
) => Promise<PortProbeResult>;

export type PortDiagnostic =
  | { type: "poll.ok"; workspaceId: string; at: number; ports: number[]; durationMs: number }
  | { type: "poll.failed"; workspaceId: string; at: number; error: string; consecutiveFailures: number }
  | { type: "enrich.failed"; workspaceId: string; at: number; error: string }
  | { type: "probe.failed"; workspaceId: string; at: number; port: number; error: string }
  | { type: "environment.disconnected"; workspaceId: string; at: number; status: string }
  | { type: "environment.reconnected"; workspaceId: string; at: number }
  | { type: "port.event"; workspaceId: string; at: number; event: PortEvent["type"]; port: number };

export interface PortDiscoveryDiagnostics {
  workspaceId: string;
  environmentReady: boolean;
  polling: boolean;
  lastPollAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  consecutiveFailures: number;
  /** The newest diagnostics, oldest first (bounded). */
  recent: readonly PortDiagnostic[];
}

export interface PortDiscoveryOptions {
  environment: Pick<ExecutionEnvironment, "status" | "onStatus" | "executeArgv">;
  workspaceId: string;
  intervalMs?: number;
  now?: () => number;
  /** Default: `environment.executeArgv`, which throws before `ready`. */
  runCommand?: GuestCommandRunner;
  /** Without one every listening port is `ready` with protocol `unknown`. */
  probe?: PortProbe;
  /** Per guest command. Default 5000 ms. */
  commandTimeoutMs?: number;
  /** Per probe. Default 3000 ms. */
  probeTimeoutMs?: number;
  /**
   * Failed probes (refused, error or timeout) before a listening port is shown
   * `unavailable` instead of `starting`. It is still probed on every poll. Default 3.
   */
  maxProbeAttempts?: number;
  /** Consecutive failed polls before known ports turn `unavailable`. Default 3. */
  failureThreshold?: number;
  /** How long a vanished port stays listed (as `unavailable`). Default 5000 ms. */
  graceMs?: number;
  /** Look up `/proc/<pid>/cmdline` for a full command. Default true. */
  resolveCommands?: boolean;
  /** Preview URL for an HTTP port (the gateway route). */
  previewUrl?: (port: number) => string | undefined;
  /** Hide a socket from the user. Default: Larpable's own preview server only. */
  isInternal?: (socket: { port: number; command?: string }) => boolean;
  onDiagnostic?: (event: PortDiagnostic) => void;
  /** Start polling right away. Default true. */
  autoStart?: boolean;
}

export interface PortDiscovery {
  readonly workspaceId: string;
  readonly registry: PortRegistry;
  ports(): readonly WorkspacePort[];
  subscribe(listener: PortListener): () => void;
  /** Poll now (after any poll in flight). Resolves when the registry is up to date. */
  refreshNow(): Promise<void>;
  start(): void;
  /** Stop polling, cancel guest commands and probes. The registry keeps its last state. */
  dispose(): void;
  diagnostics(): PortDiscoveryDiagnostics;
}

export const DEFAULT_DISCOVERY_INTERVAL_MS = 3_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 5_000;
const DEFAULT_PROBE_TIMEOUT_MS = 3_000;
const MAX_COMMAND_LENGTH = 200;
const MAX_RECENT = 50;
const HTTP_STATUS_LINE = /^HTTP\/\d(?:\.\d)?\s+\d{3}(?:\s|$)/;

/** `HTTP/1.1 200 OK` → `http`; anything else (or nothing) → `unknown`. */
export function protocolFromStatusLine(line: string | null | undefined): PortProtocol {
  return line && HTTP_STATUS_LINE.test(line.trim()) ? "http" : "unknown";
}

/** Larpable's own guest preview server (`src/preview/guest-server.ts`). */
export function isLarpablePreviewServer(socket: { command?: string }): boolean {
  return socket.command?.includes(`${PREVIEW_SERVER_DIR}/${PREVIEW_SERVER_SCRIPT}`) ?? false;
}

/** `/proc/<pid>/cmdline` (NUL-separated argv) → `node server.js 3000`. */
export function formatCmdline(raw: string): string | undefined {
  const text = raw.split("\0").filter((part) => part.length > 0).join(" ").trim();
  if (text.length === 0) return undefined;
  return text.length > MAX_COMMAND_LENGTH ? `${text.slice(0, MAX_COMMAND_LENGTH - 1)}…` : text;
}

interface ListeningSocket {
  port: number;
  /** Inode(s) of the port's LISTEN sockets, sorted and joined. */
  instance: string;
}

interface Owner {
  instance: string;
  pid?: number;
  command?: string;
}

interface ProbeState {
  attempts: number;
  protocol?: PortProtocol;
  inflight: boolean;
}

export function createPortDiscovery(options: PortDiscoveryOptions): PortDiscovery {
  const {
    environment,
    workspaceId,
    probe,
    previewUrl,
    onDiagnostic,
  } = options;
  const intervalMs = options.intervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS;
  const now = options.now ?? Date.now;
  const commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const maxProbeAttempts = options.maxProbeAttempts ?? 3;
  const failureThreshold = Math.max(1, options.failureThreshold ?? 3);
  const resolveCommands = options.resolveCommands ?? true;
  const isInternal = options.isInternal ?? isLarpablePreviewServer;
  const registry = createPortRegistry(workspaceId, {
    graceMs: options.graceMs ?? DEFAULT_PORT_GRACE_MS,
  });

  const abort = new AbortController();
  const runCommand: GuestCommandRunner =
    options.runCommand ??
    ((file, args, run) =>
      environment.executeArgv(file, args, { timeoutMs: run.timeoutMs, signal: run.signal }));

  let started = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  let unsubscribeStatus: (() => void) | null = null;

  let disconnected = false;
  let failures = 0;
  let failedUnavailable = false;
  let lastPollAt: number | null = null;
  let lastSuccessAt: number | null = null;
  let lastError: string | null = null;
  const recent: PortDiagnostic[] = [];

  /** Owner per port, valid while the port's socket instance is unchanged. */
  const owners = new Map<number, Owner>();
  /** Instance key the owners were last read for; `null` forces `ss`. */
  let enrichedKey: string | null = null;
  /** Failed `ss` runs for one key; bounded so a broken `ss` is not rerun on every poll. */
  let enrichFailures = { key: "", count: 0 };
  const cmdlines = new Map<number, string | undefined>();
  const probes = new Map<string, ProbeState>();
  let lastSockets: ListeningSocket[] = [];

  const diagnose = (event: PortDiagnostic): void => {
    recent.push(event);
    if (recent.length > MAX_RECENT) recent.shift();
    onDiagnostic?.(event);
  };

  registry.subscribe((_ports, events) => {
    for (const event of events) {
      diagnose({
        type: "port.event",
        workspaceId,
        at: event.at,
        event: event.type,
        port: event.port.port,
      });
    }
  });

  const run = async (file: string, args: readonly string[]): Promise<string> => {
    const result = await runCommand(file, args, {
      timeoutMs: commandTimeoutMs,
      signal: abort.signal,
    });
    if (result.exitCode !== 0) {
      const detail = (result.stderr ?? "").trim().split("\n")[0] ?? "";
      throw new Error(
        `\`${[file, ...args].join(" ")}\` exited with ${String(result.exitCode)}${detail ? `: ${detail}` : ""}`,
      );
    }
    return result.stdout;
  };

  const ready = (): boolean => environment.status() === "ready";

  const onDisconnected = (status: string): void => {
    if (disconnected) return;
    disconnected = true;
    // A reboot reuses pids and sockets for different programs: nothing cached survives it.
    owners.clear();
    cmdlines.clear();
    probes.clear();
    enrichedKey = null;
    failures = 0;
    failedUnavailable = false;
    diagnose({ type: "environment.disconnected", workspaceId, at: now(), status });
    registry.markUnavailable(now());
  };

  const listening = (text: string): ListeningSocket[] => {
    const inodes = new Map<number, number[]>();
    for (const socket of parseProcNetTcp(text)) {
      if (!isForwardableAddress(socket.localAddress)) continue;
      const list = inodes.get(socket.port) ?? [];
      list.push(socket.inode);
      inodes.set(socket.port, list);
    }
    return [...inodes.entries()]
      .map(([port, list]) => ({ port, instance: list.sort((a, b) => a - b).join("+") }))
      .sort((a, b) => a.port - b.port);
  };

  const enrich = async (sockets: ListeningSocket[], key: string): Promise<void> => {
    let text: string;
    try {
      text = await run("ss", ["-ltnpH"]);
    } catch (error) {
      enrichFailures = {
        key,
        count: enrichFailures.key === key ? enrichFailures.count + 1 : 1,
      };
      diagnose({ type: "enrich.failed", workspaceId, at: now(), error: message(error) });
      return;
    }
    const byPort = new Map<number, { pid?: number; command?: string }>();
    for (const row of parseSsListening(text)) {
      if (!isForwardableAddress(row.address)) continue;
      const known = byPort.get(row.port);
      if (!known || (known.pid === undefined && row.pid !== undefined)) {
        byPort.set(row.port, { pid: row.pid, command: row.command });
      }
    }
    owners.clear();
    for (const socket of sockets) {
      const row = byPort.get(socket.port);
      owners.set(socket.port, { instance: socket.instance, pid: row?.pid, command: row?.command });
    }
    enrichedKey = key;

    if (!resolveCommands) return;
    const pids = new Set<number>();
    for (const owner of owners.values()) if (owner.pid !== undefined) pids.add(owner.pid);
    for (const pid of cmdlines.keys()) if (!pids.has(pid)) cmdlines.delete(pid);
    await Promise.all(
      [...pids]
        .filter((pid) => !cmdlines.has(pid))
        .map(async (pid) => {
          try {
            cmdlines.set(pid, formatCmdline(await run("cat", [`/proc/${pid}/cmdline`])));
          } catch {
            // The process may have exited between `ss` and here; ss's name stands in.
            cmdlines.set(pid, undefined);
          }
        }),
    );
  };

  const probeKey = (socket: ListeningSocket): string => `${socket.port}:${socket.instance}`;

  const observe = (sockets: ListeningSocket[]): ObservedPort[] => {
    const observed: ObservedPort[] = [];
    for (const socket of sockets) {
      const owner = owners.get(socket.port);
      const current = owner && owner.instance === socket.instance ? owner : undefined;
      const pid = current?.pid;
      const command = (pid !== undefined ? cmdlines.get(pid) : undefined) ?? current?.command;
      if (isInternal({ port: socket.port, command })) continue;

      let protocol: PortProtocol = "unknown";
      let status: ObservedPort["status"] = "ready";
      if (probe) {
        const state = probes.get(probeKey(socket));
        if (state?.protocol) protocol = state.protocol;
        else status = (state?.attempts ?? 0) < maxProbeAttempts ? "starting" : "unavailable";
      }
      const url = protocol === "http" ? previewUrl?.(socket.port) : undefined;
      observed.push({
        port: socket.port,
        protocol,
        status,
        instance: socket.instance,
        ...(pid !== undefined ? { processId: String(pid) } : {}),
        ...(command !== undefined ? { command } : {}),
        ...(url !== undefined ? { previewUrl: url } : {}),
      });
    }
    return observed;
  };

  const apply = (sockets: ListeningSocket[]): void => {
    registry.apply({ workspaceId, ports: observe(sockets) }, now());
  };

  /** Probe ports that still need it; true when any answer changed what is known. */
  const runProbes = async (sockets: ListeningSocket[]): Promise<boolean> => {
    if (!probe) return false;
    const live = new Set(sockets.map(probeKey));
    for (const key of probes.keys()) if (!live.has(key)) probes.delete(key);

    const pending = sockets.filter((socket) => {
      if (!registry.get(socket.port)) return false; // hidden as internal
      const state = probes.get(probeKey(socket));
      return !state || (!state.protocol && !state.inflight);
    });
    if (pending.length === 0) return false;

    const outcomes = await Promise.all(
      pending.map(async (socket) => {
        const key = probeKey(socket);
        const state: ProbeState = probes.get(key) ?? { attempts: 0, inflight: false };
        probes.set(key, state);
        state.inflight = true;
        try {
          const result = await probeWithTimeout(probe, socket.port, probeTimeoutMs, abort.signal);
          state.attempts += 1;
          if (result.reachable) {
            state.protocol = result.protocol ?? protocolFromStatusLine(result.statusLine);
            return true;
          }
          return state.attempts === maxProbeAttempts;
        } catch (error) {
          state.attempts += 1;
          diagnose({
            type: "probe.failed",
            workspaceId,
            at: now(),
            port: socket.port,
            error: message(error),
          });
          return state.attempts === maxProbeAttempts;
        } finally {
          state.inflight = false;
        }
      }),
    );
    return outcomes.some(Boolean);
  };

  const poll = async (): Promise<void> => {
    if (disposed) return;
    if (!ready()) {
      onDisconnected(environment.status());
      return;
    }
    const startedAt = now();
    lastPollAt = startedAt;

    let text: string;
    try {
      text = await run("cat", ["/proc/net/tcp"]);
    } catch (error) {
      if (disposed) return;
      if (!ready()) {
        onDisconnected(environment.status());
        return;
      }
      failures += 1;
      lastError = message(error);
      diagnose({
        type: "poll.failed",
        workspaceId,
        at: now(),
        error: lastError,
        consecutiveFailures: failures,
      });
      if (failures >= failureThreshold && !failedUnavailable) {
        failedUnavailable = true;
        registry.markUnavailable(now());
      }
      return;
    }
    if (disposed) return;
    if (!ready()) {
      onDisconnected(environment.status());
      return;
    }

    if (disconnected) {
      disconnected = false;
      diagnose({ type: "environment.reconnected", workspaceId, at: now() });
    }
    failures = 0;
    failedUnavailable = false;
    lastError = null;

    const sockets = listening(text);
    lastSockets = sockets;
    const key = sockets.map((socket) => `${socket.port}/${socket.instance}`).join(",");
    const gaveUp = enrichFailures.key === key && enrichFailures.count >= failureThreshold;
    if (key !== enrichedKey && sockets.length > 0 && !gaveUp) await enrich(sockets, key);
    if (disposed) return;

    apply(sockets);
    lastSuccessAt = now();
    diagnose({
      type: "poll.ok",
      workspaceId,
      at: lastSuccessAt,
      ports: sockets.map((socket) => socket.port),
      durationMs: lastSuccessAt - startedAt,
    });

    if (await runProbes(sockets)) {
      if (!disposed && lastSockets === sockets) apply(sockets);
    }
  };

  const schedule = (): void => {
    if (disposed || !started) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void cycle();
    }, intervalMs);
  };

  const cycle = (): Promise<void> => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const current = poll()
      .catch((error: unknown) => {
        lastError = message(error);
      })
      .finally(() => {
        if (inflight === current) inflight = null;
        schedule();
      });
    inflight = current;
    return current;
  };

  const refreshNow = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (queued) return queued;
    if (inflight) {
      const next = inflight.then(() => {
        queued = null;
        return disposed ? undefined : cycle();
      });
      queued = next;
      return next;
    }
    return cycle();
  };

  const start = (): void => {
    if (started || disposed) return;
    started = true;
    unsubscribeStatus = environment.onStatus((snapshot) => {
      if (disposed) return;
      if (snapshot.status === "ready") {
        if (disconnected) void refreshNow();
      } else {
        onDisconnected(snapshot.status);
      }
    });
    void refreshNow();
  };

  if (options.autoStart ?? true) start();

  return {
    workspaceId,
    registry,
    ports: () => registry.ports(),
    subscribe: (listener) => registry.subscribe(listener),
    refreshNow,
    start,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      unsubscribeStatus?.();
      unsubscribeStatus = null;
      abort.abort();
    },
    diagnostics: () => ({
      workspaceId,
      environmentReady: ready(),
      polling: started && !disposed,
      lastPollAt,
      lastSuccessAt,
      lastError,
      consecutiveFailures: failures,
      recent: [...recent],
    }),
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Run one probe with its own deadline; its signal fires on timeout and on dispose. */
function probeWithTimeout(
  probe: PortProbe,
  port: number,
  timeoutMs: number,
  disposed: AbortSignal,
): Promise<PortProbeResult> {
  const controller = new AbortController();
  const onDispose = (): void => controller.abort();
  disposed.addEventListener("abort", onDispose);
  return new Promise<PortProbeResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`probe timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    probe(port, { timeoutMs, signal: controller.signal })
      .then(resolve, (error: unknown) => {
        reject(error instanceof Error ? error : new Error(String(error)));
      })
      .finally(() => {
        clearTimeout(timer);
        disposed.removeEventListener("abort", onDispose);
      });
  });
}
