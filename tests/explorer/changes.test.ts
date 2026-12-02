import { describe, expect, it } from "vitest";

import type { WorkspaceEvent } from "@/workspace/types";
import {
  changedPaths,
  EMPTY_CHANGES,
  filterChanges,
  kindLabel,
  MAX_CHANGE_RECORDS,
  originLabel,
  recordEvent,
  SnapshotStore,
  type ChangeLog,
} from "@/ui/explorer/changes";

const fold = (...events: WorkspaceEvent[]): ChangeLog => events.reduce(recordEvent, EMPTY_CHANGES);
const records = (log: ChangeLog) => [...log.records.values()].map(({ path, kind, origin, from }) => ({ path, kind, origin, ...(from === undefined ? {} : { from }) }));

describe("change folding", () => {
  it("records creates, updates and directory creates", () => {
    const log = fold(
      { type: "file.created", path: "a.ts", origin: "agent" },
      { type: "file.updated", path: "b.ts", origin: "observed" },
      { type: "directory.created", path: "dir", origin: "ui" },
      { type: "workspace.refreshed", origin: "observed" },
    );
    expect(records(log)).toEqual([
      { path: "a.ts", kind: "created", origin: "agent" },
      { path: "b.ts", kind: "modified", origin: "observed" },
      { path: "dir", kind: "created", origin: "ui" },
    ]);
    expect(log.records.get("dir")?.isDirectory).toBe(true);
    expect(log.sequence).toBe(3);
  });

  it("created then modified stays created, with the latest origin", () => {
    const log = fold({ type: "file.created", path: "a", origin: "agent" }, { type: "file.updated", path: "a", origin: "observed" });
    expect(records(log)).toEqual([{ path: "a", kind: "created", origin: "observed" }]);
  });

  it("created then deleted disappears", () => {
    expect(fold({ type: "file.created", path: "a", origin: "agent" }, { type: "file.deleted", path: "a", origin: "agent" }).records.size).toBe(0);
  });

  it("modified then deleted is deleted; deleted then created is modified", () => {
    const deleted = fold({ type: "file.updated", path: "a", origin: "agent" }, { type: "file.deleted", path: "a", origin: "observed" });
    expect(records(deleted)).toEqual([{ path: "a", kind: "deleted", origin: "observed" }]);
    const recreated = recordEvent(deleted, { type: "file.created", path: "a", origin: "agent" });
    expect(records(recreated)).toEqual([{ path: "a", kind: "modified", origin: "agent" }]);
  });

  it("renames: a created file stays created at its new path", () => {
    const log = fold({ type: "file.created", path: "a", origin: "agent" }, { type: "file.renamed", from: "a", to: "b", origin: "ui" });
    expect(records(log)).toEqual([{ path: "b", kind: "created", origin: "ui" }]);
  });

  it("renames keep the original from through chains and updates", () => {
    let log = fold({ type: "file.renamed", from: "a", to: "b", origin: "ui" }, { type: "file.moved", from: "b", to: "dir/c", origin: "ui" });
    expect(records(log)).toEqual([{ path: "dir/c", kind: "renamed", from: "a", origin: "ui" }]);
    log = recordEvent(log, { type: "file.updated", path: "dir/c", origin: "agent" });
    expect(records(log)).toEqual([{ path: "dir/c", kind: "renamed", from: "a", origin: "agent" }]);
  });

  it("rename then delete reports the original path", () => {
    const log = fold({ type: "file.renamed", from: "a", to: "b", origin: "ui" }, { type: "file.deleted", path: "b", origin: "observed" });
    expect(records(log)).toEqual([{ path: "a", kind: "deleted", origin: "observed" }]);
  });

  it("renaming a directory carries nested records", () => {
    const log = fold(
      { type: "file.updated", path: "src/a.ts", origin: "agent" },
      { type: "file.renamed", from: "src", to: "lib", origin: "ui" },
    );
    expect(log.records.get("lib/a.ts")).toMatchObject({ kind: "modified", path: "lib/a.ts" });
    expect(log.records.get("lib")).toMatchObject({ kind: "renamed", from: "src" });
    expect(log.records.has("src/a.ts")).toBe(false);
  });

  it("deleting a directory removes nested records", () => {
    const log = fold(
      { type: "file.updated", path: "src/a.ts", origin: "agent" },
      { type: "file.created", path: "src/b/c.ts", origin: "agent" },
      { type: "file.updated", path: "srcx", origin: "agent" },
      { type: "directory.deleted", path: "src", origin: "observed" },
    );
    expect(records(log)).toEqual([
      { path: "srcx", kind: "modified", origin: "agent" },
      { path: "src", kind: "deleted", origin: "observed" },
    ]);
    expect(log.records.get("src")?.isDirectory).toBe(true);
  });

  it("bounds the number of records, dropping the oldest", () => {
    let log = EMPTY_CHANGES;
    for (let i = 0; i <= MAX_CHANGE_RECORDS; i += 1) log = recordEvent(log, { type: "file.created", path: `f${String(i)}`, origin: "observed" });
    expect(log.records.size).toBe(MAX_CHANGE_RECORDS);
    expect(log.records.has("f0")).toBe(false);
    expect(log.records.has(`f${String(MAX_CHANGE_RECORDS)}`)).toBe(true);
  });

  it("labels origins honestly and kinds plainly", () => {
    expect(originLabel("agent")).toBe("by the agent");
    expect(originLabel("observed")).toBe("changed (source unknown)");
    expect(originLabel("ui")).toBe("by you in the Explorer");
    expect(["created", "modified", "deleted", "renamed"].map((k) => kindLabel(k as never))).toEqual(["Created", "Modified", "Deleted", "Renamed"]);
  });

  it("filters newest first by kind, origin and text (incl. from)", () => {
    const log = fold(
      { type: "file.created", path: "src/a.ts", origin: "agent" },
      { type: "file.updated", path: "b.md", origin: "observed" },
      { type: "file.renamed", from: "old/name.ts", to: "c.ts", origin: "ui" },
      { type: "file.deleted", path: "d.ts", origin: "observed" },
    );
    expect(filterChanges(log).map((r) => r.path)).toEqual(["d.ts", "c.ts", "b.md", "src/a.ts"]);
    expect(filterChanges(log, { kind: "created", origin: "all", text: "" }).map((r) => r.path)).toEqual(["src/a.ts"]);
    expect(filterChanges(log, { kind: "all", origin: "observed", text: "" }).map((r) => r.path)).toEqual(["d.ts", "b.md"]);
    expect(filterChanges(log, { kind: "all", origin: "all", text: " SRC " }).map((r) => r.path)).toEqual(["src/a.ts"]);
    expect(filterChanges(log, { kind: "all", origin: "all", text: "old/" }).map((r) => r.path)).toEqual(["c.ts"]);
    expect([...changedPaths(log)].sort()).toEqual(["b.md", "c.ts", "src/a.ts"]);
  });
});

