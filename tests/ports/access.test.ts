import { describe, expect, it, vi } from "vitest";

import { createPortAccess, unableToConnectMessage } from "../../src/ports/access";
import type { WorkspacePort } from "../../src/ports/registry";

function port(number: number, status: WorkspacePort["status"] = "ready"): WorkspacePort {
  return { id: `w:${String(number)}`, workspaceId: "w", port: number, protocol: "http", status, detectedAt: 0 };
}

function source(initial: WorkspacePort[], afterRefresh?: WorkspacePort[]) {
  let current = initial;
  const refreshNow = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (afterRefresh !== undefined) current = afterRefresh;
  });
  return { ports: () => current, refreshNow };
}

describe("createPortAccess", () => {
  it("admits a listed port without polling", async () => {
    const discovery = source([port(3000)]);
    const access = createPortAccess(discovery);
    expect(access.isOpen(3000)).toBe(true);
    expect(await access.isPortAllowed(3000)).toBe(true);
    expect(discovery.refreshNow).not.toHaveBeenCalled();
  });

  it("re-polls once on a miss, so a just-started server is admitted", async () => {
    const discovery = source([], [port(3000, "starting")]);
    const access = createPortAccess(discovery);
    const resolution = await access.resolve(3000);
    expect(resolution.kind).toBe("open");
    expect(discovery.refreshNow).toHaveBeenCalledTimes(1);
  });

  it("shares one poll between concurrent misses", async () => {
    const discovery = source([]);
    const access = createPortAccess(discovery);
    const answers = await Promise.all([access.isPortAllowed(1), access.isPortAllowed(2), access.isPortAllowed(3)]);
    expect(answers).toEqual([false, false, false]);
    expect(discovery.refreshNow).toHaveBeenCalledTimes(1);
  });

  it("refuses an unavailable port and reports the record", async () => {
    const discovery = source([port(3000, "unavailable")]);
    const access = createPortAccess(discovery);
    const resolution = await access.resolve(3000);
    expect(resolution).toMatchObject({ kind: "closed", port: 3000, listed: { status: "unavailable" } });
  });

  it("never throws when the poll fails", async () => {
    const access = createPortAccess({ ports: () => [], refreshNow: () => Promise.reject(new Error("guest gone")) });
    expect(await access.isPortAllowed(3000)).toBe(false);
  });

  it("words the PRD's error", () => {
    expect(unableToConnectMessage(3000)).toEqual({
      title: "Unable to connect to localhost:3000",
      detail: "No service is currently listening on port 3000 in this workspace.",
    });
  });
});
