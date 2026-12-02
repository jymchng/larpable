/**
 * Reconciliation: changes nobody announced become `observed` events; changes the app made (UI
 * or agent) are not announced twice; concurrent calls coalesce; partial snapshots never
 * invent deletions.
 */

import { describe, expect, it } from "vitest";

import type { FakeEnvironment } from "@/env/fake-environment";
import { diffSnapshots, SelfChangeLedger, snapshotWithFind, toSnapshot, walkWorkspace } from "@/workspace/reconcile";
import { createWorkspaceService, type WorkspaceServiceOptions } from "@/workspace/service";
import type { WorkspaceEvent } from "@/workspace/types";

import { guestEmulator, readyEnvironment } from "./guest-emulator";

const TREE = { "package.json": "{}", "src/App.tsx": "app", "node_modules/x/index.js": "x" };

async function setup(options: { find?: boolean; mtimes?: Map<string, number>; service?: WorkspaceServiceOptions } = {}) {
  let environment: FakeEnvironment | null = null;
  const emulate = guestEmulator(() => environment as FakeEnvironment, { missing: options.find === true ? [] : ["find"], ...(options.mtimes ? { mtimes: options.mtimes } : {}) });
  environment = await readyEnvironment({ tree: TREE, fallback: emulate });
  const service = createWorkspaceService(environment, options.service);
  const events: WorkspaceEvent[] = [];
  service.subscribe((event) => events.push(event));
  const take = () => events.splice(0, events.length);
  return { environment, service, events, take };
}

describe("reconcile (listing walk)", () => {
  it("takes a baseline first, then reports external changes as observed", async () => {
    const { environment, service, take } = await setup();
    await service.reconcile();
    expect(take()).toEqual([{ type: "workspace.refreshed", origin: "observed" }]);

    const fs = environment.workspace();
    fs.writeFile("/src/New.tsx", "new");
    fs.writeFile("/src/App.tsx", "app, longer");
    fs.rm("/package.json");
    fs.mkdirp("/docs");
    fs.writeFile("/node_modules/y/index.js", "ignored");
    await service.reconcile();
    expect(take()).toEqual([
      { type: "file.deleted", path: "package.json", origin: "observed" },
      { type: "directory.created", path: "docs", origin: "observed" },
      { type: "file.updated", path: "src/App.tsx", origin: "observed" },
      { type: "file.created", path: "src/New.tsx", origin: "observed" },
      { type: "workspace.refreshed", origin: "observed" },
    ]);

    fs.rm("/src", { recursive: true });
    await service.reconcile();
    expect(take()).toEqual([
      { type: "file.deleted", path: "src/New.tsx", origin: "observed" },
      { type: "file.deleted", path: "src/App.tsx", origin: "observed" },
      { type: "directory.deleted", path: "src", origin: "observed" },
      { type: "workspace.refreshed", origin: "observed" },
    ]);
  });

  it("does not re-announce what the UI or the agent already announced", async () => {
    const { environment, service, take } = await setup();
    await service.reconcile();
    await service.write("src/App.tsx", "edited in the editor");
    await service.createDirectory("a/b");
    await service.move("package.json", "a/package.json");
    // The agent writes through its own tools, then the chat reports it.
    environment.workspace().writeFile("/agent.ts", "agent");
    service.noteAgentChange({ type: "file.created", path: "agent.ts" });
    take();
    await service.reconcile();
    expect(take()).toEqual([{ type: "workspace.refreshed", origin: "observed" }]);

    // Marks are settled: the next external change to the same file is observed again.
    environment.workspace().writeFile("/agent.ts", "agent, again");
    await service.reconcile();
    expect(take()).toContainEqual({ type: "file.updated", path: "agent.ts", origin: "observed" });
  });

  it("keeps suppressing a UI change made while a reconciliation was walking", async () => {
    const { environment, service, take } = await setup();
    await service.reconcile();
    take();
    const list = environment.listFiles.bind(environment);
    let injected = false;
    environment.listFiles = async (path) => {
      const entries = await list(path);
      if (!injected && path === "/workspace") {
        injected = true;
        await service.write("during.txt", "x");
      }
      return entries;
    };
    await service.reconcile();
    environment.listFiles = list;
    await service.reconcile();
    expect(take().filter((event) => event.origin === "observed" && event.type !== "workspace.refreshed")).toEqual([]);
  });

  it("coalesces concurrent calls into one pass", async () => {
    const { environment, service } = await setup();
    const before = environment.calls.filter((call) => call.method === "listFiles").length;
    const first = service.reconcile();
    const second = service.reconcile();
    expect(second).toBe(first);
    await Promise.all([first, second]);
    const passes = environment.calls.filter((call) => call.method === "listFiles" && call.path === "/workspace").length;
    expect(passes).toBe(1);
    expect(environment.calls.filter((call) => call.method === "listFiles").length).toBeGreaterThan(before);
    await service.reconcile();
    expect(environment.calls.filter((call) => call.method === "listFiles" && call.path === "/workspace").length).toBe(2);
  });

  it("never infers deletions from a capped snapshot", async () => {
    const { environment, service, take } = await setup({ service: { reconcile: { maxNodes: 2 } } });
    await service.reconcile();
    environment.workspace().writeFile("/aaa.txt", "first in order");
    await service.reconcile();
    const events = take();
    expect(events.some((event) => event.type === "file.deleted" || event.type === "directory.deleted")).toBe(false);
  });

  it("does not infer deletions when a folder could not be listed", async () => {
    const { environment, service, take } = await setup();
    await service.reconcile();
    take();
    const list = environment.listFiles.bind(environment);
    environment.listFiles = async (path) => {
      if (path === "/workspace/src") throw new Error("busy");
      return list(path);
    };
    await service.reconcile();
    expect(take()).toEqual([{ type: "workspace.refreshed", origin: "observed" }]);
    environment.listFiles = list;
    await service.reconcile();
    expect(take()).toEqual([{ type: "workspace.refreshed", origin: "observed" }]);
  });

  it("fails typed when the root cannot be listed, and cancels", async () => {
    const { environment, service } = await setup();
    environment.listFiles = async () => {
      throw new Error("guest stopped");
    };
    await expect(service.reconcile()).rejects.toMatchObject({ code: "IO_ERROR", message: "guest stopped" });
    const controller = new AbortController();
    controller.abort();
    await expect(service.reconcile({ signal: controller.signal })).rejects.toMatchObject({ code: "CANCELLED" });
  });
});

