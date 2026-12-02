/**
 * The workspace service against `FakeEnvironment`, with no guest programs scripted: every
 * `stat`/`mv`/`cp`/`rm` exits 127, so these tests cover the primitive paths and the contract
 * (confinement, typed errors, versions, events after success).
 */

import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { FakeEnvironment } from "@/env/fake-environment";
import type { MemoryWorkspace } from "@/env/workspace-fs";
import { createWorkspaceService } from "@/workspace/service";
import type { WorkspaceErrorCode, WorkspaceEvent, WorkspaceService } from "@/workspace/types";

import { readyEnvironment } from "./guest-emulator";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

async function expectCode(promise: Promise<unknown>, code: WorkspaceErrorCode): Promise<void> {
  await expect(promise).rejects.toMatchObject({ name: "WorkspaceError", code });
}

async function setup(tree: Record<string, string> = {}): Promise<{ environment: FakeEnvironment; service: WorkspaceService; events: WorkspaceEvent[] }> {
  const environment = await readyEnvironment({
    tree: { "package.json": "{}", "src/App.tsx": "export default App", "src/lib/util.ts": "export const x = 1;", ...tree },
  });
  const service = createWorkspaceService(environment);
  const events: WorkspaceEvent[] = [];
  service.subscribe((event) => events.push(event));
  return { environment, service, events };
}

const exists = (environment: FakeEnvironment, path: string) => environment.workspace().stat(`/${path}`) !== undefined;
const contents = (environment: FakeEnvironment, path: string) => text(environment.workspace().readFile(`/${path}`));

describe("availability", () => {
  it("is UNAVAILABLE without a machine", async () => {
    const service = createWorkspaceService(null);
    expect(service.available()).toBe(false);
    expect(service.root).toBe("/workspace");
    await expectCode(service.list(), "UNAVAILABLE");
    await expectCode(service.read("a"), "UNAVAILABLE");
    await expectCode(service.write("a", "x"), "UNAVAILABLE");
    await expectCode(service.search("x"), "UNAVAILABLE");
    await expectCode(service.reconcile(), "UNAVAILABLE");
  });

  it("is UNAVAILABLE until the machine is ready", async () => {
    const { FakeEnvironment } = await import("@/env/fake-environment");
    const environment = new FakeEnvironment({ tree: { a: "1" } });
    const service = createWorkspaceService(environment);
    expect(service.available()).toBe(false);
    await expectCode(service.stat("a"), "UNAVAILABLE");
    await environment.initialize();
    expect(service.available()).toBe(true);
    expect((await service.stat("a")).kind).toBe("file");
  });

  it("refuses an already-cancelled signal", async () => {
    const { service } = await setup();
    const controller = new AbortController();
    controller.abort();
    await expectCode(service.list("", { signal: controller.signal }), "CANCELLED");
    await expectCode(service.write("x.txt", "1", { signal: controller.signal }), "CANCELLED");
  });
});

describe("confinement", () => {
  it.each(["../secret", "/etc/passwd", "src//App.tsx", "src/./App.tsx", "src/../../etc", "a\0b", "a\nb"])("rejects %j", async (path) => {
    const { service, environment } = await setup();
    await expectCode(service.read(path), "INVALID_PATH");
    await expectCode(service.write(path, "x"), "INVALID_PATH");
    await expectCode(service.delete(path), "INVALID_PATH");
    await expectCode(service.move("package.json", path), "INVALID_PATH");
    expect(environment.calls.filter((call) => call.method === "writeFile")).toEqual([]);
  });

  it("accepts the forms people type", async () => {
    const { service } = await setup();
    expect((await service.readText("./src\\App.tsx")).text).toBe("export default App");
    expect((await service.list("src/")).map((entry) => entry.name)).toEqual(["lib", "App.tsx"]);
  });

  it("refuses to write, delete or create the root", async () => {
    const { service } = await setup();
    await expectCode(service.write("", "x"), "INVALID_PATH");
    await expectCode(service.delete(""), "INVALID_PATH");
    await expectCode(service.createDirectory(""), "INVALID_PATH");
    await expectCode(service.rename("", "x"), "INVALID_PATH");
  });
});

