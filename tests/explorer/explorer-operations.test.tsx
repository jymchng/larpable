// @vitest-environment jsdom
/**
 * The Explorer's file operations, end to end through the UI against the in-memory workspace:
 * create, rename, move, copy, duplicate, delete (single, folder, bulk), context menus (pointer,
 * keyboard, long-press), clipboard, Composer intents, downloads, uploads (input, OS drop,
 * overwrite), drag payloads and live announcements.
 */

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WORKSPACE_DRAG_MIME } from "../../src/workspace/intents";
import { byTestId, click, key, openByClick, q, qa, row, rowPaths, settle, setup, tabPaths, text, type } from "./dom";

const TREE = {
  "src/App.tsx": "export function App() {}\n",
  "src/lib/util.ts": "export const x = 1;\n",
  "docs/guide.md": "# Guide\n",
  "README.md": "# Hello\n",
  "package.json": "{}\n",
};

afterEach(() => {
  vi.restoreAllMocks();
});

function fakeFile(name: string, content: string, size?: number): File {
  const bytes = new TextEncoder().encode(content);
  return { name, size: size ?? bytes.byteLength, webkitRelativePath: "", arrayBuffer: async () => bytes.buffer } as unknown as File;
}

function fire(element: Element, type: string, props: Record<string, unknown> = {}, init: MouseEventInit = {}): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  for (const [name, value] of Object.entries(props)) Object.defineProperty(event, name, { value, configurable: true });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
}

function focus(element: HTMLElement): void {
  act(() => {
    element.focus();
  });
}

function selectedRows(): string[] {
  return qa('[data-testid="explorer-tree-row"][aria-selected="true"]').map((element) => element.dataset.path ?? "");
}

async function menuAction(path: string, action: string): Promise<void> {
  fire(row(path), "contextmenu", {}, { clientX: 10, clientY: 10 });
  click(byTestId(`explorer-menu-item-${action}`));
  await settle();
}

async function ready(tree: Record<string, string> = TREE, overrides: Parameters<typeof setup>[1] = {}, options: Parameters<typeof setup>[2] = {}) {
  const result = setup(tree, overrides, options);
  await settle();
  return result;
}

describe("Explorer operations: create", () => {
  it("creates a file in the selected folder and opens it", async () => {
    const { service, notify } = await ready();
    click(row("src"));
    await settle();
    click(byTestId("explorer-new-file"));
    expect(text(byTestId("explorer-name-dialog"))).toContain("In src");
    type(byTestId("explorer-name-dialog-input"), "new.ts");
    click(byTestId("explorer-name-dialog-confirm"));
    await settle();
    expect(service.files.has("src/new.ts")).toBe(true);
    expect(q('[data-testid="explorer-name-dialog"]')).toBeNull();
    expect(tabPaths()).toContain("src/new.ts");
    expect(rowPaths()).toContain("src/new.ts");
    expect(notify).toHaveBeenCalledWith("Created src/new.ts.", "success");
    expect(text(byTestId("explorer-live"))).toContain("Created src/new.ts.");
  });

  it("creates a folder at the root", async () => {
    const { service } = await ready();
    click(byTestId("explorer-new-folder"));
    type(byTestId("explorer-name-dialog-input"), "assets");
    click(byTestId("explorer-name-dialog-confirm"));
    await settle();
    expect(service.directories.has("assets")).toBe(true);
    expect(rowPaths()).toContain("assets");
  });

  it("validates names inline and reports collisions inline and as a danger notification", async () => {
    const { service, notify } = await ready();
    click(byTestId("explorer-new-file"));
    type(byTestId("explorer-name-dialog-input"), "a/b");
    click(byTestId("explorer-name-dialog-confirm"));
    await settle();
    expect(text(byTestId("explorer-name-dialog-error"))).toContain("slash");
    expect(service.files.has("a/b")).toBe(false);

    type(byTestId("explorer-name-dialog-input"), "README.md");
    click(byTestId("explorer-name-dialog-confirm"));
    await settle();
    expect(text(byTestId("explorer-name-dialog-error"))).toContain("already exists");
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Creating the file failed"), "danger");
    expect(text(byTestId("explorer-alert"))).toContain("Creating the file failed");
    click(byTestId("explorer-name-dialog-cancel"));
    expect(q('[data-testid="explorer-name-dialog"]')).toBeNull();
  });
});

