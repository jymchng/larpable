/** Paths, errors, fingerprints, the event hub and the guest-command wrapper. */

import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { EnvironmentError, ExecutionCancelledError, FileNotFoundError, NotReadyError, OutsideWorkspaceError } from "@/env/environment-errors";
import { defaultMessage, isWorkspaceError, throwIfAborted, toWorkspaceError, WorkspaceError } from "@/workspace/errors";
import { createEventHub } from "@/workspace/events";
import { runGuestCommand } from "@/workspace/guest";
import * as barrel from "@/workspace/index";
import {
  ancestorsOf,
  baseName,
  createIgnoreMatcher,
  fromGuestPath,
  isSameOrDescendant,
  joinPath,
  normalizePath,
  parentPath,
  remapPath,
  toGuestPath,
  validateName,
} from "@/workspace/paths";
import type { WorkspaceErrorCode } from "@/workspace/types";
import { fingerprint, sameVersion, sha256Hex, versionOf } from "@/workspace/version";

import { readyEnvironment } from "./guest-emulator";

describe("paths", () => {
  it("normalises the forms people type and rejects everything else", () => {
    expect(normalizePath("././src\\a.ts/")).toBe("src/a.ts");
    expect(normalizePath("")).toBe("");
    expect(normalizePath(".")).toBe("");
    expect(() => normalizePath("", { allowRoot: false })).toThrow(WorkspaceError);
    for (const bad of ["/abs", "../x", "a/../b", "a//b", "a/./b", "a\0b", "a\tb", "a".repeat(256), `${"a/".repeat(2_100)}a`]) {
      expect(() => normalizePath(bad), bad).toThrow(expect.objectContaining({ code: "INVALID_PATH" }));
    }
    expect(() => normalizePath(42 as unknown as string)).toThrow(expect.objectContaining({ code: "INVALID_PATH" }));
  });

  it("validates single names", () => {
    expect(validateName("ok.ts")).toBe("ok.ts");
    for (const bad of ["", " ", "a/b", "a\\b", ".", "..", "a\nb", "é".repeat(200)]) expect(() => validateName(bad), bad).toThrow(WorkspaceError);
  });

  it("splits, joins and relates paths", () => {
    expect(parentPath("a/b/c")).toBe("a/b");
    expect(parentPath("a")).toBe("");
    expect(baseName("a/b/c.ts")).toBe("c.ts");
    expect(joinPath("", "a")).toBe("a");
    expect(joinPath("a", "")).toBe("a");
    expect(joinPath("a", "b")).toBe("a/b");
    expect(isSameOrDescendant("a/b", "a")).toBe(true);
    expect(isSameOrDescendant("ab", "a")).toBe(false);
    expect(isSameOrDescendant("x", "")).toBe(true);
    expect(ancestorsOf("a/b/c")).toEqual(["a", "a/b"]);
    expect(remapPath("a/b/c", "a/b", "z")).toBe("z/c");
    expect(remapPath("a/bc", "a/b", "z")).toBe("a/bc");
  });

  it("converts to and from guest paths without leaving the root", () => {
    expect(toGuestPath("/workspace", "")).toBe("/workspace");
    expect(toGuestPath("/workspace/", "src/a.ts")).toBe("/workspace/src/a.ts");
    expect(() => toGuestPath("/workspace", "../etc")).toThrow(expect.objectContaining({ code: "INVALID_PATH" }));
    expect(fromGuestPath("/workspace", "/workspace")).toBe("");
    expect(fromGuestPath("/workspace/", "/workspace/a/b")).toBe("a/b");
    expect(fromGuestPath("/workspace", "/workspace-other/a")).toBeNull();
    expect(fromGuestPath("/workspace", "/etc/passwd")).toBeNull();
  });

  it("matches ignore names and simple globs", () => {
    const ignored = createIgnoreMatcher(["node_modules", "*.log", "tmp?", ""]);
    expect(ignored("node_modules")).toBe(true);
    expect(ignored("build.log")).toBe(true);
    expect(ignored("tmp1")).toBe(true);
    expect(ignored("tmp12")).toBe(false);
    expect(ignored("a.logx")).toBe(false);
  });
});