describe("listing and metadata", () => {
  it("lists a directory, folders first, workspace-relative", async () => {
    const { service } = await setup({ "b.txt": "b", "a/x": "x" });
    const root = await service.list();
    expect(root.map((entry) => `${entry.kind}:${entry.path}`)).toEqual(["directory:a", "directory:src", "file:b.txt", "file:package.json"]);
    expect(root.find((entry) => entry.path === "b.txt")).toEqual({ path: "b.txt", name: "b.txt", kind: "file", size: 1 });
    expect((await service.list("src/lib"))[0]).toMatchObject({ path: "src/lib/util.ts", name: "util.ts" });
  });

  it("types listing failures", async () => {
    const { service } = await setup();
    await expectCode(service.list("package.json"), "NOT_A_DIRECTORY");
    await expectCode(service.list("missing"), "NOT_FOUND");
  });

  it("stats files, folders and the root without inventing a modification time", async () => {
    const { service } = await setup();
    const file = await service.stat("src/App.tsx");
    expect(file).toMatchObject({ path: "src/App.tsx", name: "App.tsx", kind: "file", size: 18 });
    expect(file.modifiedAt).toBeUndefined();
    expect(file.version).toEqual({ fingerprint: sha("export default App"), size: 18 });
    expect(await service.stat("src")).toEqual({ path: "src", name: "src", kind: "directory", size: 0 });
    expect(await service.stat("")).toMatchObject({ path: "", kind: "directory" });
    await expectCode(service.stat("nope"), "NOT_FOUND");
  });

  it("omits the version of files above the stat limit", async () => {
    const environment = await readyEnvironment({ tree: { big: "0123456789" } });
    const service = createWorkspaceService(environment, { statVersionMaxBytes: 5 });
    expect((await service.stat("big")).version).toBeUndefined();
  });

  it("answers exists", async () => {
    const { service } = await setup();
    expect(await service.exists("")).toBe(true);
    expect(await service.exists("src/App.tsx")).toBe(true);
    expect(await service.exists("src/none.ts")).toBe(false);
    expect(await service.exists("package.json/child")).toBe(false);
    expect(await service.exists("missing/child")).toBe(false);
  });
});

describe("reading", () => {
  it("returns bytes and a SHA-256 version", async () => {
    const { service } = await setup();
    const read = await service.read("src/App.tsx");
    expect(text(read.bytes)).toBe("export default App");
    expect(read.version).toEqual({ fingerprint: sha("export default App"), size: 18 });
  });

  it("decodes strict UTF-8 and keeps a byte-order mark", async () => {
    const { service, environment } = await setup();
    environment.workspace().writeFile("/bom.txt", new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]));
    expect((await service.readText("bom.txt")).text).toBe("﻿hi");
    environment.workspace().writeFile("/image.png", new Uint8Array([0x89, 0x50, 0xff, 0xfe, 0x00]));
    await expectCode(service.readText("image.png"), "BINARY");
    expect((await service.read("image.png")).bytes.byteLength).toBe(5);
  });

  it("types directories, missing files and size limits", async () => {
    const { service } = await setup();
    await expectCode(service.read("src"), "IS_A_DIRECTORY");
    await expectCode(service.read(""), "IS_A_DIRECTORY");
    await expectCode(service.read("src/none.ts"), "NOT_FOUND");
    await expectCode(service.read("src/App.tsx", { maxBytes: 4 }), "TOO_LARGE");
  });

  it("enforces the service-wide read cap even when a caller asks for more", async () => {
    const environment = await readyEnvironment({ tree: { big: "0123456789" } });
    const service = createWorkspaceService(environment, { maxReadBytes: 4 });
    await expectCode(service.read("big", { maxBytes: 1_000 }), "TOO_LARGE");
  });

  it("re-checks the size of what was actually read", async () => {
    const { service, environment } = await setup();
    const original = environment.readFile.bind(environment);
    environment.readFile = async (path) => (path.endsWith("package.json") ? new Uint8Array(100) : original(path));
    await expectCode(service.read("package.json", { maxBytes: 10 }), "TOO_LARGE");
  });
});

