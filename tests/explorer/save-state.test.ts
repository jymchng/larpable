import { describe, expect, it } from "vitest";

import type { FileVersion } from "@/workspace/types";
import {
  canSave,
  createDocument,
  documentReducer,
  isDirty,
  overwriteRequest,
  saveRequest,
  statusLabel,
  statusTone,
  type DocumentAction,
  type EditorDocument,
} from "@/ui/explorer/save-state";

const v1: FileVersion = { fingerprint: "one", size: 5 };
const v2: FileVersion = { fingerprint: "two", size: 6 };
const run = (doc: EditorDocument, ...actions: DocumentAction[]) => actions.reduce(documentReducer, doc);
const loaded = () => run(createDocument("a.ts"), { type: "loaded-text", text: "hello", version: v1 });

describe("document save state", () => {
  it("starts loading and loads text clean", () => {
    const doc = createDocument("a.ts", 7);
    expect(doc).toMatchObject({ status: "loading", line: 7, kind: "none" });
    expect(canSave(doc)).toBe(false);
    const text = loaded();
    expect(text).toMatchObject({ status: "clean", kind: "text", base: "hello", draft: "hello", size: 5, readOnlyReason: null });
    expect(isDirty(text)).toBe(false);
    expect(run(text, { type: "load-start" }).status).toBe("loading");
  });

  it("goes dirty on edit and back to clean when the edit is undone", () => {
    let doc = run(loaded(), { type: "edit", text: "hello!" });
    expect(doc.status).toBe("dirty");
    expect(canSave(doc)).toBe(true);
    expect(saveRequest(doc)).toEqual({ content: "hello!", expectedVersion: v1 });
    doc = run(doc, { type: "edit", text: "hello" });
    expect(doc.status).toBe("clean");
    doc = run(doc, { type: "edit", text: "x" }, { type: "revert" });
    expect(doc).toMatchObject({ status: "clean", draft: "hello" });
  });

  it("ignores edits to read-only or non-text documents", () => {
    const readOnly = run(createDocument("big.txt"), { type: "loaded-text", text: "x", version: v1, readOnlyReason: "too large" });
    expect(run(readOnly, { type: "edit", text: "y" })).toBe(readOnly);
    expect(canSave(readOnly)).toBe(false);
    const image = run(createDocument("a.png"), { type: "loaded-other", kind: "image", bytes: new Uint8Array([1]), size: 1, version: v1, reason: "image" });
    expect(image).toMatchObject({ kind: "image", status: "clean", readOnlyReason: "image", size: 1 });
    expect(run(image, { type: "edit", text: "y" })).toBe(image);
    const binary = run(createDocument("a.bin"), { type: "loaded-other", kind: "binary", size: null, reason: "binary" });
    expect(binary).toMatchObject({ bytes: null, version: null });
    expect(isDirty(binary)).toBe(false);
  });

  it("saves only on confirmation, and stays dirty when typing continued", () => {
    let doc = run(loaded(), { type: "edit", text: "a" }, { type: "save-start" });
    expect(doc.status).toBe("saving");
    expect(canSave(doc)).toBe(false);
    const saved = run(doc, { type: "save-success", version: v2, text: "a" });
    expect(saved).toMatchObject({ status: "saved", base: "a", version: v2, size: 6 });
    expect(run(saved, { type: "settle" }).status).toBe("clean");
    expect(run(loaded(), { type: "settle" }).status).toBe("clean");
    doc = run(doc, { type: "edit", text: "ab" }, { type: "save-success", version: v2, text: "a" });
    expect(doc.status).toBe("dirty");
  });

  it("records a failed save and clears the error on the next edit", () => {
    let doc = run(loaded(), { type: "edit", text: "a" }, { type: "save-start" }, { type: "save-failure", message: "disk full" });
    expect(doc).toMatchObject({ status: "save-failed", error: "disk full" });
    expect(statusLabel(doc)).toBe("Save failed: disk full");
    doc = run(doc, { type: "edit", text: "ab" });
    expect(doc).toMatchObject({ status: "dirty", error: null });
  });

  it("marks external modification only while dirty, and keeps it through edits", () => {
    expect(run(loaded(), { type: "external-change" }).status).toBe("clean");
    let doc = run(loaded(), { type: "edit", text: "mine" }, { type: "external-change" });
    expect(doc.status).toBe("external-modification");
    doc = run(doc, { type: "edit", text: "mine2" });
    expect(doc).toMatchObject({ status: "external-modification", draft: "mine2" });
    expect(canSave(doc)).toBe(true);
    expect(statusTone(doc)).toBe("warning");
  });

  it("walks the conflict flow: save conflicts, theirs loaded, explicit overwrite", () => {
    let doc = run(loaded(), { type: "edit", text: "mine" }, { type: "external-change" }, { type: "save-start" });
    doc = run(doc, { type: "save-failure", message: "changed", conflict: true });
    expect(doc.status).toBe("conflict");
    expect(overwriteRequest(doc)).toBeNull();
    doc = run(doc, { type: "conflict-loaded", text: "theirs", version: v2 });
    expect(doc.conflict).toEqual({ text: "theirs", version: v2 });
    expect(overwriteRequest(doc)).toEqual({ content: "mine", expectedVersion: v2 });
    // External change while already in conflict does not downgrade it.
    expect(run(doc, { type: "external-change" }).status).toBe("conflict");
    // Reload resolves it.
    const reloaded = run(doc, { type: "loaded-text", text: "theirs", version: v2 });
    expect(reloaded).toMatchObject({ status: "clean", conflict: null, draft: "theirs" });
    // Overwrite resolves it too.
    const overwritten = run(doc, { type: "save-start" }, { type: "save-success", version: { fingerprint: "three", size: 4 }, text: "mine" });
    expect(overwritten).toMatchObject({ status: "saved", conflict: null });
  });

  it("deleted documents can be re-created only if nothing appeared", () => {
    let doc = run(loaded(), { type: "deleted" });
    expect(doc).toMatchObject({ status: "deleted", version: null });
    expect(canSave(doc)).toBe(true);
    expect(saveRequest(doc)).toEqual({ content: "hello", expectedVersion: null });
    doc = run(doc, { type: "edit", text: "changed" });
    expect(doc.status).toBe("deleted");
    expect(run(doc, { type: "revert" })).toMatchObject({ status: "deleted", draft: "hello" });
  });

  it("handles unavailable, rename and goto", () => {
    const missing = run(createDocument("gone.ts"), { type: "unavailable", message: "This file no longer exists." });
    expect(missing.status).toBe("unavailable");
    expect(statusLabel(missing)).toBe("This file no longer exists.");
    expect(statusLabel({ ...missing, error: null })).toBe("Unavailable");
    expect(canSave(missing)).toBe(false);
    expect(run(loaded(), { type: "renamed", path: "b.ts" }).path).toBe("b.ts");
    expect(run(loaded(), { type: "goto", line: 3 }).line).toBe(3);
  });

  it("labels and tones every status", () => {
    const base = loaded();
    const cases: [EditorDocument["status"], string, string][] = [
      ["loading", "Reading…", "info"],
      ["clean", "No unsaved changes", "neutral"],
      ["dirty", "Unsaved changes", "warning"],
      ["saving", "Saving…", "info"],
      ["saved", "Saved", "success"],
      ["save-failed", "Save failed", "danger"],
      ["external-modification", "Changed on disk — your edits are not saved", "warning"],
      ["conflict", "Conflict: the file changed on disk", "danger"],
      ["deleted", "Deleted on disk", "danger"],
      ["unavailable", "Unavailable", "danger"],
    ];
    for (const [status, label, tone] of cases) {
      const doc = { ...base, status, error: null };
      expect(statusLabel(doc)).toBe(label);
      expect(statusTone(doc)).toBe(tone);
    }
    expect(statusLabel({ ...base, readOnlyReason: "big" })).toBe("Read-only");
  });
});