describe("errors", () => {
  const cases: [unknown, WorkspaceErrorCode][] = [
    [new NotReadyError("booting", "read"), "UNAVAILABLE"],
    [new OutsideWorkspaceError("/etc", "/workspace"), "INVALID_PATH"],
    [new FileNotFoundError("/workspace/a"), "NOT_FOUND"],
    [new FileNotFoundError("/a is a directory"), "IS_A_DIRECTORY"],
    [new FileNotFoundError("/a is not a directory"), "NOT_A_DIRECTORY"],
    [new FileNotFoundError("/a is not empty"), "IO_ERROR"],
    [new ExecutionCancelledError({ command: "x", argv: [], stdout: "", stderr: "", exitCode: null, signal: null, durationMs: 0, truncated: false }), "CANCELLED"],
    [new EnvironmentError("spawn", "nope"), "IO_ERROR"],
    [Object.assign(new Error("exists"), { code: "EEXIST" }), "ALREADY_EXISTS"],
    [Object.assign(new Error("dir"), { code: "EISDIR" }), "IS_A_DIRECTORY"],
    [Object.assign(new Error("x"), { name: "AbortError" }), "CANCELLED"],
    [Object.assign(new Error("x"), { code: "EWHATEVER" }), "IO_ERROR"],
    ["plain string", "IO_ERROR"],
    [{ weird: true }, "IO_ERROR"],
  ];

  it.each(cases)("maps %s", (input, code) => {
    const mapped = toWorkspaceError(input);
    expect(mapped).toBeInstanceOf(WorkspaceError);
    expect(mapped.code).toBe(code);
    expect(mapped.message.length).toBeGreaterThan(0);
  });

  it("keeps workspace errors and re-wraps look-alikes", () => {
    const original = new WorkspaceError("CONFLICT", "changed", { paths: ["a"] });
    expect(toWorkspaceError(original)).toBe(original);
    expect(original.paths).toEqual(["a"]);
    const lookAlike = Object.assign(new Error("x"), { code: "NOT_FOUND" });
    expect(isWorkspaceError(lookAlike)).toBe(true);
    expect(isWorkspaceError(lookAlike, "CONFLICT")).toBe(false);
    expect(isWorkspaceError({ code: "NOT_FOUND" })).toBe(false);
    expect(toWorkspaceError(lookAlike)).toMatchObject({ code: "NOT_FOUND", cause: lookAlike });
    expect(toWorkspaceError(new Error(""), "TIMEOUT").message).toBe(defaultMessage("TIMEOUT"));
  });

  it("has a default message for every code", () => {
    const codes: WorkspaceErrorCode[] = ["UNAVAILABLE", "INVALID_PATH", "NOT_FOUND", "ALREADY_EXISTS", "NOT_A_DIRECTORY", "IS_A_DIRECTORY", "CONFLICT", "TOO_LARGE", "BINARY", "CANCELLED", "TIMEOUT", "IO_ERROR"];
    for (const code of codes) expect(new WorkspaceError(code).message).toBe(defaultMessage(code));
  });

  it("throws CANCELLED for an aborted signal only", () => {
    expect(() => throwIfAborted(undefined)).not.toThrow();
    const controller = new AbortController();
    expect(() => throwIfAborted(controller.signal)).not.toThrow();
    controller.abort();
    expect(() => throwIfAborted(controller.signal)).toThrow(expect.objectContaining({ code: "CANCELLED" }));
  });
});