describe("writing", () => {
  it("creates and updates files, emitting only after the write resolved", async () => {
    const { service, environment, events } = await setup();
    const seen: string[] = [];
    service.subscribe((event) => {
      if (event.type === "file.created" || event.type === "file.updated") seen.push(contents(environment, event.path));
    });
    const created = await service.write("notes/todo.md", "one");
    expect(created).toEqual({ fingerprint: sha("one"), size: 3 });
    const updated = await service.write("notes/todo.md", new TextEncoder().encode("two!"));
    expect(updated.size).toBe(4);
    expect(events).toEqual([
      { type: "file.created", path: "notes/todo.md", origin: "ui" },
      { type: "file.updated", path: "notes/todo.md", origin: "ui" },
    ]);
    expect(seen).toEqual(["one", "two!"]);
  });

  it("saves against the version the editor read, and refuses after an external change", async () => {
    const { service, environment, events } = await setup();
    const { version } = await service.readText("src/App.tsx");
    const saved = await service.write("src/App.tsx", "export default App2", { expectedVersion: version });
    // The agent rewrites the file behind the editor's back.
    environment.workspace().writeFile("/src/App.tsx", "agent version");
    await expect(service.write("src/App.tsx", "mine", { expectedVersion: saved })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("changed outside the editor") });
    expect(contents(environment, "src/App.tsx")).toBe("agent version");
    expect(events.filter((event) => event.type === "file.updated")).toHaveLength(1);
  });

  it("treats a deleted file as a conflict and null as create-only", async () => {
    const { service, environment } = await setup();
    const { version } = await service.read("package.json");
    environment.workspace().rm("/package.json");
    await expectCode(service.write("package.json", "{}", { expectedVersion: version }), "CONFLICT");
    await service.write("package.json", "{ }", { expectedVersion: null });
    await expectCode(service.write("package.json", "{}", { expectedVersion: null }), "ALREADY_EXISTS");
    await expectCode(service.createFile("package.json"), "ALREADY_EXISTS");
  });

  it("types folder targets, missing parents and files in the way", async () => {
    const { service } = await setup();
    await expectCode(service.write("src", "x"), "IS_A_DIRECTORY");
    await expectCode(service.write("new/dir/file.ts", "x", { createParents: false }), "NOT_FOUND");
    await expectCode(service.write("package.json/child.ts", "x"), "NOT_A_DIRECTORY");
  });

  it("creates empty files and directories", async () => {
    const { service, environment, events } = await setup();
    expect(await service.createFile("empty.txt")).toEqual({ fingerprint: sha(""), size: 0 });
    await service.createDirectory("a/b/c");
    expect(environment.workspace().stat("/a/b/c")?.type).toBe("dir");
    await expectCode(service.createDirectory("a/b"), "ALREADY_EXISTS");
    await expectCode(service.createDirectory("package.json/x"), "NOT_A_DIRECTORY");
    expect(events.map((event) => event.type)).toEqual(["file.created", "directory.created"]);
  });
});

