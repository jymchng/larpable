import { describe, expect, it } from "vitest";

import {
  deleteDescription,
  errorCode,
  errorMessage,
  MAX_UPLOAD_FILE_BYTES,
  MAX_UPLOAD_FILES,
  menuItemsFor,
  resolveDestination,
  validateUpload,
  zipNameFor,
} from "@/ui/explorer/operations";
import type { WorkspaceErrorCode } from "@/workspace/types";

describe("operation helpers", () => {
  it("reads error codes defensively", () => {
    expect(errorCode({ code: "CONFLICT" })).toBe("CONFLICT");
    expect(errorCode({ code: 3 })).toBeNull();
    expect(errorCode(null)).toBeNull();
    expect(errorCode("boom")).toBeNull();
  });

  it("words every workspace error and falls back to the message", () => {
    const codes: WorkspaceErrorCode[] = [
      "UNAVAILABLE", "INVALID_PATH", "NOT_FOUND", "ALREADY_EXISTS", "NOT_A_DIRECTORY", "IS_A_DIRECTORY",
      "CONFLICT", "TOO_LARGE", "BINARY", "CANCELLED", "TIMEOUT", "IO_ERROR",
    ];
    const messages = codes.map((code) => errorMessage({ code }));
    expect(new Set(messages).size).toBe(codes.length);
    expect(errorMessage({ code: "ALREADY_EXISTS" })).toMatch(/already exists/);
    expect(errorMessage(new Error("disk on fire"))).toBe("disk on fire");
    expect(errorMessage(new Error(""))).toBe("Error");
    expect(errorMessage("plain")).toBe("plain");
  });

  it("validates uploads", () => {
    expect(validateUpload([])).toMatch(/No files/);
    expect(validateUpload(Array.from({ length: MAX_UPLOAD_FILES + 1 }, (_, i) => ({ path: `f${String(i)}`, size: 1 })))).toMatch(/at most/);
    expect(validateUpload([{ path: "a/../b", size: 1 }])).toMatch(/not a valid/);
    expect(validateUpload([{ path: "", size: 1 }])).toMatch(/not a valid/);
    expect(validateUpload([{ path: "dir/big.bin", size: MAX_UPLOAD_FILE_BYTES + 1 }])).toMatch(/"big.bin" is larger/);
    expect(validateUpload(Array.from({ length: 5 }, (_, i) => ({ path: `f${String(i)}`, size: MAX_UPLOAD_FILE_BYTES })))).toMatch(/add up/);
    expect(validateUpload([{ path: "folder\\a.txt", size: 10 }, { path: "b.txt", size: 0 }])).toBeNull();
  });

  it("names ZIP downloads", () => {
    expect(zipNameFor("")).toBe("workspace.zip");
    expect(zipNameFor("src/components")).toBe("components.zip");
  });

  it("says when folder contents will be deleted", () => {
    expect(deleteDescription([{ path: "a.ts", kind: "file" }])).toBe('"a.ts" will be deleted from the workspace. This cannot be undone.');
    expect(deleteDescription([{ path: "src", kind: "directory" }])).toMatch(/folder "src" and everything inside it/);
    expect(deleteDescription([{ path: "a", kind: "file" }, { path: "b", kind: "file" }])).toBe("2 items will be deleted from the workspace. This cannot be undone.");
    expect(deleteDescription([{ path: "a", kind: "directory" }, { path: "b", kind: "file" }])).toMatch(/1 of them is a folder, and everything inside it/);
    expect(deleteDescription([{ path: "a", kind: "directory" }, { path: "b", kind: "directory" }])).toMatch(/2 of them are folders, and everything inside them/);
  });

  it("resolves move/copy destinations", () => {
    expect(resolveDestination("a.ts", "lib", "a.ts", "file")).toEqual({ path: "lib/a.ts" });
    expect(resolveDestination("a.ts", "", " b.ts ", "file")).toEqual({ path: "b.ts" });
    expect(resolveDestination("a.ts", "/abs", "a.ts", "file")).toHaveProperty("error");
    expect(resolveDestination("a.ts", "", "x/y", "file")).toHaveProperty("error");
    expect(resolveDestination("a.ts", "", "a.ts", "file")).toEqual({ error: "Choose a different folder or name." });
    expect(resolveDestination("src", "src", "copy", "directory")).toEqual({ error: "A folder cannot be moved or copied into itself." });
    expect(resolveDestination("src", "src/deep", "copy", "directory")).toHaveProperty("error");
    expect(resolveDestination("src", "srcx", "src", "directory")).toEqual({ path: "srcx/src" });
  });

  it("builds context menus", () => {
    const file = menuItemsFor("file").map((item) => item.action);
    expect(file).toEqual(["open", "open-new-tab", "add-to-composer", "ask-ai", "copy-path", "insert-in-terminal", "rename", "duplicate", "move", "copy", "download", "delete"]);
    const dir = menuItemsFor("directory", { expanded: true });
    expect(dir[0]).toEqual({ action: "toggle", label: "Collapse" });
    expect(menuItemsFor("directory")[0]?.label).toBe("Expand");
    expect(dir.map((item) => item.action)).toContain("download-zip");
    expect(dir.at(-1)).toMatchObject({ action: "delete", destructive: true });
    expect(menuItemsFor("file", { composer: false }).map((i) => i.action)).not.toContain("add-to-composer");
    expect(menuItemsFor("directory", { composer: false }).map((i) => i.action)).not.toContain("ask-ai");
    expect(menuItemsFor("multiple").map((i) => i.action)).toEqual(["add-to-composer", "ask-ai", "copy-path", "insert-in-terminal", "delete"]);
    expect(menuItemsFor("multiple", { composer: false }).map((i) => i.action)).toEqual(["copy-path", "insert-in-terminal", "delete"]);
    // §8: every kind that can copy a path can also insert one, so the two actions never diverge.
    for (const kind of ["file", "directory", "multiple"] as const) {
      const actions = menuItemsFor(kind).map((item) => item.action);
      expect(actions).toContain("insert-in-terminal");
      expect(actions.indexOf("insert-in-terminal")).toBe(actions.indexOf("copy-path") + 1);
    }
    expect(menuItemsFor("file").find((item) => item.action === "insert-in-terminal")?.label).toBe("Insert path in terminal");
    expect(menuItemsFor("multiple").find((item) => item.action === "insert-in-terminal")?.label).toBe("Insert paths in terminal");
  });
});