describe("Explorer operations: rename, move, copy, duplicate", () => {
  it("renames from the toolbar", async () => {
    const { service } = await ready();
    click(row("README.md"));
    await settle();
    click(byTestId("explorer-rename"));
    expect((byTestId<HTMLInputElement>("explorer-rename-dialog-input")).value).toBe("README.md");
    type(byTestId("explorer-rename-dialog-input"), "README");
    click(byTestId("explorer-rename-dialog-confirm"));
    await settle();
    expect(service.files.has("README")).toBe(true);
    expect(service.files.has("README.md")).toBe(false);
    expect(rowPaths()).toContain("README");
  });

  it("renames with F2 and remaps the open tab", async () => {
    const { service } = await ready();
    await openByClick("src/App.tsx");
    expect(tabPaths()).toEqual(["src/App.tsx"]);
    focus(row("src/App.tsx"));
    key(byTestId("explorer-tree"), "F2");
    type(byTestId("explorer-rename-dialog-input"), "Main.tsx");
    click(byTestId("explorer-rename-dialog-confirm"));
    await settle();
    expect(service.files.has("src/Main.tsx")).toBe(true);
    expect(tabPaths()).toEqual(["src/Main.tsx"]);
    expect(rowPaths()).toContain("src/Main.tsx");
  });

  it("refuses renaming to the same name", async () => {
    await ready();
    click(row("README.md"));
    click(byTestId("explorer-rename"));
    click(byTestId("explorer-rename-dialog-confirm"));
    await settle();
    expect(text(byTestId("explorer-rename-dialog-error"))).toContain("different name");
  });

  it("moves a file through the context menu using a known-folder suggestion", async () => {
    const { service } = await ready();
    await menuAction("README.md", "move");
    const suggestion = qa('[data-testid="explorer-move-suggestion"]').find((element) => element.dataset.path === "docs");
    expect(suggestion).toBeDefined();
    click(suggestion!);
    expect(byTestId<HTMLInputElement>("explorer-move-dialog-directory").value).toBe("docs");
    click(byTestId("explorer-move-dialog-confirm"));
    await settle();
    expect(service.files.has("docs/README.md")).toBe(true);
    expect(service.files.has("README.md")).toBe(false);
    expect(rowPaths()).toContain("docs/README.md");
  });

  it("refuses to move a folder into itself", async () => {
    const { service } = await ready();
    await menuAction("src", "move");
    type(byTestId("explorer-move-dialog-directory"), "src/lib");
    click(byTestId("explorer-move-dialog-confirm"));
    await settle();
    expect(text(byTestId("explorer-move-dialog-error"))).toContain("into itself");
    expect(service.directories.has("src")).toBe(true);
  });

  it("copies a file to a typed folder and name", async () => {
    const { service, notify } = await ready();
    await menuAction("package.json", "copy");
    expect(text(byTestId("explorer-move-dialog"))).toContain("Copy package.json");
    type(byTestId("explorer-move-dialog-directory"), "docs");
    type(byTestId("explorer-move-dialog-name"), "pkg.json");
    click(byTestId("explorer-move-dialog-confirm"));
    await settle();
    expect(service.files.has("docs/pkg.json")).toBe(true);
    expect(service.files.has("package.json")).toBe(true);
    expect(notify).toHaveBeenCalledWith("Copied package.json to docs/pkg.json.", "success");
  });

  it("reports a move collision inline", async () => {
    const { service } = await ready({ ...TREE, "docs/README.md": "x" });
    await menuAction("README.md", "move");
    type(byTestId("explorer-move-dialog-directory"), "docs");
    click(byTestId("explorer-move-dialog-confirm"));
    await settle();
    expect(text(byTestId("explorer-move-dialog-error"))).toContain("already exists");
    expect(service.files.has("README.md")).toBe(true);
  });

  it("duplicates a file", async () => {
    const { service, notify } = await ready();
    await menuAction("README.md", "duplicate");
    expect(service.files.has("README copy.md")).toBe(true);
    expect(notify).toHaveBeenCalledWith("Duplicated README.md as README copy.md.", "success");
    expect(selectedRows()).toEqual(["README copy.md"]);
  });
});