describe("rename, move, copy, duplicate, delete (primitive fallbacks)", () => {
  it("renames within the folder", async () => {
    const { service, environment, events } = await setup();
    expect(await service.rename("src/App.tsx", "Main.tsx")).toBe("src/Main.tsx");
    expect(contents(environment, "src/Main.tsx")).toBe("export default App");
    expect(exists(environment, "src/App.tsx")).toBe(false);
    expect(events).toEqual([{ type: "file.renamed", from: "src/App.tsx", to: "src/Main.tsx", origin: "ui" }]);
    await expectCode(service.rename("src/Main.tsx", "lib"), "ALREADY_EXISTS");
    await expectCode(service.rename("src/Main.tsx", "a/b"), "INVALID_PATH");
    await expectCode(service.rename("src/Main.tsx", ".."), "INVALID_PATH");
    await expectCode(service.rename("src/Main.tsx", "  "), "INVALID_PATH");
  });

  it("moves files and folders, creating the destination's parent", async () => {
    const { service, environment, events } = await setup();
    await service.move("src/lib", "packages/core/lib");
    expect(contents(environment, "packages/core/lib/util.ts")).toBe("export const x = 1;");
    expect(exists(environment, "src/lib")).toBe(false);
    expect(events).toEqual([{ type: "file.moved", from: "src/lib", to: "packages/core/lib", origin: "ui" }]);
  });

  it("refuses collisions, missing sources and moving a folder into itself", async () => {
    const { service } = await setup();
    await expectCode(service.move("src/App.tsx", "package.json"), "ALREADY_EXISTS");
    await expectCode(service.move("src/none.ts", "x.ts"), "NOT_FOUND");
    await expectCode(service.move("src", "src/inner"), "INVALID_PATH");
    await expectCode(service.move("src", "src"), "INVALID_PATH");
    await expectCode(service.move("src/App.tsx", "package.json/App.tsx"), "NOT_A_DIRECTORY");
  });

  it("copies files and folders", async () => {
    const { service, environment, events } = await setup();
    await service.copy("src/App.tsx", "src/Copy.tsx");
    await service.copy("src", "backup/src");
    expect(contents(environment, "src/Copy.tsx")).toBe("export default App");
    expect(contents(environment, "backup/src/lib/util.ts")).toBe("export const x = 1;");
    expect(events).toEqual([
      { type: "file.created", path: "src/Copy.tsx", origin: "ui" },
      { type: "directory.created", path: "backup/src", origin: "ui" },
    ]);
  });

  it("refuses copy collisions unless overwriting, and copying into itself", async () => {
    const { service, environment, events } = await setup();
    await expectCode(service.copy("src/App.tsx", "package.json"), "ALREADY_EXISTS");
    await expectCode(service.copy("src", "src/again"), "INVALID_PATH");
    await expectCode(service.copy("missing", "x"), "NOT_FOUND");
    await service.copy("src/App.tsx", "package.json", { overwrite: true });
    expect(contents(environment, "package.json")).toBe("export default App");
    expect(events.at(-1)).toEqual({ type: "file.updated", path: "package.json", origin: "ui" });
  });

  it("duplicates with free sibling names", async () => {
    const { service, environment } = await setup({ ".env": "A=1" });
    expect(await service.duplicate("src/App.tsx")).toBe("src/App copy.tsx");
    expect(await service.duplicate("src/App.tsx")).toBe("src/App copy 2.tsx");
    expect(await service.duplicate("src/lib")).toBe("src/lib copy");
    expect(await service.duplicate(".env")).toBe(".env copy");
    expect(contents(environment, "src/lib copy/util.ts")).toBe("export const x = 1;");
    await expectCode(service.duplicate("nope"), "NOT_FOUND");
  });

  it("deletes files and folders recursively", async () => {
    const { service, environment, events } = await setup();
    await service.delete("package.json");
    await service.delete("src");
    expect((environment.workspace() as MemoryWorkspace).paths()).toEqual(["/"]);
    expect(events).toEqual([
      { type: "file.deleted", path: "package.json", origin: "ui" },
      { type: "directory.deleted", path: "src", origin: "ui" },
    ]);
    await expectCode(service.delete("src"), "NOT_FOUND");
  });

  it("maps a failing primitive to a typed error and emits nothing", async () => {
    const { service, environment, events } = await setup();
    environment.writeFile = async () => {
      throw Object.assign(new Error("EFBIG: file too large"), { code: "EFBIG" });
    };
    await expectCode(service.write("big.bin", "x"), "TOO_LARGE");
    expect(events).toEqual([]);
  });
});

