/**
 * Port discovery against a FakeEnvironment that answers `cat /proc/net/tcp`, `ss -ltnpH`
 * and `cat /proc/<pid>/cmdline` from a scripted guest, under fake timers.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeEnvironment, type FakeCommandResult } from "../../src/env/fake-environment";
import {
  createPortDiscovery,
  formatCmdline,
  isLarpablePreviewServer,
  protocolFromStatusLine,
  type PortDiagnostic,
  type PortDiscovery,
  type PortDiscoveryOptions,
  type PortProbe,
} from "../../src/ports/discovery";
import type { PortEvent } from "../../src/ports/registry";
import { procNetTcp, ssOutput, type FakeOwner, type FakeSocket } from "./helpers";

interface Guest {
  sockets: FakeSocket[];
  owners: FakeOwner[];
  cmdlines: Record<number, string>;
  /** Make `cat /proc/net/tcp` fail / hang. */
  tcp: "ok" | "fail" | "hang";
  ss: "ok" | "fail";
  commands: string[];
}

let guest: Guest;
let clock: number;
let discovery: PortDiscovery | null = null;

function answer(command: string): FakeCommandResult | Promise<FakeCommandResult> {
  guest.commands.push(command);
  if (command === "cat /proc/net/tcp") {
    if (guest.tcp === "fail") return { stderr: "cat: boom\n", exitCode: 1 };
    if (guest.tcp === "hang") return new Promise(() => undefined);
    return { stdout: procNetTcp(guest.sockets) };
  }
  if (command === "ss -ltnpH") {
    if (guest.ss === "fail") return { exitCode: 1 };
    return { stdout: ssOutput(guest.owners) };
  }
  const cmdline = /^cat \/proc\/(\d+)\/cmdline$/.exec(command);
  if (cmdline) {
    const text = guest.cmdlines[Number(cmdline[1])];
    return text === undefined ? { stderr: "No such file\n", exitCode: 1 } : { stdout: text };
  }
  return { exitCode: 127 };
}

async function readyEnvironment(): Promise<FakeEnvironment> {
  const environment = new FakeEnvironment({ fallback: answer, now: () => clock });
  await environment.initialize();
  return environment;
}

function discover(
  environment: FakeEnvironment,
  options: Partial<PortDiscoveryOptions> = {},
): PortDiscovery {
  discovery = createPortDiscovery({
    environment,
    workspaceId: "ws-1",
    now: () => clock,
    ...options,
  });
  return discovery;
}

/** Advance both the fake clock and the timers. */
async function advance(ms: number): Promise<void> {
  clock += ms;
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  clock = 1_000;
  guest = { sockets: [], owners: [], cmdlines: {}, tcp: "ok", ss: "ok", commands: [] };
});

afterEach(() => {
  discovery?.dispose();
  discovery = null;
  vi.useRealTimers();
});

