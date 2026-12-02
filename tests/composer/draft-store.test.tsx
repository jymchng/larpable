// @vitest-environment jsdom
/** Per-project draft persistence: restore, dropped local files, project switches, clearing. */

import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { draftKey, droppedLocalNotice, loadDraft, saveDraft, useComposerDraft, type UseComposerDraft } from "../../src/composer/draft-store";
import type { KeyValueStorage } from "../../src/composer/mentions";
import { mount, rerender, unmount } from "./helpers";

function memoryStorage(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

let hook: UseComposerDraft | null = null;
function Probe({ projectKey, storage }: { projectKey: string; storage: KeyValueStorage | null }) {
  hook = useComposerDraft(projectKey, { storage });
  return null;
}

afterEach(() => {
  unmount();
  hook = null;
});

const file = { id: "ws:src/App.tsx", kind: "workspace-file" as const, name: "App.tsx", path: "src/App.tsx" };
const local = { id: "local:1", kind: "local-file" as const, name: "shot.png", size: 3 };

describe("draft persistence", () => {
  it("persists text, workspace attachments and mode per project, and restores them", () => {
    const storage = memoryStorage();
    mount(<Probe projectKey="p1" storage={storage} />);
    act(() => hook!.onDraftChange({ text: "hello", attachments: [file], mode: "plan" }));
    expect(JSON.parse(storage.data.get(draftKey("p1"))!)).toMatchObject({ text: "hello", mode: "plan", attachments: [file] });
    unmount();
    mount(<Probe projectKey="p1" storage={storage} />);
    expect(hook!.draft).toEqual({ text: "hello", attachments: [file], mode: "plan" });
    expect(hook!.draftNotice).toBeNull();
  });

  it("keeps local bytes in memory only and says which local files were dropped on restore", () => {
    const storage = memoryStorage();
    mount(<Probe projectKey="p1" storage={storage} />);
    act(() => {
      hook!.onLocalFilesChange(new Map([["local:1", new Uint8Array([1, 2, 3])]]));
      hook!.onDraftChange({ text: "see image", attachments: [file, local], mode: "agent" });
    });
    expect(hook!.localFiles.size).toBe(1);
    const stored = storage.data.get(draftKey("p1"))!;
    expect(stored).not.toContain("local:1");
    expect(JSON.parse(stored).localNames).toEqual(["shot.png"]);
    unmount();
    mount(<Probe projectKey="p1" storage={storage} />);
    expect(hook!.draft.attachments).toEqual([file]);
    expect(hook!.draftNotice).toContain("shot.png");
    expect(hook!.localFiles.size).toBe(0);
    act(() => hook!.onDismissDraftNotice());
    expect(hook!.draftNotice).toBeNull();
  });

  it("frees local bytes when their chip is removed, and clears explicitly (keeping the mode)", () => {
    const storage = memoryStorage();
    mount(<Probe projectKey="p1" storage={storage} />);
    act(() => {
      hook!.onLocalFilesChange(new Map([["local:1", new Uint8Array([1])]]));
      hook!.onDraftChange({ text: "x", attachments: [local], mode: "ask" });
    });
    act(() => hook!.onDraftChange({ text: "x", attachments: [], mode: "ask" }));
    expect(hook!.localFiles.size).toBe(0);
    act(() => hook!.clear());
    expect(hook!.draft).toEqual({ text: "", attachments: [], mode: "ask" });
    act(() => hook!.onDraftChange({ text: "", attachments: [], mode: "agent" }));
    expect(storage.data.has(draftKey("p1"))).toBe(false);
  });

  it("switches drafts with the project and drops the previous project's local bytes", () => {
    const storage = memoryStorage();
    saveDraft("p2", { text: "other project", attachments: [], mode: "agent" }, storage);
    mount(<Probe projectKey="p1" storage={storage} />);
    act(() => {
      hook!.onLocalFilesChange(new Map([["local:1", new Uint8Array([1])]]));
      hook!.onDraftChange({ text: "mine", attachments: [local], mode: "agent" });
    });
    rerender(<Probe projectKey="p2" storage={storage} />);
    expect(hook!.draft.text).toBe("other project");
    expect(hook!.localFiles.size).toBe(0);
    expect(hook!.binding.projectKey).toBe("p2");
    rerender(<Probe projectKey="p1" storage={storage} />);
    expect(hook!.draft.text).toBe("mine");
    expect(hook!.draftNotice).toContain("shot.png");
  });

  it("survives malformed or missing storage", () => {
    const storage = memoryStorage();
    storage.data.set(draftKey("bad"), "{not json");
    expect(loadDraft("bad", storage)).toEqual({ draft: { text: "", attachments: [], mode: "agent" }, notice: null });
    storage.data.set(draftKey("odd"), JSON.stringify({ text: 3, mode: "nope", attachments: [null, { id: "x" }, file, { ...local }] }));
    const odd = loadDraft("odd", storage);
    expect(odd.draft).toEqual({ text: "", attachments: [file], mode: "agent" });
    expect(odd.notice).toContain("shot.png");
    expect(loadDraft("none", null).draft.text).toBe("");
    saveDraft("none", { text: "x", attachments: [], mode: "agent" }, null);
    const throwing: KeyValueStorage = { getItem: () => null, setItem: () => { throw new Error("quota"); }, removeItem: () => { throw new Error("nope"); } };
    expect(() => saveDraft("q", { text: "x", attachments: [], mode: "agent" }, throwing)).not.toThrow();
    expect(() => saveDraft("q", { text: "", attachments: [], mode: "agent" }, throwing)).not.toThrow();
    mount(<Probe projectKey="p9" storage={null} />);
    act(() => hook!.onDraftChange({ text: "memory only", attachments: [], mode: "agent" }));
    expect(hook!.draft.text).toBe("memory only");
  });

  it("words the dropped-files notice for one, several and many files", () => {
    expect(droppedLocalNotice([])).toBeNull();
    expect(droppedLocalNotice(["a.png"])).toContain("The local file a.png was not kept");
    expect(droppedLocalNotice(["a", "b"])).toContain("2 local files (a, b)");
    expect(droppedLocalNotice(["a", "b", "c", "d", "e"])).toContain("and 2 more");
  });
});