describe("readTree (folder download)", () => {
  it("reads a folder's files relative to it, skipping ignored folders", async () => {
    const { service } = await setup({ "src/node_modules/dep/index.js": "x", "src/.git/HEAD": "ref" });
    const tree = await service.readTree("src");
    expect(tree.map((file) => file.path)).toEqual(["App.tsx", "lib/util.ts"]);
    expect(text(tree[0]!.bytes)).toBe("export default App");
    expect((await service.readTree("")).map((file) => file.path)).toEqual(["package.json", "src/App.tsx", "src/lib/util.ts"]);
  });

  it("is bounded by file count and bytes", async () => {
    const { service } = await setup();
    await expectCode(service.readTree("", { maxFiles: 2 }), "TOO_LARGE");
    await expectCode(service.readTree("", { maxBytes: 10 }), "TOO_LARGE");
    await expectCode(service.readTree("package.json"), "NOT_A_DIRECTORY");
    await expectCode(service.readTree("missing"), "NOT_FOUND");
  });

  it("cannot be widened past the service's own limits", async () => {
    const environment = await readyEnvironment({ tree: { a: "1", b: "2" } });
    const service = createWorkspaceService(environment, { readTree: { maxFiles: 1 } });
    await expectCode(service.readTree("", { maxFiles: 100 }), "TOO_LARGE");
  });

  it("checks bytes actually read, and fails on unreadable folders", async () => {
    const { service, environment } = await setup();
    const original = environment.readFile.bind(environment);
    environment.readFile = async (path) => (path.endsWith("util.ts") ? new Uint8Array(1_000) : original(path));
    await expectCode(service.readTree("src", { maxBytes: 100 }), "TOO_LARGE");
    environment.readFile = original;
    const list = environment.listFiles.bind(environment);
    environment.listFiles = async (path) => {
      if (path === "/workspace/src/lib") throw new Error("permission denied");
      return list(path);
    };
    await expect(service.readTree("src")).rejects.toMatchObject({ code: "IO_ERROR", message: expect.stringContaining("permission denied") });
  });
});