describe("createPortDiscovery", () => {
  it("discovers a listening port with its pid and command line", async () => {
    guest.sockets = [{ port: 3000, inode: 11 }];
    guest.owners = [{ port: 3000, pid: 407, name: "node-MainThread" }];
    guest.cmdlines[407] = "node\u0000server.js\u00003000\u0000";
    const environment = await readyEnvironment();
    const found = discover(environment);
    await vi.advanceTimersByTimeAsync(0);

    expect(found.ports()).toEqual([
      {
        id: "ws-1:3000",
        workspaceId: "ws-1",
        port: 3000,
        protocol: "unknown",
        status: "ready",
        processId: "407",
        command: "node server.js 3000",
        detectedAt: 1_000,
        lastCheckedAt: 1_000,
      },
    ]);
    expect(guest.commands).toEqual(["cat /proc/net/tcp", "ss -ltnpH", "cat /proc/407/cmdline"]);
  });

  it("polls /proc/net/tcp on the interval and runs ss only when the set changes", async () => {
    guest.sockets = [{ port: 3000, inode: 11 }];
    guest.owners = [{ port: 3000, pid: 1 }];
    const environment = await readyEnvironment();
    discover(environment, { resolveCommands: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(guest.commands).toEqual(["cat /proc/net/tcp", "ss -ltnpH"]);

    await advance(3_000);
    await advance(3_000);
    expect(guest.commands.filter((command) => command === "ss -ltnpH")).toHaveLength(1);
    expect(guest.commands.filter((command) => command === "cat /proc/net/tcp")).toHaveLength(3);

    guest.sockets.push({ port: 5173, inode: 12 });
    guest.owners.push({ port: 5173, pid: 2, name: "vite" });
    await advance(3_000);
    expect(guest.commands.filter((command) => command === "ss -ltnpH")).toHaveLength(2);
    expect(discovery?.ports().map((port) => [port.port, port.command])).toEqual([
      [3000, "node"],
      [5173, "vite"],
    ]);
  });

  it("detects stop, restart and reuse", async () => {
    guest.sockets = [{ port: 3000, inode: 11 }];
    guest.owners = [{ port: 3000, pid: 1, name: "node" }];
    const environment = await readyEnvironment();
    const found = discover(environment, { resolveCommands: false, graceMs: 5_000 });
    const events: PortEvent[] = [];
    found.subscribe((_ports, batch) => events.push(...batch));
    await found.refreshNow();

    // Restart: same port, new socket and pid, between two polls.
    guest.sockets = [{ port: 3000, inode: 21 }];
    guest.owners = [{ port: 3000, pid: 2, name: "bun" }];
    await advance(3_000);
    expect(events.at(-1)).toMatchObject({ type: "port.changed", reason: "process" });
    expect(found.ports()[0]).toMatchObject({ processId: "2", command: "bun", detectedAt: 4_000 });

    // Stop: unavailable at once, closed after the grace period.
    guest.sockets = [];
    guest.owners = [];
    await advance(3_000);
    expect(found.ports()[0]?.status).toBe("unavailable");
    await advance(3_000);
    expect(found.ports()[0]?.status).toBe("unavailable");
    await advance(3_000);
    expect(found.ports()).toEqual([]);
    expect(events.at(-1)?.type).toBe("port.closed");
  });

  it("hides unreachable binds and Larpable's own preview server", async () => {
    guest.sockets = [
      { port: 3000, inode: 1, address: "0.0.0.0" },
      { port: 4000, inode: 2, address: "10.0.2.15" },
      { port: 8123, inode: 3 },
    ];
    guest.owners = [
      { port: 3000, pid: 10, address: "0.0.0.0" },
      { port: 4000, pid: 11, address: "10.0.2.15" },
      { port: 8123, pid: 12 },
    ];
    guest.cmdlines[10] = "bun\u0000run\u0000dev";
    guest.cmdlines[12] = "node\u0000/workspace/.larpable/preview-server.mjs\u00008123\u0000/workspace/dist";
    const environment = await readyEnvironment();
    const found = discover(environment);
    await found.refreshNow();
    expect(found.ports().map((port) => [port.port, port.command])).toEqual([[3000, "bun run dev"]]);
  });

  it("merges several sockets on one port and survives missing owners", async () => {
    guest.sockets = [
      { port: 3000, inode: 2, address: "0.0.0.0" },
      { port: 3000, inode: 1 },
      { port: 5432, inode: 3 },
    ];
    guest.owners = [{ port: 3000, address: "0.0.0.0" }, { port: 3000, pid: 9 }, { port: 5432 }];
    const environment = await readyEnvironment();
    const found = discover(environment);
    await found.refreshNow();
    // pid 9 has no readable cmdline: the ss name stands in.
    expect(found.ports().map((port) => [port.port, port.processId, port.command])).toEqual([
      [3000, "9", "node"],
      [5432, undefined, undefined],
    ]);
  });

  it("keeps known ports through failures, then marks them unavailable", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }];
    guest.owners = [{ port: 3000, pid: 1 }];
    const diagnostics: PortDiagnostic[] = [];
    const environment = await readyEnvironment();
    const found = discover(environment, {
      resolveCommands: false,
      failureThreshold: 2,
      onDiagnostic: (event) => diagnostics.push(event),
    });
    await found.refreshNow();

    guest.tcp = "fail";
    await advance(3_000);
    expect(found.ports()[0]?.status).toBe("ready");
    expect(found.diagnostics()).toMatchObject({ consecutiveFailures: 1, polling: true });
    expect(found.diagnostics().lastError).toMatch(/exited with 1: cat: boom/);

    await advance(3_000);
    expect(found.ports()[0]?.status).toBe("unavailable");

    guest.tcp = "ok";
    await advance(3_000);
    expect(found.ports()[0]?.status).toBe("ready");
    expect(found.diagnostics()).toMatchObject({ consecutiveFailures: 0, lastError: null });
    expect(diagnostics.map((event) => event.type)).toContain("poll.failed");
  });

  it("treats a hung command as a failure through the timeout runner", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }];
    const environment = await readyEnvironment();
    const runCommand = vi.fn(
      async (file: string, args: readonly string[], options: { timeoutMs: number }) => {
        if (guest.tcp === "hang") {
          await new Promise((resolve) => setTimeout(resolve, options.timeoutMs));
          throw new Error(`${file} timed out`);
        }
        return environment.executeArgv(file, args);
      },
    );
    const found = discover(environment, {
      runCommand,
      commandTimeoutMs: 1_000,
      failureThreshold: 1,
      resolveCommands: false,
    });
    await found.refreshNow();
    expect(found.ports()).toHaveLength(1);

    guest.tcp = "hang";
    await advance(3_000);
    await advance(1_000);
    expect(found.ports()[0]?.status).toBe("unavailable");
    expect(found.diagnostics().lastError).toBe("cat timed out");
    expect(runCommand.mock.calls[0]?.[2]).toMatchObject({ timeoutMs: 1_000 });
  });

  it("stops while the environment is down and reconciles after reconnection", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }];
    guest.owners = [{ port: 3000, pid: 1 }];
    const diagnostics: PortDiagnostic[] = [];
    const environment = await readyEnvironment();
    const found = discover(environment, {
      resolveCommands: false,
      onDiagnostic: (event) => diagnostics.push(event),
    });
    await found.refreshNow();

    await environment.shutdown();
    expect(found.ports()[0]?.status).toBe("unavailable");
    const before = guest.commands.length;
    await advance(9_000);
    expect(guest.commands.length).toBe(before);
    expect(found.diagnostics().environmentReady).toBe(false);

    // The guest comes back with a different server on 5173.
    guest.sockets = [{ port: 5173, inode: 50 }];
    guest.owners = [{ port: 5173, pid: 1, name: "vite" }];
    await environment.initialize();
    await vi.advanceTimersByTimeAsync(0);
    expect(found.ports().map((port) => [port.port, port.status])).toEqual([
      [3000, "unavailable"],
      [5173, "ready"],
    ]);
    expect(guest.commands.slice(before)).toEqual(["cat /proc/net/tcp", "ss -ltnpH"]);
    expect(diagnostics.map((event) => event.type)).toEqual(
      expect.arrayContaining(["environment.disconnected", "environment.reconnected"]),
    );

    await advance(6_000);
    expect(found.ports().map((port) => port.port)).toEqual([5173]);
  });

  it("does not poll before the environment is ready", async () => {
    const environment = new FakeEnvironment({ fallback: answer });
    const found = discover(environment);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(guest.commands).toEqual([]);
    expect(found.ports()).toEqual([]);

    guest.sockets = [{ port: 3000, inode: 1 }];
    await environment.initialize();
    await vi.advanceTimersByTimeAsync(0);
    expect(found.ports().map((port) => port.port)).toEqual([3000]);
  });

  it("treats the environment dropping mid-poll as a disconnection, not a failure", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }];
    const environment = await readyEnvironment();
    let down = false;
    const found = discover(environment, {
      resolveCommands: false,
      environment: {
        status: () => (down ? "stopped" : environment.status()),
        onStatus: () => () => undefined,
        executeArgv: async (file, args, options) => {
          const result = await environment.executeArgv(file, args, options);
          if (down) throw new Error("not ready");
          return result;
        },
      },
    });
    await found.refreshNow();
    down = true;
    // The status flips during the command: the next poll sees "stopped" first.
    await found.refreshNow();
    expect(found.ports()[0]?.status).toBe("unavailable");
    expect(found.diagnostics().consecutiveFailures).toBe(0);
  });

  it("checks status after a command too", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }];
    const environment = await readyEnvironment();
    let calls = 0;
    let fail = false;
    const found = discover(environment, {
      resolveCommands: false,
      environment: {
        status: () => (calls >= 2 ? "error" : "ready"),
        onStatus: () => () => undefined,
        executeArgv: async (file, args, options) => {
          const result = await environment.executeArgv(file, args, options);
          if (fail) throw new Error("lost");
          return result;
        },
      },
      runCommand: async (file, args) => {
        calls += 1;
        return environment.executeArgv(file, args);
      },
    });
    // status() is read before (calls=0) and after (calls=1→ still ready, then 2...).
    await found.refreshNow();
    fail = true;
    await found.refreshNow();
    expect(found.ports().every((port) => port.status === "unavailable")).toBe(true);
  });

  it("retries a failed ss a bounded number of times", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }];
    guest.ss = "fail";
    const environment = await readyEnvironment();
    const found = discover(environment, { failureThreshold: 2 });
    await found.refreshNow();
    expect(found.ports()[0]).toMatchObject({ port: 3000, status: "ready" });
    expect(found.ports()[0]?.processId).toBeUndefined();
    await advance(3_000);
    await advance(3_000);
    await advance(3_000);
    expect(guest.commands.filter((command) => command === "ss -ltnpH")).toHaveLength(2);
    expect(found.diagnostics().recent.some((event) => event.type === "enrich.failed")).toBe(true);
  });

  it("probes new ports: starting until the probe answers, then ready with a protocol", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }, { port: 5432, inode: 2 }];
    const environment = await readyEnvironment();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const probe = vi.fn<PortProbe>(async (port) => {
      await gate;
      return port === 3000
        ? { reachable: true, statusLine: "HTTP/1.1 200 OK" }
        : { reachable: true, statusLine: null };
    });
    const found = discover(environment, {
      resolveCommands: false,
      probe,
      previewUrl: (port) => `/__preview__/port-${port}/`,
    });
    const statuses: string[][] = [];
    found.subscribe((ports) => statuses.push(ports.map((port) => `${port.port}:${port.status}`)));

    const refreshed = found.refreshNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(found.ports().map((port) => port.status)).toEqual(["starting", "starting"]);
    release();
    await refreshed;

    expect(found.ports()).toEqual([
      expect.objectContaining({
        port: 3000,
        status: "ready",
        protocol: "http",
        previewUrl: "/__preview__/port-3000/",
      }),
      expect.objectContaining({ port: 5432, status: "ready", protocol: "unknown" }),
    ]);
    expect(found.ports()[1]?.previewUrl).toBeUndefined();
    expect(statuses).toEqual([
      ["3000:starting", "5432:starting"],
      ["3000:ready", "5432:ready"],
    ]);

    // Known answers are not re-probed.
    await advance(3_000);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("marks a port that never accepts unavailable after repeated probe failures, and re-probes", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }];
    const environment = await readyEnvironment();
    let mode: "refuse" | "throw" | "hang" | "http" = "refuse";
    const probe = vi.fn<PortProbe>(async (_port, { signal }) => {
      if (mode === "throw") throw new Error("ECONNREFUSED");
      if (mode === "hang") {
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject("aborted"));
        });
      }
      if (mode === "http") return { reachable: true, statusLine: "HTTP/1.0 404 Not Found" };
      return { reachable: false };
    });
    const found = discover(environment, {
      resolveCommands: false,
      probe,
      maxProbeAttempts: 3,
      probeTimeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(found.ports()[0]?.status).toBe("starting");

    mode = "throw";
    await advance(3_000);
    expect(found.ports()[0]?.status).toBe("starting");

    mode = "hang";
    await advance(3_000);
    await advance(500);
    expect(found.ports()[0]?.status).toBe("unavailable");
    expect(found.diagnostics().recent.filter((event) => event.type === "probe.failed")).toHaveLength(2);

    mode = "http";
    await advance(3_000);
    expect(found.ports()[0]).toMatchObject({ status: "ready", protocol: "http" });
  });

  it("re-probes a restarted server and honours an explicit protocol", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }];
    const environment = await readyEnvironment();
    const probe = vi.fn<PortProbe>(async () => ({ reachable: true, protocol: "https" as const }));
    const found = discover(environment, { resolveCommands: false, probe });
    await found.refreshNow();
    expect(found.ports()[0]?.protocol).toBe("https");
    guest.sockets = [{ port: 3000, inode: 2 }];
    await advance(3_000);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("does not probe hidden ports", async () => {
    guest.sockets = [{ port: 8123, inode: 1 }];
    guest.owners = [{ port: 8123, pid: 5 }];
    guest.cmdlines[5] = "node\u0000.larpable/preview-server.mjs";
    const environment = await readyEnvironment();
    const probe = vi.fn<PortProbe>(async () => ({ reachable: true }));
    const found = discover(environment, { probe });
    await found.refreshNow();
    expect(probe).not.toHaveBeenCalled();
    expect(found.ports()).toEqual([]);
  });

  it("serialises refreshNow with a poll in flight", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }];
    const environment = await readyEnvironment();
    const found = discover(environment, { resolveCommands: false, autoStart: false });
    const first = found.refreshNow();
    const second = found.refreshNow();
    const third = found.refreshNow();
    expect(third).toBe(second);
    await Promise.all([first, second, third]);
    expect(guest.commands.filter((command) => command === "cat /proc/net/tcp")).toHaveLength(2);
    // Not started: no timer-driven polls.
    await advance(10_000);
    expect(guest.commands.filter((command) => command === "cat /proc/net/tcp")).toHaveLength(2);
  });

  it("dispose stops polling, unsubscribes and cancels commands", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }];
    const environment = await readyEnvironment();
    let signal: AbortSignal | null = null;
    const found = discover(environment, {
      resolveCommands: false,
      runCommand: (file, args, options) => {
        signal = options.signal;
        return environment.executeArgv(file, args);
      },
    });
    await found.refreshNow();
    found.dispose();
    found.dispose();
    found.start();
    const before = guest.commands.length;
    await advance(10_000);
    await environment.shutdown();
    await found.refreshNow();
    expect(guest.commands.length).toBe(before);
    expect((signal as AbortSignal | null)?.aborted).toBe(true);
    expect(found.diagnostics().polling).toBe(false);
    expect(found.ports()[0]?.status).toBe("ready");
  });

  it("dispose during a poll drops its result", async () => {
    guest.sockets = [{ port: 3000, inode: 1 }];
    const environment = await readyEnvironment();
    const found = discover(environment, { resolveCommands: false, autoStart: false });
    const pending = found.refreshNow();
    found.dispose();
    await pending;
    expect(found.ports()).toEqual([]);
  });

  it("dispose during a failing poll is silent", async () => {
    guest.tcp = "fail";
    const environment = await readyEnvironment();
    const found = discover(environment, { autoStart: false });
    const pending = found.refreshNow();
    found.dispose();
    await pending;
    expect(found.diagnostics().consecutiveFailures).toBe(0);
  });

  it("bounds the diagnostics history", async () => {
    guest.tcp = "fail";
    const environment = await readyEnvironment();
    const found = discover(environment, { intervalMs: 10 });
    await advance(1_000);
    expect(found.diagnostics().recent.length).toBe(50);
  });
});

