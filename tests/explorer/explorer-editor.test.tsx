// @vitest-environment jsdom
/**
 * The Explorer's editor: tabs, saving with optimistic concurrency, conflicts (Compare, Reload,
 * Overwrite), external modification, deletion and rename of open files, unsaved-close warning,
 * tab restore (including a missing file), binary/large files and previews.
 */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { explorerStateKey } from "../../src/ui/explorer/persistence";
import { byTestId, click, editorView, flush, key, openByClick, q, qa, row, settle, setup, tabPaths, text, typeInEditor, wait, waitFor } from "./dom";

const TREE = {
  "src/App.tsx": "export function App() {}\n",
  "src/main.ts": "import './App';\n",
  "README.md": "# Hello\n\nSome *text*.\n",
  "data.json": '{"a":1,"b":[2,3]}',
};

function docStatus(): string | undefined {
  return q('[data-testid="explorer-document"]')?.dataset.status;
}

describe("Explorer editor tabs", () => {
  it("opens a single-clicked file as a preview tab that the next click replaces", async () => {
    setup(TREE);
    await settle();
    await openByClick("README.md");
    expect(tabPaths()).toEqual(["README.md"]);
    expect(q('[data-testid="explorer-tab"]')?.dataset.preview).toBe("true");
    await openByClick("data.json");
    expect(tabPaths()).toEqual(["data.json"]);
    expect(text(byTestId("explorer-metadata"))).toContain("data.json");
    expect(text(byTestId("explorer-meta-type"))).toBe("JSON");
    expect(text(byTestId("explorer-meta-size"))).toContain("B");
    expect(q('[data-testid="explorer-meta-modified"] time')).not.toBeNull();
  });

  it("pins tabs on double click and keeps several open, switching between them", async () => {
    setup(TREE);
    await settle();
    await openByClick("README.md");
    act(() => {
      row("README.md").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await openByClick("data.json");
    expect(tabPaths()).toEqual(["README.md", "data.json"]);
    click(qa('[data-testid="explorer-tab"]')[0]!);
    await flush();
    expect(q('[data-testid="explorer-tab"][aria-selected="true"]')?.dataset.path).toBe("README.md");
    key(qa('[data-testid="explorer-tab"]')[0]!, "ArrowRight");
    await flush();
    expect(q('[data-testid="explorer-tab"][aria-selected="true"]')?.dataset.path).toBe("data.json");
  });

  it("closes others and all from the tab menu, and moves tabs", async () => {
    const { intents } = setup(TREE);
    await settle();
    for (const path of ["README.md", "data.json", "src/App.tsx"]) {
      act(() => intents.dispatch({ type: "openFile", path }));
      await settle();
    }
    expect(tabPaths()).toEqual(["README.md", "data.json", "src/App.tsx"]);
    click(byTestId("explorer-tab-menu"));
    click(byTestId("explorer-tab-actions-item-left"));
    expect(tabPaths()).toEqual(["README.md", "src/App.tsx", "data.json"]);
    click(byTestId("explorer-tab-menu"));
    click(byTestId("explorer-tab-actions-item-others"));
    await flush();
    expect(tabPaths()).toEqual(["src/App.tsx"]);
    click(byTestId("explorer-tab-menu"));
    click(byTestId("explorer-tab-actions-item-all"));
    await flush();
    expect(tabPaths()).toEqual([]);
    expect(q('[data-testid="explorer-editor-empty"]')).not.toBeNull();
  });
});

describe("Explorer saving", () => {
  it("edits, marks dirty, saves with the version it read, and announces it", async () => {
    const { service, notify } = setup(TREE);
    await settle();
    await openByClick("src/App.tsx");
    const write = vi.spyOn(service, "write");
    await typeInEditor("export const changed = true;\n");
    expect(docStatus()).toBe("dirty");
    expect(q('[data-testid="explorer-tab"]')?.dataset.dirty).toBe("true");
    expect(q('[data-testid="explorer-tab"]')?.dataset.preview).toBeUndefined(); // editing pins
    expect(q('[data-testid="explorer-tree-row"][data-path="src/App.tsx"] [data-testid="explorer-row-dirty"]')).not.toBeNull();
    expect(text(byTestId("explorer-status"))).toContain("1 unsaved");
    click(byTestId("explorer-save"));
    await settle();
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![2]?.expectedVersion).toMatchObject({ size: 25 });
    expect(new TextDecoder().decode(service.files.get("src/App.tsx"))).toBe("export const changed = true;\n");
    // "Saved" settles back to "clean" after two seconds; a slow run may already be past it.
    expect(["saved", "clean"]).toContain(docStatus());
    expect(notify).toHaveBeenCalledWith("Saved App.tsx.", "success");
    expect(text(byTestId("explorer-live"))).toContain("Saved App.tsx.");
  });

  it("saves with Mod-S from inside the editor and reverts", async () => {
    const { service } = setup(TREE);
    await settle();
    await openByClick("src/main.ts");
    await typeInEditor("one\n");
    click(byTestId("explorer-revert"));
    await flush();
    expect(docStatus()).toBe("clean");
    await typeInEditor("two\n");
    const view = await editorView();
    act(() => {
      view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await settle();
    expect(new TextDecoder().decode(service.files.get("src/main.ts"))).toBe("two\n");
  });

  it("reloads a clean tab silently when the file changes on disk, and says so", async () => {
    const { service, notify } = setup(TREE);
    await settle();
    await openByClick("src/App.tsx");
    service.external({ write: { "src/App.tsx": "agent wrote this\n" } });
    act(() => service.noteAgentChange({ type: "file.updated", path: "src/App.tsx" }));
    await settle();
    const view = await editorView();
    expect(view.state.doc.toString()).toBe("agent wrote this\n");
    expect(notify).toHaveBeenCalledWith("App.tsx changed on disk and was reloaded.", "info");
  });

  it("external change while dirty → changed on disk → Save conflicts → Compare → Overwrite", async () => {
    const { service, notify } = setup(TREE);
    await settle();
    await openByClick("src/App.tsx");
    await typeInEditor("my edit\n");
    service.external({ write: { "src/App.tsx": "terminal edit\n" } });
    await act(async () => {
      await service.reconcile();
    });
    await settle();
    expect(docStatus()).toBe("external-modification");
    expect(q('[data-testid="explorer-external"]')).not.toBeNull();
    click(byTestId("explorer-save"));
    await settle();
    expect(docStatus()).toBe("conflict");
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("was not saved: it changed on disk"), "danger");
    expect(new TextDecoder().decode(service.files.get("src/App.tsx"))).toBe("terminal edit\n");
    click(byTestId("explorer-conflict-compare"));
    expect(text(byTestId("explorer-conflict-diff"))).toContain("terminal edit");
    expect(text(byTestId("explorer-conflict-diff"))).toContain("my edit");
    click(byTestId("explorer-conflict-overwrite"));
    expect(q('[data-testid="explorer-overwrite-dialog"]')).not.toBeNull();
    click(byTestId("explorer-overwrite-dialog-confirm"));
    await settle();
    expect(new TextDecoder().decode(service.files.get("src/App.tsx"))).toBe("my edit\n");
    expect(["saved", "clean"]).toContain(docStatus());
  });

  it("conflict → Reload discards the draft and shows the disk version", async () => {
    const { service } = setup(TREE);
    await settle();
    await openByClick("src/App.tsx");
    await typeInEditor("mine\n");
    service.external({ write: { "src/App.tsx": "theirs\n" } });
    click(byTestId("explorer-save"));
    await settle();
    expect(docStatus()).toBe("conflict");
    click(byTestId("explorer-conflict-reload"));
    await settle();
    // CodeMirror applies an external value once its 200 ms typing latch ends.
    await waitFor(async () => (await editorView()).state.doc.toString() === "theirs\n");
    expect(docStatus()).toBe("clean");
    expect((await editorView()).state.doc.toString()).toBe("theirs\n");
  });

  it("external-modification Compare reads the disk version into a comparison", async () => {
    const { service } = setup(TREE);
    await settle();
    await openByClick("src/App.tsx");
    await typeInEditor("mine\n");
    service.external({ write: { "src/App.tsx": "theirs\n" } });
    act(() => service.noteAgentChange({ type: "file.updated", path: "src/App.tsx" }));
    await settle();
    click(byTestId("explorer-external-compare"));
    await settle();
    expect(text(byTestId("explorer-conflict-diff"))).toContain("theirs");
  });

  it("reports a failed save without claiming it saved", async () => {
    const { service, notify } = setup(TREE);
    await settle();
    await openByClick("src/App.tsx");
    await typeInEditor("x\n");
    vi.spyOn(service, "write").mockRejectedValueOnce(Object.assign(new Error("disk full"), { code: "IO_ERROR" }));
    click(byTestId("explorer-save"));
    await settle();
    expect(docStatus()).toBe("save-failed");
    expect(text(byTestId("explorer-save-failed"))).toContain("the filesystem reported an error");
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Could not save App.tsx"), "danger");
    expect(text(byTestId("explorer-alert"))).toContain("Could not save App.tsx");
  });

  it("marks an open file deleted, and a save re-creates it", async () => {
    const { service } = setup(TREE);
    await settle();
    await openByClick("src/App.tsx");
    await act(async () => {
      await service.delete("src/App.tsx");
    });
    await settle();
    expect(docStatus()).toBe("deleted");
    expect(q('[data-testid="explorer-deleted"]')).not.toBeNull();
    click(byTestId("explorer-save"));
    await settle();
    expect(service.files.has("src/App.tsx")).toBe(true);
  });

  it("follows a renamed open file and its folder", async () => {
    const { service } = setup(TREE);
    await settle();
    await openByClick("src/App.tsx");
    await act(async () => {
      await service.move("src", "app");
    });
    await settle();
    expect(tabPaths()).toEqual(["app/App.tsx"]);
    expect(q('[data-testid="explorer-document"]')?.dataset.path).toBe("app/App.tsx");
  });

  it("warns before closing a dirty tab: cancel keeps it, discard closes it", async () => {
    setup(TREE);
    await settle();
    await openByClick("src/App.tsx");
    await typeInEditor("unsaved\n");
    click(byTestId("explorer-tab-close"));
    expect(text(byTestId("explorer-unsaved-dialog"))).toContain("Discard unsaved changes?");
    click(byTestId("explorer-unsaved-dialog-cancel"));
    expect(tabPaths()).toEqual(["src/App.tsx"]);
    click(byTestId("explorer-tab-close"));
    click(byTestId("explorer-unsaved-dialog-discard"));
    await flush();
    expect(tabPaths()).toEqual([]);
  });

  it("offers Save and close for a single dirty tab", async () => {
    const { service } = setup(TREE);
    await settle();
    await openByClick("src/main.ts");
    await typeInEditor("saved on close\n");
    click(byTestId("explorer-tab-close"));
    click(byTestId("explorer-unsaved-dialog-save"));
    await settle();
    expect(tabPaths()).toEqual([]);
    expect(new TextDecoder().decode(service.files.get("src/main.ts"))).toBe("saved on close\n");
  });
});

describe("Explorer restore and file kinds", () => {
  it("restores tabs by re-reading the files and marks a missing one unavailable", async () => {
    window.localStorage.setItem(explorerStateKey("project-1"), JSON.stringify({ tabs: ["README.md", "gone.ts"], activeTab: "gone.ts", expanded: ["src"] }));
    setup(TREE);
    await settle();
    expect(tabPaths()).toEqual(["README.md", "gone.ts"]);
    expect(text(byTestId("explorer-doc-unavailable"))).toContain("no longer exists");
    expect(row("src").getAttribute("aria-expanded")).toBe("true");
    click(qa('[data-testid="explorer-tab"]')[0]!);
    await flush();
    expect((await editorView()).state.doc.toString()).toContain("# Hello");
    // Nothing but metadata is persisted.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    const stored = window.localStorage.getItem(explorerStateKey("project-1")) ?? "";
    expect(stored).not.toContain("# Hello");
    expect(JSON.parse(stored)).toMatchObject({ tabs: ["README.md", "gone.ts"], activeTab: "README.md" });
  });

  it("ignores malformed persisted state", async () => {
    window.localStorage.setItem(explorerStateKey("project-1"), "{not json");
    setup(TREE);
    await settle();
    expect(tabPaths()).toEqual([]);
  });

  it("shows binary files honestly with size and download, never in the editor", async () => {
    const { service } = setup({ "bin/blob.dat": "x" });
    service.files.set("bin/blob.dat", new Uint8Array([0xff, 0xfe, 0x00, 0x80]));
    await settle();
    await openByClick("bin/blob.dat");
    expect(text(byTestId("explorer-preview-unsupported"))).toContain("not UTF-8 text");
    expect(text(byTestId("explorer-preview-unsupported"))).toContain("4 B");
    expect(q(".cm-content")).toBeNull();
  });

  it("does not read known binary types as text", async () => {
    const { service } = setup({ "fonts/a.woff2": "x" });
    const readText = vi.spyOn(service, "readText");
    await settle();
    await openByClick("fonts/a.woff2");
    expect(readText).not.toHaveBeenCalled();
    expect(q('[data-testid="explorer-preview-unsupported"]')).not.toBeNull();
  });

  it("previews images through a blob URL", async () => {
    const createObjectURL = vi.fn(() => "blob:image");
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    setup({ "public/logo.png": "PNGDATA" });
    await settle();
    await openByClick("public/logo.png");
    const image = q<HTMLImageElement>('[data-testid="explorer-preview-image"] img');
    expect(image?.getAttribute("src")).toBe("blob:image");
    expect(createObjectURL).toHaveBeenCalled();
  });

  it("previews SVG as an <img>, never as inline DOM", async () => {
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:svg"), revokeObjectURL: vi.fn() });
    setup({ "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><circle r="4"/></svg>' });
    await settle();
    await openByClick("icon.svg");
    click(byTestId("explorer-preview-toggle"));
    await flush();
    expect(q('[data-testid="explorer-preview-image"] img')?.getAttribute("src")).toBe("blob:svg");
    // The file's markup never becomes DOM: no element from it (its onload, its <script>, r="4").
    expect(q("[onload]")).toBeNull();
    expect(q('circle[r="4"]')).toBeNull();
    expect(q("script")).toBeNull();
  });

  it("renders Markdown with the safe renderer and JSON pretty-printed", async () => {
    setup({ "doc.md": "# Title\n\n<img src=x onerror=alert(1)>\n", "data.json": '{"a":1}' });
    await settle();
    await openByClick("doc.md");
    click(byTestId("explorer-preview-toggle"));
    await flush();
    const preview = byTestId("explorer-preview-markdown");
    expect(text(preview)).toContain("Title");
    expect(preview.querySelector("img")).toBeNull();
    await openByClick("data.json");
    click(byTestId("explorer-preview-toggle"));
    await flush();
    expect(text(byTestId("explorer-preview-json"))).toBe('{\n  "a": 1\n}');
  });

  it("opens a large text file read-only", async () => {
    const big = "x".repeat(1024 * 1024 + 10);
    setup({ "big.txt": big });
    await settle();
    await openByClick("big.txt");
    expect(text(byTestId("explorer-meta-status"))).toContain("read-only");
    expect(byTestId("explorer-save").hasAttribute("disabled")).toBe(true);
  });

  it("shows HTML as source with a note that it is never run", async () => {
    setup({ "index.html": "<script>window.ran = true</script><h1>x</h1>" });
    await settle();
    await openByClick("index.html");
    expect(text(byTestId("explorer-document"))).toContain("never run here");
    expect((window as { ran?: boolean }).ran).toBeUndefined();
    expect(q("h1")).toBeNull();
  });
});