describe("reconcile (find + stat)", () => {
  it("uses one guest command and sees same-size edits through mtimes", async () => {
    const mtimes = new Map<string, number>();
    const { environment, service, take } = await setup({ find: true, mtimes });
    await service.reconcile();
    take();
    const finds = environment.calls.filter((call) => call.method === "execute" && call.command.startsWith("find "));
    expect(finds).toHaveLength(1);
    expect((finds[0] as { command: string }).command).toContain("( -name node_modules -o -name dist");
    expect(environment.calls.filter((call) => call.method === "listFiles")).toEqual([]);

    environment.workspace().writeFile("/src/App.tsx", "APP");
    mtimes.set("/src/App.tsx", 2000);
    await service.reconcile();
    expect(take()).toEqual([
      { type: "file.updated", path: "src/App.tsx", origin: "observed" },
      { type: "workspace.refreshed", origin: "observed" },
    ]);
  });

  it("falls back to the listing for good when find is missing, and for one round when it times out", async () => {
    const { environment, service } = await setup({ find: false });
    await service.reconcile();
    await service.reconcile();
    expect(environment.calls.filter((call) => call.method === "execute" && call.command.startsWith("find "))).toHaveLength(1);

    const slow = await readyEnvironment({
      tree: TREE,
      fallback: async () => {
        const { ExecutionTimeoutError } = await import("@/env/environment-errors");
        throw new ExecutionTimeoutError(1, { command: "find", argv: [], stdout: "", stderr: "", exitCode: null, signal: 9, durationMs: 1, truncated: false });
      },
    });
    const service2 = createWorkspaceService(slow);
    await service2.reconcile();
    await service2.reconcile();
    expect(slow.calls.filter((call) => call.method === "execute")).toHaveLength(2);
  });

  it("can be configured off", async () => {
    const { environment, service } = await setup({ find: true, service: { reconcile: { useFind: false } } });
    await service.reconcile();
    expect(environment.calls.some((call) => call.method === "execute")).toBe(false);
  });
});

