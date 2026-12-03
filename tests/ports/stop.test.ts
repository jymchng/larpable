import { describe, expect, it, vi } from "vitest";

import type { GuestCommandRunner } from "../../src/ports/discovery";
import type { WorkspacePort } from "../../src/ports/registry";
import { killArgv, MAX_GUEST_PID, parseStoppablePid, stopPortProcess } from "../../src/ports/stop";

function listed(port: number, processId?: string): WorkspacePort {
  return {
    id: `w:${String(port)}`,
    workspaceId: "w",
    port,
    protocol: "http",
    status: "ready",
    detectedAt: 1,
    ...(processId === undefined ? {} : { processId }),
  };
}

function discoveryOf(ports: WorkspacePort[]) {
  return { ports: () => ports, refreshNow: vi.fn(async () => undefined) };
}

describe("parseStoppablePid", () => {
  it("accepts only the digits of a positive pid above init", () => {
    expect(parseStoppablePid("1234")).toBe(1234);
    expect(parseStoppablePid(4321)).toBe(4321);
    expect(parseStoppablePid(String(MAX_GUEST_PID))).toBe(MAX_GUEST_PID);
    for (const bad of [
      undefined,
      null,
      "",
      "0",
      "1",
      1,
      "-1",
      "-9",
      "+12",
      "012",
      " 12",
      "12 ",
      "12;rm -rf /",
      "$(reboot)",
      "1e3",
      "12.5",
      12.5,
      -5,
      Number.NaN,
      String(MAX_GUEST_PID + 1),
      "99999999999",
      {},
    ]) {
      expect(parseStoppablePid(bad), String(bad)).toBeNull();
    }
  });

  it("builds a SIGTERM argv, never a shell string, and refuses an invalid pid", () => {
    expect(killArgv(42)).toEqual({ file: "kill", args: ["-TERM", "42"] });
    expect(() => killArgv(0)).toThrow(/Refusing/);
    expect(() => killArgv(-1)).toThrow(/Refusing/);
    expect(() => killArgv(1.5)).toThrow(/Refusing/);
  });
});

describe("stopPortProcess", () => {
  it("sends SIGTERM to the listed owner through the guest runner, then re-polls", async () => {
    const discovery = discoveryOf([listed(3000, "4242")]);
    const run = vi.fn<GuestCommandRunner>(async () => ({ stdout: "", stderr: "", exitCode: 0 }));
    const result = await stopPortProcess({ discovery, run, port: 3000, pid: "4242" });
    expect(result).toEqual({ ok: true, port: 3000, pid: 4242 });
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0]![0]).toBe("kill");
    expect(run.mock.calls[0]![1]).toEqual(["-TERM", "4242"]);
    expect(discovery.refreshNow).toHaveBeenCalledOnce();
  });

  it("never runs a command for an invalid pid", async () => {
    const discovery = discoveryOf([listed(3000, "4242; reboot")]);
    const run = vi.fn<GuestCommandRunner>();
    const result = await stopPortProcess({ discovery, run, port: 3000, pid: "4242; reboot" });
    expect(result.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(discovery.refreshNow).not.toHaveBeenCalled();
  });

  it("refuses a pid that no longer owns the port (reused or restarted)", async () => {
    const run = vi.fn<GuestCommandRunner>();
    const moved = await stopPortProcess({ discovery: discoveryOf([listed(3000, "5000")]), run, port: 3000, pid: "4242" });
    expect(moved).toMatchObject({ ok: false, message: expect.stringContaining("no longer owns port 3000") });
    const gone = await stopPortProcess({ discovery: discoveryOf([]), run, port: 3000, pid: "4242" });
    expect(gone.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("reports a failed kill with its stderr, and a runner that throws, and still re-polls", async () => {
    const discovery = discoveryOf([listed(5432, "77")]);
    const refused = await stopPortProcess({
      discovery,
      run: async () => ({ stdout: "", stderr: "kill: (77) - Operation not permitted\n", exitCode: 1 }),
      port: 5432,
      pid: "77",
    });
    expect(refused).toEqual({
      ok: false,
      port: 5432,
      message: "Could not stop process 77 on port 5432: kill: (77) - Operation not permitted",
    });
    const thrown = await stopPortProcess({
      discovery,
      run: async () => {
        throw new Error("machine is not ready");
      },
      port: 5432,
      pid: 77,
    });
    expect(thrown).toMatchObject({ ok: false, message: expect.stringContaining("machine is not ready") });
    expect(discovery.refreshNow).toHaveBeenCalledTimes(2);
  });
});