describe("SnapshotStore", () => {
  it("remembers text and moves it to previous on modification", () => {
    const store = new SnapshotStore();
    store.markModified("unknown");
    expect(store.previous("unknown")).toBeUndefined();
    store.remember("a", "one");
    expect(store.known("a")).toBe("one");
    store.markModified("a");
    expect(store.previous("a")).toBe("one");
    store.remember("a", "two");
    store.markModified("a");
    expect(store.previous("a")).toBe("two");
  });

  it("refuses oversized text and forgets the stale copy", () => {
    const store = new SnapshotStore({ maxBytesPerFile: 3 });
    store.remember("a", "abc");
    store.remember("a", "abcd");
    expect(store.known("a")).toBeUndefined();
  });

  it("evicts the oldest beyond maxFiles (current and previous)", () => {
    const store = new SnapshotStore({ maxFiles: 2 });
    store.remember("a", "1");
    store.remember("b", "2");
    store.remember("a", "1b"); // refreshes a
    store.remember("c", "3");
    expect(store.known("b")).toBeUndefined();
    expect(store.known("a")).toBe("1b");
    store.markModified("a");
    store.markModified("c");
    store.remember("d", "4");
    store.markModified("d");
    expect(store.previous("a")).toBeUndefined();
    expect(store.previous("c")).toBe("3");
    expect(store.previous("d")).toBe("4");
  });

  it("renames and forgets subtrees", () => {
    const store = new SnapshotStore();
    store.remember("src/a", "A");
    store.remember("other", "O");
    store.markModified("src/a");
    store.rename("src", "lib");
    expect(store.known("lib/a")).toBe("A");
    expect(store.previous("lib/a")).toBe("A");
    expect(store.known("src/a")).toBeUndefined();
    expect(store.known("other")).toBe("O");
    store.forget("lib");
    expect(store.known("lib/a")).toBeUndefined();
    expect(store.previous("lib/a")).toBeUndefined();
    expect(store.known("other")).toBe("O");
  });
});
