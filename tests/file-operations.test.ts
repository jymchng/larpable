import { describe, expect, it } from "vitest";
import { copyWorkspacePath, createWorkspaceDirectory, createWorkspaceFile, deleteWorkspacePath, duplicateWorkspacePath, moveWorkspacePath, normalizeWorkspacePath, readWorkspaceDirectory, renameWorkspacePath, uploadWorkspaceFiles, saveWorkspaceText } from "@/ui/file-operations";

class MemoryFs {
  files = new Map<string, Uint8Array>();
  dirs = new Set<string>();
  async listFiles(path: string) {
    const prefix = path ? `${path}/` : "";
    const names = new Set<string>();
    const result: { path: string; kind: "file" | "directory" }[] = [];
    for (const candidate of [...this.dirs, ...this.files.keys()]) {
      if (!candidate.startsWith(prefix) || candidate === path) continue;
      const remainder = candidate.slice(prefix.length);
      const immediate = remainder.split("/")[0]!;
      names.add(prefix + immediate);
    }
    for (const candidate of names) result.push({ path: candidate, kind: this.dirs.has(candidate) || [...this.dirs].some((dir) => dir.startsWith(`${candidate}/`)) ? "directory" : "file" });
    return result;
  }
  async readFile(path: string) { const data = this.files.get(path); if (!data) throw new Error("missing"); return data; }
  async writeFile(path: string, data: Uint8Array) { const parts = path.split("/"); parts.pop(); for (let i = 1; i <= parts.length; i++) this.dirs.add(parts.slice(0, i).join("/")); this.files.set(path, data); }
  async createDirectory(path: string) { this.dirs.add(path); }
  async removeFile(path: string) { this.files.delete(path); this.dirs.delete(path); }
}

describe("workspace file operations", () => {
  it("rejects workspace escapes and invalid names", () => {
    expect(normalizeWorkspacePath("././src\\file.txt")).toBe("src/file.txt");
    expect(() => normalizeWorkspacePath("../secret")).toThrow();
    expect(() => normalizeWorkspacePath("/absolute")).toThrow();
  });
  it("creates, copies, duplicates, renames, moves and deletes files", async () => {
    const fs = new MemoryFs();
    await createWorkspaceFile(fs, "src/a.txt", "hello");
    await copyWorkspacePath(fs, "src/a.txt", "src/b.txt");
    expect(new TextDecoder().decode(await fs.readFile("src/b.txt"))).toBe("hello");
    expect(await duplicateWorkspacePath(fs, "src/a.txt")).toBe("src/a copy.txt");
    expect(await renameWorkspacePath(fs, "src/b.txt", "c.txt")).toBe("src/c.txt");
    await moveWorkspacePath(fs, "src/c.txt", "moved.txt");
    expect(await fs.readFile("moved.txt")).toBeDefined();
    await deleteWorkspacePath(fs, "moved.txt");
    expect(fs.files.has("moved.txt")).toBe(false);
  });
  it("copies nested directories and reads directory files for ZIP export", async () => {
    const fs = new MemoryFs();
    await createWorkspaceDirectory(fs, "assets");
    await createWorkspaceFile(fs, "assets/nested/x.txt", "x");
    await copyWorkspacePath(fs, "assets", "assets-copy");
    expect((await readWorkspaceDirectory(fs, "assets-copy")).map((f) => f.path)).toEqual(["nested/x.txt"]);
  });
  it("uploads binary data with nested relative paths", async () => {
    const fs = new MemoryFs();
    await uploadWorkspaceFiles(fs, "uploads", [{ path: "nested/data.bin", bytes: new Uint8Array([0, 255]) }]);
    expect([...await fs.readFile("uploads/nested/data.bin")]).toEqual([0, 255]);
  });
  it("saves manual edits only when the loaded version is still current", async () => {
    const fs = new MemoryFs();
    await createWorkspaceFile(fs, "src/a.ts", "const a = 1;");
    await expect(saveWorkspaceText(fs, "src/a.ts", "const a = 1;", "const a = 2;")).resolves.toBeUndefined();
    expect(new TextDecoder().decode(await fs.readFile("src/a.ts"))).toBe("const a = 2;");
    await expect(saveWorkspaceText(fs, "src/a.ts", "const a = 1;", "const a = 3;")).rejects.toThrow("changed outside the editor");
    expect(new TextDecoder().decode(await fs.readFile("src/a.ts"))).toBe("const a = 2;");
  });
  it("refuses overwrite collisions", async () => {
    const fs = new MemoryFs();
    await createWorkspaceFile(fs, "a", "one");
    await expect(copyWorkspacePath(fs, "a", "a")).rejects.toThrow();
  });
});