describe("upload", () => {
  it("writes nested files inside the directory and reports them", async () => {
    const { service, environment, events } = await setup();
    const written = await service.upload("assets", [
      { path: "logo.svg", bytes: new TextEncoder().encode("<svg/>") },
      { path: "fonts/a.woff", bytes: new Uint8Array([0, 1, 2]) },
    ]);
    expect(written).toEqual(["assets/logo.svg", "assets/fonts/a.woff"]);
    expect([...environment.workspace().readFile("/assets/fonts/a.woff")]).toEqual([0, 1, 2]);
    expect(events.map((event) => event.type)).toEqual(["file.created", "file.created"]);
    expect(await service.upload("", [{ path: "root.txt", bytes: new Uint8Array([1]) }])).toEqual(["root.txt"]);
  });

  it.each(["../escape.txt", "/etc/passwd", "a/../../b", "", "a//b", "x\0y"])("rejects the name %j before writing anything", async (name) => {
    const { service, environment } = await setup();
    await expectCode(service.upload("assets", [{ path: "ok.txt", bytes: new Uint8Array() }, { path: name, bytes: new Uint8Array([1]) }]), "INVALID_PATH");
    expect(environment.calls.filter((call) => call.method === "writeFile")).toEqual([]);
  });

  it("rejects duplicates, file/folder clashes and collisions before writing", async () => {
    const { service, environment } = await setup();
    const one = new Uint8Array([1]);
    await expectCode(service.upload("", [{ path: "a.txt", bytes: one }, { path: "./a.txt", bytes: one }]), "INVALID_PATH");
    await expectCode(service.upload("", [{ path: "a", bytes: one }, { path: "a/b", bytes: one }]), "INVALID_PATH");
    await expectCode(service.upload("", [{ path: "new.txt", bytes: one }, { path: "package.json", bytes: one }]), "ALREADY_EXISTS");
    await expectCode(service.upload("", [{ path: "src", bytes: one }]), "IS_A_DIRECTORY");
    await expectCode(service.upload("package.json", [{ path: "x", bytes: one }]), "NOT_A_DIRECTORY");
    expect(environment.calls.filter((call) => call.method === "writeFile")).toEqual([]);
  });

  it("overwrites when asked", async () => {
    const { service, environment, events } = await setup();
    await service.upload("", [{ path: "package.json", bytes: new TextEncoder().encode("{\"a\":1}") }], { overwrite: true });
    expect(contents(environment, "package.json")).toBe("{\"a\":1}");
    expect(events).toEqual([{ type: "file.updated", path: "package.json", origin: "ui" }]);
  });

  it("bounds file count and total bytes", async () => {
    const environment = await readyEnvironment();
    const service = createWorkspaceService(environment, { upload: { maxFiles: 2, maxTotalBytes: 4 } });
    const file = (path: string, size = 1) => ({ path, bytes: new Uint8Array(size) });
    await expectCode(service.upload("", [file("a"), file("b"), file("c")]), "TOO_LARGE");
    await expectCode(service.upload("", [file("a", 5)]), "TOO_LARGE");
  });

  it("reports what it wrote when a write fails midway", async () => {
    const { service, environment } = await setup();
    const original = environment.writeFile.bind(environment);
    environment.writeFile = async (path, content) => {
      if (path.endsWith("two.txt")) throw new Error("disk full");
      await original(path, content);
    };
    const failure = service.upload("up", [{ path: "one.txt", bytes: new Uint8Array([1]) }, { path: "two.txt", bytes: new Uint8Array([2]) }]);
    await expect(failure).rejects.toMatchObject({ code: "IO_ERROR", paths: ["up/one.txt"], message: expect.stringContaining("Uploaded 1 of 2") });
  });
});

describe("events and agent attribution", () => {
  it("isolates a throwing listener and supports unsubscribe", async () => {
    const reported: unknown[] = [];
    const previous = (globalThis as { reportError?: unknown }).reportError;
    (globalThis as { reportError?: unknown }).reportError = (error: unknown) => reported.push(error);
    try {
      const { service, events } = await setup();
      const unsubscribe = service.subscribe(() => {
        throw new Error("listener bug");
      });
      await service.createFile("a.txt");
      unsubscribe();
      await service.createFile("b.txt");
      expect(events).toHaveLength(2);
      expect(reported).toHaveLength(1);
    } finally {
      (globalThis as { reportError?: unknown }).reportError = previous;
    }
  });

  it("re-emits agent changes with origin agent, normalising guest paths", async () => {
    const { service, events } = await setup();
    service.noteAgentChange({ type: "file.updated", path: "/workspace/src/App.tsx" });
    service.noteAgentChange({ type: "directory.created", path: "src/new" });
    service.noteAgentChange({ type: "file.renamed", from: "/workspace/a.ts", to: "b.ts" });
    service.noteAgentChange({ type: "file.created", path: "/etc/passwd" });
    service.noteAgentChange({ type: "file.created", path: "../x" });
    service.noteAgentChange({ type: "file.moved", from: "/workspace", to: "x" });
    expect(events).toEqual([
      { type: "file.updated", path: "src/App.tsx", origin: "agent" },
      { type: "directory.created", path: "src/new", origin: "agent" },
      { type: "file.renamed", from: "a.ts", to: "b.ts", origin: "agent" },
    ]);
  });
});
