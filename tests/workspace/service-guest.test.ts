/**
 * The workspace service's guest-command paths (`stat`, `mv`, `cp`, `rm`): used when present,
 * checked after they ran, and abandoned for the primitive fallback when they are missing or
 * changed nothing. Symlinked ancestors are refused before any guest program runs.
 */

import { describe, expect, it } from "vitest";

import { ExecutionTimeoutError } from "@/env/environment-errors";
import type { FakeCommandResult } from "@/env/fake-environment";
import { FakeEnvironment } from "@/env/fake-environment";
import type { FileEntry } from "@/env/execution";
import { createWorkspaceService } from "@/workspace/service";
import type { WorkspaceEvent } from "@/workspace/types";

import { guestEmulator, readyEnvironment } from "./guest-emulator";

async function setup(options: { missing?: string[]; override?: (command: string) => FakeCommandResult | null } = {}) {
  let environment: FakeEnvironment | null = null;
  const emulate = guestEmulator(() => environment as FakeEnvironment, { missing: options.missing ?? [] });
  environment = await readyEnvironment({
    tree: { "package.json": "{}", "src/App.tsx": "app", "src/lib/util.ts": "util" },
    fallback: (command) => options.override?.(command) ?? emulate(command),
  });
  const service = createWorkspaceService(environment);
  const events: WorkspaceEvent[] = [];
  service.subscribe((event) => events.push(event));
  const commands = () => environment!.calls.flatMap((call) => (call.method === "execute" ? [call.command] : []));
  return { environment, service, events, commands };
}

const has = (environment: FakeEnvironment, path: string) => environment.workspace().stat(`/${path}`) !== undefined;

