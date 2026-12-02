// @vitest-environment jsdom
/**
 * The Explorer's search panel, Changes view, intents, mobile stages, layout persistence and
 * project scoping.
 */

import { act, StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { SearchOutcome } from "../../src/workspace/types";
import { EXPLORER_LAYOUT_KEY, explorerStateKey } from "../../src/ui/explorer/persistence";
import { WorkspaceExplorer } from "../../src/ui/explorer/workspace-explorer";
import { createMemoryWorkspace } from "../workspace/memory-service";
import { byTestId, click, editorView, flush, key, mount, openByClick, q, qa, row, rowPaths, settle, setup, tabPaths, text, type, typeInEditor, wait, waitFor } from "./dom";

const TREE = {
  "src/App.tsx": "export function App() {\n  return null;\n}\n// TODO: header\n",
  "src/lib/util.ts": "export const todo = 1;\n",
  "README.md": "# Readme\nTODO list\n",
};

describe("Explorer search", () => {
  it("debounces, searches by name, and opens a result", async () => {
    const { service } = setup(TREE);
    await settle();
    const search = vi.spyOn(service, "search");
    click(byTestId("explorer-search-toggle"));
    type(byTestId("explorer-search-input"), "A");
    type(byTestId("explorer-search-input"), "Ap");
    type(byTestId("explorer-search-input"), "App");
    expect(search).not.toHaveBeenCalled();
    await wait(350);
    await flush();
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]![0]).toBe("App");
    expect(search.mock.calls[0]![1]).toMatchObject({ mode: "name", caseSensitive: false, regex: false, maxResults: 200 });
    expect(qa('[data-testid="explorer-search-result"]').map((element) => element.dataset.path)).toEqual(["src/App.tsx"]);
    expect(byTestId("explorer-search-results").dataset.complete).toBe("true");
    click(q('[data-testid="explorer-search-result"]'));
    await settle();
    expect(tabPaths()).toEqual(["src/App.tsx"]);
  });

  it("searches content with options, scope and extension filter, opening at the line", async () => {
    const { service } = setup(TREE);
    await settle();
    click(row("src"));
    await settle();
    const search = vi.spyOn(service, "search");
    click(byTestId("explorer-search-toggle"));
    click(byTestId("explorer-search-mode-content"));
    click(byTestId("explorer-search-case"));
    type(byTestId("explorer-search-extensions"), ".tsx, ts");
    expect(text(byTestId("explorer-search-scope"))).toContain("src");
    type(byTestId("explorer-search-input"), "TODO");
    await wait(350);
    await flush();
    expect(search.mock.calls.at(-1)![1]).toMatchObject({ mode: "content", caseSensitive: true, directory: "src", extensions: ["tsx", "ts"] });
    const results = qa('[data-testid="explorer-search-result"]');
    expect(results.map((element) => `${element.dataset.path ?? ""}:${element.dataset.line ?? ""}`)).toEqual(["src/App.tsx:4"]);
    click(results[0]!);
    await settle();
    const view = await editorView();
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(4);
    // Search preferences are remembered with the project.
    await wait(200);
    expect(JSON.parse(window.localStorage.getItem(explorerStateKey("project-1")) ?? "{}").search).toMatchObject({ mode: "content", caseSensitive: true, extensions: ".tsx, ts" });
  });

  it("cancels an obsolete search and ignores its late answer", async () => {
    const { service } = setup(TREE);
    await settle();
    const signals: AbortSignal[] = [];
    const resolvers: ((outcome: SearchOutcome) => void)[] = [];
    vi.spyOn(service, "search").mockImplementation((_query, options) => {
      signals.push(options!.signal!);
      return new Promise((resolve) => resolvers.push(resolve));
    });
    click(byTestId("explorer-search-toggle"));
    type(byTestId("explorer-search-input"), "first");
    await wait(300);
    expect(q('[data-testid="explorer-search-busy"]')).not.toBeNull();
    type(byTestId("explorer-search-input"), "second");
    expect(signals[0]!.aborted).toBe(true);
    await wait(300);
    act(() => resolvers[1]!({ results: [{ path: "second.ts" }], complete: true, engine: "listing" }));
    await flush();
    act(() => resolvers[0]!({ results: [{ path: "first.ts" }], complete: true, engine: "listing" }));
    await flush();
    expect(qa('[data-testid="explorer-search-result"]').map((element) => element.dataset.path)).toEqual(["second.ts"]);
  });

  it("says when a search is incomplete, and reports failures and invalid regexes", async () => {
    const { service } = setup(TREE);
    await settle();
    const search = vi.spyOn(service, "search").mockResolvedValueOnce({ results: [{ path: "a.ts" }], complete: false, note: "result limit reached", engine: "rg" });
    click(byTestId("explorer-search-toggle"));
    type(byTestId("explorer-search-input"), "a");
    await wait(300);
    await flush();
    expect(text(byTestId("explorer-search-incomplete"))).toContain("result limit reached");
    expect(byTestId("explorer-search-results").dataset.complete).toBe("false");
    search.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "TIMEOUT" }));
    type(byTestId("explorer-search-input"), "ab");
    await wait(300);
    await flush();
    expect(text(byTestId("explorer-search-error"))).toContain("did not answer in time");
    click(byTestId("explorer-search-regex"));
    type(byTestId("explorer-search-input"), "(");
    expect(text(byTestId("explorer-search-invalid"))).toContain("not a valid regular expression");
    key(byTestId("explorer-search-input"), "Escape");
    expect(q('[data-testid="explorer-search"]')).toBeNull();
  });
});