describe("snapshotWithFind parsing", () => {
  const options = { ignore: [], maxNodes: 10, timeoutMs: 1_000, maxBufferBytes: 1_000 };

  it("parses kinds, skips odd lines and paths outside the root, and caps", async () => {
    const environment = await readyEnvironment({
      fallback: {
        stdout: [
          "10 4096 directory /workspace/src",
          "11 3 regular file /workspace/src/a b.ts",
          "12 0 regular empty file /workspace/empty",
          "13 7 symbolic link /workspace/link",
          "14 0 fifo /workspace/pipe",
          "15 3 regular file /elsewhere",
          "garbage",
          "16 1 regular file /workspace/cut",
        ].join("\n"),
        exitCode: 0,
      },
    });
    const result = await snapshotWithFind(environment, options);
    expect(result?.entries).toEqual([
      { path: "src", kind: "directory", size: 0, modifiedAt: 10_000 },
      { path: "src/a b.ts", kind: "file", size: 3, modifiedAt: 11_000 },
      { path: "empty", kind: "file", size: 0, modifiedAt: 12_000 },
      { path: "link", kind: "symlink", size: 7, modifiedAt: 13_000 },
    ]);
    const capped = await snapshotWithFind(environment, { ...options, maxNodes: 2 });
    expect(capped?.truncated).toBe(true);
  });

  it("reports partial output as errors and gives up without output", async () => {
    const partial = await readyEnvironment({ fallback: { stdout: "1 1 regular file /workspace/a\n", exitCode: 1, stderr: "find: denied" } });
    expect(await snapshotWithFind(partial, options)).toMatchObject({ errors: ["find: denied"] });
    const broken = await readyEnvironment({ fallback: { stdout: "", exitCode: 1 } });
    expect(await snapshotWithFind(broken, options)).toBeNull();
  });
});

describe("pure parts", () => {
  it("diffs kind changes as delete + create", () => {
    const before = toSnapshot({ entries: [{ path: "a", kind: "file", size: 1 }], errors: [], truncated: false });
    const after = toSnapshot({ entries: [{ path: "a", kind: "directory", size: 0 }], errors: [], truncated: false });
    expect(diffSnapshots(before, after)).toEqual([
      { type: "file.deleted", path: "a", origin: "observed" },
      { type: "directory.created", path: "a", origin: "observed" },
    ]);
    expect(diffSnapshots(after, before)).toEqual([
      { type: "directory.deleted", path: "a", origin: "observed" },
      { type: "file.created", path: "a", origin: "observed" },
    ]);
  });

  it("ledger marks subtrees and settles by generation", () => {
    const ledger = new SelfChangeLedger();
    ledger.mark("dir", true);
    ledger.mark("file");
    expect(ledger.suppresses("dir/x/y")).toBe(true);
    expect(ledger.suppresses("file")).toBe(true);
    expect(ledger.suppresses("file/x")).toBe(false);
    const generation = ledger.begin();
    ledger.mark("late");
    ledger.settle(generation);
    expect(ledger.size).toBe(1);
    expect(ledger.suppresses("late")).toBe(true);
  });

  it("walks from a start directory with glob ignores and drops foreign paths", async () => {
    const environment = await readyEnvironment({ tree: { "src/a.ts": "a", "src/a.log": "log", "src/sub/b.ts": "b" } });
    const result = await walkWorkspace(environment, { start: "src", ignore: ["*.log"] });
    expect(result.entries.map((entry) => entry.path)).toEqual(["src/a.ts", "src/sub", "src/sub/b.ts"]);

    const list = environment.listFiles.bind(environment);
    environment.listFiles = async (path) => [...(await list(path)), { name: "x", path: "/etc/x", kind: "file", size: 1 }];
    expect((await walkWorkspace(environment)).entries.some((entry) => entry.path.includes("etc"))).toBe(false);
  });
});
