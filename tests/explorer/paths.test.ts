import { describe, expect, it } from "vitest";

import {
  ancestorsOf,
  extensionOf,
  formatBytes,
  isWithin,
  joinPath,
  nameOf,
  normalizeDirectoryInput,
  parentOf,
  remapPath,
  topLevelPaths,
  validateName,
} from "@/ui/explorer/paths";

describe("explorer paths", () => {
  it("splits parents and names", () => {
    expect(parentOf("a/b/c.ts")).toBe("a/b");
    expect(parentOf("c.ts")).toBe("");
    expect(nameOf("a/b/c.ts")).toBe("c.ts");
    expect(nameOf("c.ts")).toBe("c.ts");
    expect(joinPath("", "x")).toBe("x");
    expect(joinPath("a", "x")).toBe("a/x");
  });

  it("knows containment without prefix confusion", () => {
    expect(isWithin("src/a.ts", "src")).toBe(true);
    expect(isWithin("src", "src")).toBe(true);
    expect(isWithin("srcx/a.ts", "src")).toBe(false);
    expect(isWithin("anything", "")).toBe(true);
  });

  it("remaps moved paths", () => {
    expect(remapPath("src", "src", "lib")).toBe("lib");
    expect(remapPath("src/a/b.ts", "src", "lib")).toBe("lib/a/b.ts");
    expect(remapPath("srcx/a.ts", "src", "lib")).toBeNull();
  });

  it("lists ancestors outermost first", () => {
    expect(ancestorsOf("a/b/c.ts")).toEqual(["a", "a/b"]);
    expect(ancestorsOf("c.ts")).toEqual([]);
  });

  it("reads extensions, ignoring dotfiles", () => {
    expect(extensionOf("src/App.TSX")).toBe("tsx");
    expect(extensionOf(".gitignore")).toBe("");
    expect(extensionOf("Makefile")).toBe("");
    expect(extensionOf("a/b.tar.gz")).toBe("gz");
  });

  it("validates names", () => {
    expect(validateName("  ")).toMatch(/Enter a name/);
    expect(validateName("..")).toMatch(/reserved/);
    expect(validateName(".")).toMatch(/reserved/);
    expect(validateName("a/b")).toMatch(/slash/);
    expect(validateName("a\\b")).toMatch(/slash/);
    expect(validateName("a\0b")).toMatch(/NUL/);
    expect(validateName("x".repeat(256))).toMatch(/too long/);
    expect(validateName(" ok.ts ")).toBeNull();
  });

  it("normalizes typed directories and refuses escapes", () => {
    expect(normalizeDirectoryInput("./src//lib/")).toEqual({ path: "src/lib" });
    expect(normalizeDirectoryInput("")).toEqual({ path: "" });
    expect(normalizeDirectoryInput("src\\lib")).toEqual({ path: "src/lib" });
    expect(normalizeDirectoryInput("/etc")).toHaveProperty("error");
    expect(normalizeDirectoryInput("src/../..")).toHaveProperty("error");
    expect(normalizeDirectoryInput("a\0")).toHaveProperty("error");
  });

  it("keeps only top-level paths", () => {
    expect(topLevelPaths(["src/a.ts", "src", "lib/b.ts", "src", "srcx"]).sort()).toEqual(["lib/b.ts", "src", "srcx"]);
  });

  it("formats sizes", () => {
    expect(formatBytes(12)).toBe("12 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MB");
    expect(formatBytes(-1)).toBe("unknown size");
    expect(formatBytes(Number.NaN)).toBe("unknown size");
  });
});