describe("Explorer changes view", () => {
  it("lists observed and agent changes with honest attribution, filters them, and opens one", async () => {
    const { service } = setup(TREE, { initialView: "changes" });
    await settle();
    expect(text(byTestId("explorer-changes-empty"))).toContain("No changes yet");
    service.external({ write: { "notes.txt": "terminal" } });
    await act(async () => {
      await service.reconcile();
    });
    act(() => service.noteAgentChange({ type: "file.updated", path: "src/App.tsx" }));
    await settle();
    const changes = qa('[data-testid="explorer-change"]');
    expect(changes.map((element) => `${element.dataset.kind ?? ""}:${element.dataset.origin ?? ""}`)).toEqual(["modified:agent", "created:observed"]);
    expect(text(changes[0]!)).toContain("by the agent");
    expect(text(changes[1]!)).toContain("changed (source unknown)");
    type(byTestId("explorer-changes-origin"), "observed");
    expect(qa('[data-testid="explorer-change"]')).toHaveLength(1);
    type(byTestId("explorer-changes-origin"), "all");
    type(byTestId("explorer-changes-kind"), "deleted");
    expect(text(byTestId("explorer-changes-empty"))).toContain("No change matches");
    type(byTestId("explorer-changes-kind"), "all");
    type(byTestId("explorer-changes-text"), "notes");
    expect(qa('[data-testid="explorer-change"]')).toHaveLength(1);
    click(q('[data-testid="explorer-change"] button'));
    await settle();
    expect(byTestId("workspace-explorer").dataset.view).toBe("files");
    expect(tabPaths()).toEqual(["notes.txt"]);
  });

  it("diffs a modified file against the version the Explorer had read", async () => {
    const { service } = setup(TREE);
    await settle();
    await openByClick("README.md");
    service.external({ write: { "README.md": "# Readme\nDONE list\n" } });
    await act(async () => {
      await service.reconcile();
    });
    await settle();
    click(byTestId("explorer-view-changes"));
    click(byTestId("explorer-change-diff"));
    await settle();
    const diff = byTestId("explorer-change-diffview");
    expect(qa('[data-diff="removed"]', ).map((element) => element.textContent)).toEqual([expect.stringContaining("TODO list")]);
    expect(text(diff)).toContain("DONE list");
  });

  it("lists unsaved editor files separately from workspace changes", async () => {
    setup(TREE);
    await settle();
    await openByClick("README.md");
    await typeInEditor("draft\n");
    click(byTestId("explorer-view-changes"));
    expect(text(byTestId("explorer-changes-unsaved"))).toContain("README.md");
    expect(text(byTestId("explorer-view-changes"))).toContain("1");
    expect(q('[data-testid="explorer-change"]')).toBeNull();
  });
});

describe("Explorer intents", () => {
  it("opens a file at a line on openFile and reveals a folder on revealDirectory", async () => {
    const { intents } = setup(TREE);
    await settle();
    act(() => intents.dispatch({ type: "openFile", path: "src/lib/util.ts", line: 1 }));
    await settle();
    expect(tabPaths()).toEqual(["src/lib/util.ts"]);
    expect(row("src/lib").getAttribute("aria-expanded")).toBe("true");
    expect(byTestId("workspace-explorer").dataset.mobileStage).toBe("editor");
    act(() => intents.dispatch({ type: "revealDirectory", path: "src" }));
    await settle();
    expect(row("src").getAttribute("aria-selected")).toBe("true");
    expect(byTestId("workspace-explorer").dataset.mobileStage).toBe("list");
  });

  it("Add to Composer and Ask AI from the open file", async () => {
    const { dispatched } = setup(TREE);
    await settle();
    await openByClick("README.md");
    click(byTestId("explorer-doc-attach"));
    click(byTestId("explorer-doc-ask"));
    expect(dispatched.filter((intent) => intent.type !== "openFile")).toEqual([
      { type: "attach", items: [{ path: "README.md", kind: "file" }] },
      { type: "attach", items: [{ path: "README.md", kind: "file" }] },
      { type: "focusComposer" },
    ]);
  });
});