describe("helpers", () => {
  it("classifies HTTP status lines", () => {
    expect(protocolFromStatusLine("HTTP/1.1 200 OK")).toBe("http");
    expect(protocolFromStatusLine("HTTP/2 404")).toBe("http");
    expect(protocolFromStatusLine("  HTTP/1.0 301 Moved\r\n")).toBe("http");
    expect(protocolFromStatusLine("SSH-2.0-OpenSSH")).toBe("unknown");
    expect(protocolFromStatusLine("")).toBe("unknown");
    expect(protocolFromStatusLine(null)).toBe("unknown");
    expect(protocolFromStatusLine(undefined)).toBe("unknown");
  });

  it("formats and truncates command lines", () => {
    expect(formatCmdline("node\u0000server.js\u0000")).toBe("node server.js");
    expect(formatCmdline("\u0000\u0000")).toBeUndefined();
    const long = formatCmdline(`node\u0000${"x".repeat(500)}`);
    expect(long).toHaveLength(200);
    expect(long?.endsWith("…")).toBe(true);
  });

  it("recognises the preview server", () => {
    expect(isLarpablePreviewServer({ command: "node /workspace/.larpable/preview-server.mjs 8123" })).toBe(
      true,
    );
    expect(isLarpablePreviewServer({ command: "node server.js" })).toBe(false);
    expect(isLarpablePreviewServer({})).toBe(false);
  });
});
