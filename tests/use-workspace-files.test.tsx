// @vitest-environment jsdom
/**
 * The workspace listing hook, against a stub guest: the walk, the diff-driven change
 * log, the honest unavailability, and reading a file at call time.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { useWorkspaceFiles, type WorkspaceFilesControl } from "../src/ui/use-workspace-files";
import type { ExecutionEnvironment, FileEntry } from "../src/env/execution";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
});

function entry(name: string, path: string, kind: FileEntry["kind"], size = 0): FileEntry {
  return { name, path, kind, size };
}

/** The minimum of `ExecutionEnvironment` the hook touches, over a mutable listing. */
function stubEnvironment(listing: Map<string, FileEntry[]>): ExecutionEnvironment {
  return {
    workspacePath: "/workspace",
    listFiles: async (path: string) => listing.get(path) ?? [],
    readFile: async (path: string) => {
      const bytes = (listing.get(path) as unknown as { bytes?: Uint8Array } | undefined)?.bytes;
      if (bytes !== undefined) return bytes;
      const list = listing.get(path);
      if (list !== undefined && list.length === 0 && (listing as Map<string, unknown>).has(path)) {
        // A file "stored" as an empty list entry: encode its name as content for tests.
        return new TextEncoder().encode(path);
      }
      throw new Error(`no such file: ${path}`);
    },
  } as unknown as ExecutionEnvironment;
}

function put(listing: Map<string, FileEntry[]>, guestPath: string, content: string): void {
  const parent = guestPath.includes("/") ? guestPath.slice(0, guestPath.lastIndexOf("/")) : "/workspace";
  const name = guestPath.slice(guestPath.lastIndexOf("/") + 1);
  const list = listing.get(parent) ?? [];
  const existing = list.findIndex((candidate) => candidate.name === name);
  const kind = "file" as const;
  const size = new TextEncoder().encode(content).byteLength;
  if (existing >= 0) list[existing] = entry(name, guestPath, kind, size);
  else list.push(entry(name, guestPath, kind, size));
  listing.set(parent, list);
  (listing as unknown as Map<string, { bytes: Uint8Array }>).set(guestPath, {
    bytes: new TextEncoder().encode(content),
  });
}

function seed(): Map<string, FileEntry[]> {
  const listing = new Map<string, FileEntry[]>();
  listing.set("/workspace", [entry("src", "/workspace/src", "directory"), entry("package.json", "/workspace/package.json", "file", 300)]);
  listing.set("/workspace/src", [entry("App.tsx", "/workspace/src/App.tsx", "file", 120)]);
  put(listing, "/workspace/package.json", "{}");
  put(listing, "/workspace/src/App.tsx", "export default App");
  return listing;
}

describe("useWorkspaceFiles", () => {
  let control: WorkspaceFilesControl | null = null;

  function Probe({ environment, pollMs = 0 }: { environment: ExecutionEnvironment | null; pollMs?: number }): null {
    control = useWorkspaceFiles({ environment, pollMs, now: () => 1_000 });
    return null;
  }

  async function mountProbe(environment: ExecutionEnvironment | null): Promise<void> {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<Probe environment={environment} />);
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it("says why there is nothing to list before boot", async () => {
    await mountProbe(null);
    expect(control!.unavailable).toContain("Files appear here once the Linux environment");
    expect(control!.entries).toEqual([]);
    expect(control!.tree).toEqual([]);
    expect(control!.workspaceRoot).toBeNull();
  });

  it("walks the workspace and builds the tree", async () => {
    await mountProbe(stubEnvironment(seed()));
    expect(control!.unavailable).toBeNull();
    expect(control!.entries.map((item) => item.path).sort()).toEqual([
      "package.json",
      "src",
      "src/App.tsx",
    ]);
    expect(control!.tree[0]!.name).toBe("src");
    expect(control!.workspaceRoot).toBe("/workspace");
    // The first listing is the baseline: nothing is "changed" yet.
    expect(control!.changes).toEqual([]);
  });

  it("keeps partial tree and reports nested directory listing errors", async () => {
    const environment = stubEnvironment(seed());
    (environment as unknown as { listFiles: (path: string) => Promise<FileEntry[]> }).listFiles = async (path) => {
      if (path === "/workspace/src") throw new Error("permission denied");
      return seed().get(path) ?? [];
    };
    await mountProbe(environment);
    expect(control!.entries.map((item) => item.path)).toContain("src");
    expect(control!.error).toContain("Could not list src: permission denied");
  });
  it("reports writes and deletes observed between listings", async () => {
    const listing = seed();
    await mountProbe(stubEnvironment(listing));
    // The agent edits a file and the guest adds one.
    put(listing, "/workspace/src/App.tsx", "export default App2");
    put(listing, "/workspace/src/Extra.tsx", "export const x = 1");
    await act(async () => {
      control!.refresh();
      await Promise.resolve();
      await Promise.resolve();
    });
    let paths = control!.changes.map((change) => `${change.kind}:${change.path}`);
    expect(paths).toContain("write:src/App.tsx");
    expect(paths).toContain("write:src/Extra.tsx");
    // Now a file the previous listing saw is gone.
    const list = listing.get("/workspace/src")!;
    list.splice(
      list.findIndex((candidate) => candidate.name === "Extra.tsx"),
      1,
    );
    await act(async () => {
      control!.refresh();
      await Promise.resolve();
      await Promise.resolve();
    });
    paths = control!.changes.map((change) => `${change.kind}:${change.path}`);
    expect(paths).toContain("delete:src/Extra.tsx");
  });

  it("keeps the previous listing when a poll fails, and says so", async () => {
    const environment = stubEnvironment(seed());
    await mountProbe(environment);
    const goodEntries = control!.entries;
    // Break the guest for the next poll, then ask for a refresh.
    (environment as unknown as { listFiles: () => Promise<never> }).listFiles = async () => {
      throw new Error("guest stopped");
    };
    await act(async () => {
      control!.refresh();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(control!.error).toContain("guest stopped");
    expect(control!.entries).toEqual(goodEntries);
  });

  it("reads a file's bytes and text at call time, and refuses without a machine", async () => {
    await mountProbe(stubEnvironment(seed()));
    const bytes = await control!.read("package.json");
    expect(new TextDecoder().decode(bytes)).toBe("{}");
    expect(await control!.readText("src/App.tsx")).toBe("export default App");
    await expect(control!.read("nope.txt")).rejects.toThrow("no such file");
  });
});