describe("Explorer layout", () => {
  it("switches mobile stages: list → editor on open, back to the list", async () => {
    setup(TREE);
    await settle();
    const explorer = byTestId("workspace-explorer");
    expect(explorer.dataset.mobileStage).toBe("list");
    expect(byTestId("explorer-editor-column").className).toContain("@max-3xl/explorer:hidden");
    await openByClick("README.md");
    expect(explorer.dataset.mobileStage).toBe("editor");
    expect(byTestId("explorer-list-pane").className).toContain("@max-3xl/explorer:hidden");
    expect(byTestId("explorer-editor-column").className).not.toContain("@max-3xl/explorer:hidden");
    click(byTestId("explorer-back"));
    expect(explorer.dataset.mobileStage).toBe("list");
    // Closing the last tab returns to the list too.
    await openByClick("README.md");
    click(byTestId("explorer-tab-close"));
    await flush();
    expect(explorer.dataset.mobileStage).toBe("list");
  });

  it("resizes the tree with the keyboard and remembers the width per user", async () => {
    setup(TREE);
    await settle();
    const handle = byTestId("explorer-resize");
    expect(handle.getAttribute("aria-valuenow")).toBe("260");
    key(handle, "ArrowRight");
    key(handle, "ArrowRight");
    expect(handle.getAttribute("aria-valuenow")).toBe("292");
    key(handle, "End");
    expect(handle.getAttribute("aria-valuenow")).toBe("640");
    expect(JSON.parse(window.localStorage.getItem(EXPLORER_LAYOUT_KEY) ?? "{}")).toEqual({ treeWidth: 640 });
    expect(byTestId("workspace-explorer").style.getPropertyValue("--explorer-tree-width")).toBe("640px");
  });

  it("resizes the tree by dragging", async () => {
    setup(TREE);
    await settle();
    const explorer = byTestId("workspace-explorer");
    explorer.getBoundingClientRect = () => ({ left: 100, top: 0, width: 1000, height: 600, right: 1100, bottom: 600, x: 100, y: 0, toJSON: () => ({}) }) as DOMRect;
    act(() => {
      byTestId("explorer-resize").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 360 }));
    });
    act(() => {
      window.dispatchEvent(Object.assign(new MouseEvent("pointermove", { clientX: 400 })));
      window.dispatchEvent(new MouseEvent("pointerup"));
    });
    expect(byTestId("explorer-resize").getAttribute("aria-valuenow")).toBe("300");
    expect(JSON.parse(window.localStorage.getItem(EXPLORER_LAYOUT_KEY) ?? "{}")).toEqual({ treeWidth: 300 });
  });

  it("persists expansion and selection per project, and remounts on a new storageKey", async () => {
    const { render } = setup(TREE);
    await settle();
    click(row("src"));
    await settle();
    await wait(200);
    expect(JSON.parse(window.localStorage.getItem(explorerStateKey("project-1")) ?? "{}")).toMatchObject({ expanded: ["src"], selectedDirectory: "src" });
    render({ storageKey: "project-2" });
    await settle();
    expect(rowPaths()).toEqual(["src", "README.md"]);
    expect(row("src").getAttribute("aria-expanded")).toBe("false");
  });

  it("opens CodeMirror's find and replace panel and toggles word wrap", async () => {
    setup(TREE);
    await settle();
    await openByClick("README.md");
    click(byTestId("explorer-find"));
    await flush();
    expect(q(".cm-search")).not.toBeNull();
    expect(q('.cm-search [name="replace"]')).not.toBeNull();
    expect(byTestId("explorer-wrap").getAttribute("aria-pressed")).toBe("true");
    expect(q(".cm-lineWrapping")).not.toBeNull();
    click(byTestId("explorer-wrap"));
    await flush();
    expect(byTestId("explorer-wrap").getAttribute("aria-pressed")).toBe("false");
    expect(q(".cm-lineWrapping")).toBeNull();
  });

  it("warns before unloading the page while a tab is dirty", async () => {
    setup(TREE);
    await settle();
    await openByClick("README.md");
    await typeInEditor("dirty\n");
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe("Explorer under StrictMode", () => {
  it("still lists, opens and reloads after the double effect run", async () => {
    const service = createMemoryWorkspace(TREE);
    mount(
      <StrictMode>
        <WorkspaceExplorer service={service} storageKey="strict" />
      </StrictMode>,
    );
    await settle();
    expect(rowPaths()).toEqual(["src", "README.md"]);
    await openByClick("README.md");
    expect((await editorView()).state.doc.toString()).toContain("# Readme");
    service.external({ write: { "README.md": "changed\n" } });
    act(() => service.noteAgentChange({ type: "file.updated", path: "README.md" }));
    await settle();
    await waitFor(async () => (await editorView()).state.doc.toString() === "changed\n");
    expect((await editorView()).state.doc.toString()).toBe("changed\n");
  });
});