describe("Explorer operations: delete", () => {
  it("deletes a file after confirmation", async () => {
    const { service, notify } = await ready();
    click(row("README.md"));
    click(byTestId("explorer-delete"));
    expect(text(byTestId("explorer-delete-dialog"))).toContain('"README.md" will be deleted');
    click(byTestId("explorer-delete-dialog-confirm"));
    await settle();
    expect(service.files.has("README.md")).toBe(false);
    expect(rowPaths()).not.toContain("README.md");
    expect(notify).toHaveBeenCalledWith("Deleted README.md.", "success");
  });

  it("says a folder's contents will be deleted too", async () => {
    const { service } = await ready();
    await menuAction("src", "delete");
    expect(text(byTestId("explorer-delete-dialog"))).toContain('The folder "src" and everything inside it will be deleted');
    click(byTestId("explorer-delete-dialog-confirm"));
    await settle();
    expect(service.files.has("src/App.tsx")).toBe(false);
    expect(rowPaths()).not.toContain("src");
  });

  it("cancelling leaves the files alone", async () => {
    const { service } = await ready();
    click(row("README.md"));
    key(byTestId("explorer-tree"), "Delete");
    click(byTestId("explorer-delete-dialog-cancel"));
    await settle();
    expect(service.files.has("README.md")).toBe(true);
    expect(q('[data-testid="explorer-delete-dialog"]')).toBeNull();
  });

  it("bulk-deletes a multi-selection", async () => {
    const { service, notify } = await ready();
    click(row("README.md"), { ctrlKey: true });
    click(row("package.json"), { ctrlKey: true });
    expect(byTestId("explorer-delete").getAttribute("aria-label")).toBe("Delete 2 items");
    click(byTestId("explorer-delete"));
    expect(text(byTestId("explorer-delete-dialog"))).toContain("Delete 2 items?");
    click(byTestId("explorer-delete-dialog-confirm"));
    await settle();
    expect(service.files.has("README.md")).toBe(false);
    expect(service.files.has("package.json")).toBe(false);
    expect(notify).toHaveBeenCalledWith("Deleted 2 items.", "success");
  });

  it("reports partial failures", async () => {
    const { service, notify } = await ready();
    const original = service.delete.bind(service);
    vi.spyOn(service, "delete").mockImplementation(async (path, options) => {
      if (path === "README.md") throw Object.assign(new Error("nope"), { code: "IO_ERROR" });
      return await original(path, options);
    });
    click(row("README.md"), { ctrlKey: true });
    click(row("package.json"), { ctrlKey: true });
    click(byTestId("explorer-delete"));
    click(byTestId("explorer-delete-dialog-confirm"));
    await settle();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Could not delete README.md"), "danger");
    expect(service.files.has("package.json")).toBe(false);
  });
});