describe("guest commands", () => {
  it("reads the modification time with stat, in milliseconds", async () => {
    const { service, commands } = await setup();
    const stat = await service.stat("src/App.tsx");
    expect(stat.modifiedAt).toBe(1_000_000);
    expect(stat.version?.modifiedAt).toBe(1_000_000);
    expect(commands()).toContain("stat -c %Y -- /workspace/src/App.tsx");
  });

  it("omits modifiedAt when stat fails or prints nonsense, and stops trying when it is missing", async () => {
    let answer: FakeCommandResult = { exitCode: 1 };
    const { service, commands } = await setup({ override: (command) => (command.startsWith("stat") ? answer : null) });
    expect((await service.stat("package.json")).modifiedAt).toBeUndefined();
    answer = { stdout: "yesterday\n" };
    expect((await service.stat("package.json")).modifiedAt).toBeUndefined();
    answer = { exitCode: 127 };
    expect((await service.stat("package.json")).modifiedAt).toBeUndefined();
    expect((await service.stat("package.json")).modifiedAt).toBeUndefined();
    expect(commands().filter((command) => command.startsWith("stat"))).toHaveLength(3);
  });

  it("moves with mv -n -T", async () => {
    const { service, environment, commands, events } = await setup();
    await service.move("src/lib", "lib");
    expect(commands()).toContain("mv -n -T -- /workspace/src/lib /workspace/lib");
    expect(has(environment, "lib/util.ts")).toBe(true);
    expect(has(environment, "src/lib")).toBe(false);
    expect(events).toEqual([{ type: "file.moved", from: "src/lib", to: "lib", origin: "ui" }]);
  });

  it("falls back to primitives when mv changed nothing", async () => {
    const { service, environment } = await setup({ override: (command) => (command.startsWith("mv") ? { exitCode: 1, stderr: "mv: invalid option -- 'T'" } : null) });
    await service.rename("src/App.tsx", "Main.tsx");
    expect(has(environment, "src/Main.tsx")).toBe(true);
    expect(has(environment, "src/App.tsx")).toBe(false);
  });

  it("reports a move that half-happened instead of retrying it", async () => {
    let environment: FakeEnvironment | null = null;
    const { service } = await (async () => {
      const result = await setup({
        override: (command) => {
          if (!command.startsWith("mv")) return null;
          // Copied but failed to remove the source.
          environment!.workspace().writeFile("/moved.json", "{}");
          return { exitCode: 1, stderr: "mv: cannot remove" };
        },
      });
      environment = result.environment;
      return result;
    })();
    await expect(service.move("package.json", "moved.json")).rejects.toMatchObject({ code: "IO_ERROR", message: expect.stringContaining("cannot remove") });
  });

  it("types a move that timed out", async () => {
    const { service } = await setup({
      override: (command) => {
        if (command.startsWith("mv")) throw new ExecutionTimeoutError(10, { command, argv: [], stdout: "", stderr: "", exitCode: null, signal: 9, durationMs: 10, truncated: false });
        return null;
      },
    });
    await expect(service.move("package.json", "x.json")).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("copies with cp -R -P, and falls back when cp is missing", async () => {
    const { service, environment, commands } = await setup();
    await service.copy("src", "copy");
    expect(commands()).toContain("cp -R -P -- /workspace/src /workspace/copy");
    expect(has(environment, "copy/lib/util.ts")).toBe(true);

    const missing = await setup({ missing: ["cp"] });
    await missing.service.copy("src", "copy");
    expect(has(missing.environment, "copy/lib/util.ts")).toBe(true);
  });

  it("removes a partial copy when cp fails", async () => {
    let environment: FakeEnvironment | null = null;
    const result = await setup({
      override: (command) => {
        if (!command.startsWith("cp")) return null;
        environment!.workspace().writeFile("/copy/App.tsx", "app");
        return { exitCode: 1, stderr: "cp: No space left on device" };
      },
    });
    environment = result.environment;
    await expect(result.service.copy("src", "copy")).rejects.toMatchObject({ code: "IO_ERROR", message: expect.stringContaining("No space left") });
    expect(has(environment, "copy")).toBe(false);
    expect(result.events).toEqual([]);
  });

  it("times out a copy", async () => {
    const { service } = await setup({
      override: (command) => {
        if (command.startsWith("cp")) throw new ExecutionTimeoutError(10, { command, argv: [], stdout: "", stderr: "", exitCode: null, signal: 9, durationMs: 10, truncated: false });
        return null;
      },
    });
    await expect(service.copy("src", "copy")).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("deletes folders with rm -rf, finishing with primitives if rm left something", async () => {
    const { service, environment, commands } = await setup();
    await service.delete("src");
    expect(commands()).toContain("rm -rf -- /workspace/src");
    expect(has(environment, "src")).toBe(false);

    const stubborn = await setup({ override: (command) => (command.startsWith("rm") ? { exitCode: 1 } : null) });
    await stubborn.service.delete("src");
    expect(has(stubborn.environment, "src")).toBe(false);

    const slow = await setup({
      override: (command) => {
        if (command.startsWith("rm")) throw new ExecutionTimeoutError(10, { command, argv: [], stdout: "", stderr: "", exitCode: null, signal: 9, durationMs: 10, truncated: false });
        return null;
      },
    });
    await expect(slow.service.delete("src")).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("maps cancellation of a running guest command", async () => {
    const controller = new AbortController();
    const { service } = await setup({
      override: (command) => {
        if (command.startsWith("mv")) controller.abort();
        return null;
      },
    });
    await expect(service.move("package.json", "x.json", { signal: controller.signal })).rejects.toMatchObject({ code: "CANCELLED" });
  });

  it("can be told not to use guest programs at all", async () => {
    const environment = await readyEnvironment({ tree: { "a/b.txt": "b" } });
    const service = createWorkspaceService(environment, { guestCommands: false });
    await service.move("a", "c");
    expect((await service.stat("c/b.txt")).modifiedAt).toBeUndefined();
    await service.delete("c");
    expect(environment.calls.some((call) => call.method === "execute")).toBe(false);
  });
});

describe("symlinks", () => {
  /** The fake has no symlinks; present `link` as one in listings. */
  async function withLink() {
    const result = await setup();
    const list = result.environment.listFiles.bind(result.environment);
    result.environment.listFiles = async (path: string): Promise<FileEntry[]> =>
      (await list(path)).map((entry) => (entry.name === "link" ? { ...entry, kind: "symlink", size: 0 } : entry));
    result.environment.workspace().writeFile("/link/inner.txt", "x");
    return result;
  }

  it("refuses to run guest programs through a symlinked ancestor", async () => {
    const { service, commands } = await withLink();
    await expect(service.move("package.json", "link/package.json")).rejects.toMatchObject({ code: "INVALID_PATH" });
    await expect(service.copy("link/inner.txt", "inner.txt")).rejects.toMatchObject({ code: "INVALID_PATH" });
    expect(commands().filter((command) => /^(mv|cp)/.test(command))).toEqual([]);
  });

  it("lists symlinks as such and deletes the link itself", async () => {
    const { service, environment } = await withLink();
    expect((await service.list()).find((entry) => entry.name === "link")).toMatchObject({ kind: "symlink" });
    const remove = environment.removeFile.bind(environment);
    const removed: string[] = [];
    environment.removeFile = async (path) => {
      removed.push(path);
      await remove(path).catch(() => undefined);
    };
    await service.delete("link");
    expect(removed).toEqual(["/workspace/link"]);
  });
});

describe("unready environment", () => {
  it("maps a machine that stopped mid-operation to UNAVAILABLE", async () => {
    const environment = new FakeEnvironment({ tree: { a: "1" } });
    await environment.initialize();
    const service = createWorkspaceService(environment);
    const list = environment.listFiles.bind(environment);
    environment.listFiles = async (path) => {
      await environment.shutdown();
      return list(path);
    };
    await expect(service.read("a")).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });
});