describe("versions", () => {
  const nodeSha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

  it("pure SHA-256 matches the reference for every padding boundary", () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
      const bytes = new Uint8Array(length).map((_, index) => (index * 31 + 7) & 0xff);
      expect(sha256Hex(bytes)).toBe(nodeSha(bytes));
    }
  });

  it("uses WebCrypto when present, the pure fallback otherwise or on failure", async () => {
    const bytes = new TextEncoder().encode("hello");
    expect(await fingerprint(bytes)).toBe(nodeSha(bytes));
    expect(await fingerprint(bytes, { subtle: null })).toBe(nodeSha(bytes));
    expect(await fingerprint(bytes, { subtle: { digest: () => Promise.reject(new Error("no")) } })).toBe(nodeSha(bytes));
  });

  it("builds and compares versions by content", async () => {
    const a = await versionOf("abc", 5);
    expect(a).toEqual({ fingerprint: nodeSha(new TextEncoder().encode("abc")), size: 3, modifiedAt: 5 });
    expect(sameVersion(a, await versionOf(new TextEncoder().encode("abc")))).toBe(true);
    expect(sameVersion(a, await versionOf("abd"))).toBe(false);
    expect(sameVersion(a, { ...a, size: 4 })).toBe(false);
  });
});

describe("event hub", () => {
  it("delivers in order, tolerates unsubscribing mid-dispatch and isolates failures", () => {
    const failures: unknown[] = [];
    const hub = createEventHub<number>((error) => failures.push(error));
    const seen: string[] = [];
    let unsubscribeB = () => {};
    hub.subscribe((value) => {
      seen.push(`a${String(value)}`);
      unsubscribeB();
    });
    unsubscribeB = hub.subscribe((value) => seen.push(`b${String(value)}`));
    hub.subscribe(() => {
      throw new Error("boom");
    });
    hub.subscribe((value) => seen.push(`d${String(value)}`));
    hub.emit(1);
    expect(seen).toEqual(["a1", "d1"]);
    expect(failures).toHaveLength(1);
    expect(hub.size()).toBe(3);
  });

  it("reports through console.error when reportError is missing", () => {
    const previous = (globalThis as { reportError?: unknown }).reportError;
    delete (globalThis as { reportError?: unknown }).reportError;
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const hub = createEventHub<number>();
      hub.subscribe(() => {
        throw new Error("boom");
      });
      hub.emit(1);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      (globalThis as { reportError?: unknown }).reportError = previous;
    }
  });
});

describe("runGuestCommand", () => {
  it("distinguishes ran, missing and timeout, and throws cancellation and unavailability", async () => {
    const environment = await readyEnvironment({ handlers: { "ok a": { stdout: "1" }, "gone": { exitCode: 127 } } });
    expect(await runGuestCommand(environment, "ok", ["a"], { timeoutMs: 10 })).toMatchObject({ kind: "ran", result: { stdout: "1" } });
    expect(await runGuestCommand(environment, "gone", [], { timeoutMs: 10 })).toMatchObject({ kind: "missing" });
    environment.executeArgv = async () => {
      const { ExecutionTimeoutError } = await import("@/env/environment-errors");
      throw new ExecutionTimeoutError(10, { command: "x", argv: [], stdout: "partial", stderr: "", exitCode: null, signal: 9, durationMs: 10, truncated: false });
    };
    expect(await runGuestCommand(environment, "x", [], { timeoutMs: 10 })).toMatchObject({ kind: "timeout", result: { stdout: "partial" } });
    environment.executeArgv = async () => {
      throw new EnvironmentError("timeout", "no result attached");
    };
    expect(await runGuestCommand(environment, "x", [], { timeoutMs: 10 })).toEqual({ kind: "timeout", result: null });
    environment.executeArgv = async () => {
      throw new NotReadyError("stopped", "run");
    };
    await expect(runGuestCommand(environment, "x", [], { timeoutMs: 10 })).rejects.toMatchObject({ code: "UNAVAILABLE" });
    const controller = new AbortController();
    environment.executeArgv = async () => {
      controller.abort();
      throw new Error("killed");
    };
    await expect(runGuestCommand(environment, "x", [], { timeoutMs: 10, signal: controller.signal, maxBufferBytes: 5 })).rejects.toMatchObject({ code: "CANCELLED" });
  });
});

describe("barrel", () => {
  it("exports the public API", () => {
    expect(typeof barrel.createWorkspaceService).toBe("function");
    expect(typeof barrel.useReconciliation).toBe("function");
    expect(barrel.DEFAULT_IGNORED).toContain("node_modules");
  });
});