describe("Explorer operations: context menu", () => {
  it("opens on right click with menu semantics and closes with Escape", async () => {
    await ready();
    fire(row("README.md"), "contextmenu", {}, { clientX: 20, clientY: 20 });
    const menu = byTestId("explorer-menu");
    expect(menu.getAttribute("role")).toBe("menu");
    expect(menu.getAttribute("aria-label")).toBe("Actions for README.md");
    expect(document.activeElement).toBe(byTestId("explorer-menu-item-open"));
    key(document.activeElement, "ArrowDown");
    expect(document.activeElement).toBe(byTestId("explorer-menu-item-open-new-tab"));
    key(document.activeElement, "End");
    expect(document.activeElement).toBe(byTestId("explorer-menu-item-delete"));
    key(document.activeElement, "Escape");
    expect(q('[data-testid="explorer-menu"]')).toBeNull();
  });

  it("opens from the keyboard with Shift+F10 and the ContextMenu key", async () => {
    await ready();
    focus(row("src"));
    key(byTestId("explorer-tree"), "F10", { shiftKey: true });
    expect(byTestId("explorer-menu").getAttribute("aria-label")).toBe("Actions for src");
    expect(qa('[role="menuitem"]').map((item) => item.textContent)).toContain("New file…");
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
    key(document.activeElement, "Escape");
    expect(q('[data-testid="explorer-menu"]')).toBeNull();

    focus(row("README.md"));
    key(byTestId("explorer-tree"), "ContextMenu");
    expect(byTestId("explorer-menu").getAttribute("aria-label")).toBe("Actions for README.md");
    // Enter activates the focused item: Open.
    key(document.activeElement, "Enter");
    await settle();
    expect(tabPaths()).toContain("README.md");
  });

  it("toggles a folder from its menu", async () => {
    await ready();
    await menuAction("src", "toggle");
    expect(row("src").getAttribute("aria-expanded")).toBe("true");
  });

  it("offers the same actions from the More actions button, for a multi-selection too", async () => {
    await ready();
    click(row("README.md"), { ctrlKey: true });
    click(row("package.json"), { ctrlKey: true });
    click(byTestId("explorer-more"));
    expect(byTestId("explorer-menu").getAttribute("aria-label")).toBe("Actions for 2 items");
    expect(q('[data-testid="explorer-menu-item-add-to-composer"]')).not.toBeNull();
    expect(q('[data-testid="explorer-menu-item-rename"]')).toBeNull();
  });

  it("opens on a touch long-press", async () => {
    await ready();
    fire(row("package.json"), "pointerdown", { pointerType: "touch" }, { clientX: 30, clientY: 40 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    expect(byTestId("explorer-menu").getAttribute("aria-label")).toBe("Actions for package.json");
    expect(selectedRows()).toEqual(["package.json"]);
  });

  it("a moved finger cancels the long-press", async () => {
    await ready();
    fire(row("package.json"), "pointerdown", { pointerType: "touch" }, { clientX: 30, clientY: 40 });
    fire(row("package.json"), "pointermove", { pointerType: "touch" }, { clientX: 30, clientY: 90 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    expect(q('[data-testid="explorer-menu"]')).toBeNull();
  });

  it("copies paths to the clipboard", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { notify } = await ready();
    await menuAction("README.md", "copy-path");
    expect(writeText).toHaveBeenCalledWith("README.md");
    expect(notify).toHaveBeenCalledWith("Copied README.md.", "success");
  });
});

describe("Explorer operations: Composer intents", () => {
  it("adds one item and a multi-selection to the Composer", async () => {
    const { dispatched, notify } = await ready();
    click(row("src"));
    await settle();
    click(byTestId("explorer-attach"));
    expect(dispatched.at(-1)).toEqual({ type: "attach", items: [{ path: "src", kind: "directory" }] });
    click(row("README.md"), { ctrlKey: true });
    click(byTestId("explorer-attach"));
    expect(dispatched.at(-1)).toEqual({
      type: "attach",
      items: [
        { path: "src", kind: "directory" },
        { path: "README.md", kind: "file" },
      ],
    });
    expect(notify).toHaveBeenCalledWith("Added 2 items to the Composer.", "success");
  });

  it("Ask AI attaches and then focuses the Composer", async () => {
    const { dispatched } = await ready();
    await menuAction("README.md", "ask-ai");
    expect(dispatched.slice(-2)).toEqual([{ type: "attach", items: [{ path: "README.md", kind: "file" }] }, { type: "focusComposer" }]);
  });

  it("hides Composer actions without an intents provider", async () => {
    await ready(TREE, {}, { intents: false });
    expect(q('[data-testid="explorer-attach"]')).toBeNull();
    expect(q('[data-testid="explorer-ask"]')).toBeNull();
    fire(row("README.md"), "contextmenu");
    expect(q('[data-testid="explorer-menu-item-add-to-composer"]')).toBeNull();
  });
});

describe("Explorer operations: download", () => {
  it("downloads a file through a blob URL", async () => {
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:file");
    const { notify } = await ready();
    await menuAction("README.md", "download");
    expect(names).toEqual(["README.md"]);
    expect(create).toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("Downloaded README.md.", "success");
  });

  it("downloads a folder as a bounded ZIP", async () => {
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:zip");
    const { service, notify } = await ready();
    const readTree = vi.spyOn(service, "readTree");
    click(row("src"));
    await settle();
    expect(byTestId("explorer-download-selected").getAttribute("aria-label")).toBe("Download as ZIP");
    click(byTestId("explorer-download-selected"));
    await settle();
    expect(readTree).toHaveBeenCalledWith("src", expect.objectContaining({ maxBytes: expect.any(Number), maxFiles: expect.any(Number) }));
    expect(names).toEqual(["src.zip"]);
    expect(notify).toHaveBeenCalledWith("Downloaded src.zip (2 files).", "success");
  });

  it("reports a failed download", async () => {
    const { service, notify } = await ready();
    vi.spyOn(service, "read").mockRejectedValue(Object.assign(new Error("x"), { code: "TOO_LARGE" }));
    await menuAction("README.md", "download");
    expect(notify).toHaveBeenCalledWith("Downloading failed: It is too large.", "danger");
  });
});

describe("Explorer operations: upload and drag", () => {
  function chooseFiles(files: File[]): void {
    const input = byTestId<HTMLInputElement>("explorer-upload-input");
    Object.defineProperty(input, "files", { value: files, configurable: true });
    act(() => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it("uploads chosen files into the selected folder", async () => {
    const { service, notify } = await ready();
    click(row("docs"));
    await settle();
    click(byTestId("explorer-upload"));
    chooseFiles([fakeFile("notes.txt", "hello")]);
    await settle();
    expect(new TextDecoder().decode(service.files.get("docs/notes.txt"))).toBe("hello");
    expect(notify).toHaveBeenCalledWith("Uploaded 1 file to docs.", "success");
    expect(rowPaths()).toContain("docs/notes.txt");
  });

  it("refuses an oversized file before reading it", async () => {
    const { service, notify } = await ready();
    const upload = vi.spyOn(service, "upload");
    click(byTestId("explorer-upload"));
    chooseFiles([fakeFile("big.bin", "x", 26 * 1024 * 1024)]);
    await settle();
    expect(upload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Upload refused"), "danger");
  });

  it("asks before replacing existing files, then overwrites", async () => {
    const { service } = await ready();
    click(byTestId("explorer-upload"));
    chooseFiles([fakeFile("README.md", "replaced")]);
    await settle();
    expect(text(byTestId("explorer-upload-dialog"))).toContain("Replace existing files?");
    expect(new TextDecoder().decode(service.files.get("README.md"))).toBe("# Hello\n");
    click(byTestId("explorer-upload-dialog-confirm"));
    await settle();
    expect(new TextDecoder().decode(service.files.get("README.md"))).toBe("replaced");
    expect(q('[data-testid="explorer-upload-dialog"]')).toBeNull();
  });

  it("uploads from the folder menu", async () => {
    const { service } = await ready();
    await menuAction("src", "upload");
    chooseFiles([fakeFile("x.ts", "1")]);
    await settle();
    expect(service.files.has("src/x.ts")).toBe(true);
  });

  it("accepts OS file drops on a folder with a visible target", async () => {
    const { service } = await ready();
    const files = [fakeFile("dropped.txt", "drop")];
    fire(row("docs"), "dragover", { dataTransfer: { types: ["Files"], files, dropEffect: "none" } });
    expect(row("docs").dataset.dropTarget).toBe("true");
    expect(text(byTestId("explorer-drop-hint"))).toContain("Drop to upload into docs");
    fire(row("docs"), "drop", { dataTransfer: { types: ["Files"], files } });
    await settle();
    expect(q('[data-testid="explorer-drop-hint"]')).toBeNull();
    expect(service.files.has("docs/dropped.txt")).toBe(true);
  });

  it("accepts drops on the tree root", async () => {
    const { service } = await ready();
    const files = [fakeFile("root.txt", "r")];
    const tree = byTestId("explorer-tree");
    fire(tree, "dragover", { dataTransfer: { types: ["Files"], files } });
    expect(tree.dataset.dropTarget).toBe("true");
    fire(tree, "drop", { dataTransfer: { types: ["Files"], files } });
    await settle();
    expect(service.files.has("root.txt")).toBe(true);
  });

  it("ignores drags that carry no files", async () => {
    await ready();
    fire(row("docs"), "dragover", { dataTransfer: { types: ["text/plain"], files: [] } });
    expect(row("docs").dataset.dropTarget).toBeUndefined();
  });

  it("drags rows out with the workspace payload", async () => {
    await ready();
    const data = new Map<string, string>();
    const dataTransfer = { setData: (type: string, value: string) => data.set(type, value), effectAllowed: "none" };
    fire(row("src"), "dragstart", { dataTransfer });
    expect(JSON.parse(data.get(WORKSPACE_DRAG_MIME) ?? "null")).toEqual([{ path: "src", kind: "directory" }]);
    expect(dataTransfer.effectAllowed).toBe("copy");

    click(row("README.md"), { ctrlKey: true });
    click(row("package.json"), { ctrlKey: true });
    data.clear();
    fire(row("README.md"), "dragstart", { dataTransfer });
    expect(JSON.parse(data.get(WORKSPACE_DRAG_MIME) ?? "null")).toEqual([
      { path: "package.json", kind: "file" },
      { path: "README.md", kind: "file" },
    ]);
    expect(data.get("text/plain")).toBe("package.json\nREADME.md");
  });
});
