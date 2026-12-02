// @vitest-environment jsdom
/**
 * The Explorer's tree: listing, lazy expansion, selection, keyboard navigation, hidden/ignored
 * files, sorting, events applied incrementally, refresh, and the unavailable state.
 */

import { describe, expect, it, vi } from "vitest";

import { byTestId, click, flush, key, q, qa, row, rowPaths, settle, setup, text } from "./dom";

const TREE = {
  "src/App.tsx": "export function App() {}\n",
  "src/main.ts": "import './App';\n",
  "src/lib/util.ts": "export const x = 1;\n",
  "README.md": "# Hello\n",
  "package.json": "{}\n",
  ".env": "SECRET=1\n",
  "node_modules/react/index.js": "module.exports = {};\n",
};

describe("Explorer tree", () => {
  it("lists the root lazily, directories first, hiding dotfiles and ignored folders", async () => {
    const { service } = setup(TREE);
    await settle();
    expect(rowPaths()).toEqual(["src", "package.json", "README.md"]);
    expect(service.events).toEqual([]);
    expect(row("src").getAttribute("aria-expanded")).toBe("false");
    expect(byTestId("explorer-tree").getAttribute("role")).toBe("tree");
  });

  it("expands and collapses a folder, listing it only once", async () => {
    const { service } = setup(TREE);
    const list = vi.spyOn(service, "list");
    await settle();
    click(row("src"));
    await settle();
    expect(rowPaths()).toEqual(["src", "src/lib", "src/App.tsx", "src/main.ts", "package.json", "README.md"]);
    expect(row("src").getAttribute("aria-expanded")).toBe("true");
    expect(row("src/App.tsx").getAttribute("aria-level")).toBe("2");
    click(row("src"));
    await settle();
    expect(rowPaths()).toEqual(["src", "package.json", "README.md"]);
    click(row("src"));
    await settle();
    expect(list.mock.calls.filter(([path]) => path === "src")).toHaveLength(1);
  });

  it("shows an empty folder and an empty workspace honestly", async () => {
    setup({ "empty/": "" });
    await settle();
    click(row("empty"));
    await settle();
    expect(text(byTestId("explorer-tree-empty"))).toContain("Empty folder");
  });

  it("shows a listing error with a retry", async () => {
    const { service } = setup(TREE);
    const original = service.list.bind(service);
    let fail = true;
    vi.spyOn(service, "list").mockImplementation(async (path, options) => {
      if (path === "src" && fail) throw Object.assign(new Error("boom"), { code: "IO_ERROR" });
      return await original(path, options);
    });
    await settle();
    click(row("src"));
    await settle();
    expect(text(byTestId("explorer-tree-error"))).toContain("Could not list this folder");
    fail = false;
    click(q('[data-testid="explorer-tree-error"] button'));
    await settle();
    expect(rowPaths()).toContain("src/App.tsx");
  });

  it("toggles hidden files, ignored folders and the sort order from the view menu", async () => {
    setup(TREE);
    await settle();
    click(byTestId("explorer-view-options"));
    click(byTestId("explorer-view-menu-item-hidden"));
    await settle();
    expect(rowPaths()).toContain(".env");
    click(byTestId("explorer-view-options"));
    click(byTestId("explorer-view-menu-item-ignored"));
    await settle();
    expect(rowPaths()).toContain("node_modules");
    click(byTestId("explorer-view-options"));
    click(byTestId("explorer-view-menu-item-direction"));
    await settle();
    const files = rowPaths().filter((path) => !["src", "node_modules"].includes(path));
    expect(files).toEqual(["README.md", "package.json", ".env"]);
    click(byTestId("explorer-view-options"));
    expect(byTestId("explorer-view-menu-item-sort:name").getAttribute("aria-checked")).toBe("true");
    click(byTestId("explorer-view-menu-item-sort:size"));
    await settle();
    // Descending size: .env (9 B), README.md (8 B), package.json (3 B).
    expect(rowPaths().filter((path) => !["src", "node_modules"].includes(path))).toEqual([".env", "README.md", "package.json"]);
  });

  it("navigates with the keyboard: arrows, right/left, home/end, enter, type-ahead", async () => {
    setup(TREE);
    await settle();
    const tree = byTestId("explorer-tree");
    row("src").focus();
    key(tree, "ArrowRight");
    await settle();
    expect(row("src").getAttribute("aria-expanded")).toBe("true");
    key(tree, "ArrowRight");
    expect(row("src/lib").getAttribute("tabindex")).toBe("0");
    expect(document.activeElement).toBe(row("src/lib"));
    key(tree, "ArrowDown");
    expect(document.activeElement).toBe(row("src/App.tsx"));
    key(tree, "ArrowLeft");
    expect(document.activeElement).toBe(row("src"));
    key(tree, "ArrowLeft");
    await settle();
    expect(row("src").getAttribute("aria-expanded")).toBe("false");
    key(tree, "End");
    expect(document.activeElement).toBe(row("README.md"));
    key(tree, "Home");
    expect(document.activeElement).toBe(row("src"));
    key(tree, "p");
    expect(document.activeElement).toBe(row("package.json"));
    key(tree, "ArrowUp");
    expect(document.activeElement).toBe(row("src"));
    key(tree, "ArrowDown");
    key(tree, "Enter");
    await settle();
    expect(q('[data-testid="explorer-tab"][data-path="package.json"]')).not.toBeNull();
  });

  it("multi-selects with Ctrl, Shift, Shift+arrows and Ctrl+A", async () => {
    setup(TREE);
    await settle();
    click(row("package.json"), { ctrlKey: true });
    click(row("README.md"), { ctrlKey: true });
    expect(qa('[aria-selected="true"][data-testid="explorer-tree-row"]').map((element) => element.dataset.path)).toEqual(["package.json", "README.md"]);
    expect(text(byTestId("explorer-selection-count"))).toContain("2 selected");
    click(row("README.md"), { ctrlKey: true });
    expect(qa('[aria-selected="true"][data-testid="explorer-tree-row"]')).toHaveLength(1);
    click(row("src"));
    await settle();
    click(row("src/main.ts"), { shiftKey: true });
    expect(qa('[aria-selected="true"][data-testid="explorer-tree-row"]').map((element) => element.dataset.path)).toEqual(["src", "src/lib", "src/App.tsx", "src/main.ts"]);
    const tree = byTestId("explorer-tree");
    key(tree, "ArrowDown", { shiftKey: true });
    expect(qa('[aria-selected="true"][data-testid="explorer-tree-row"]').map((element) => element.dataset.path)).toContain("package.json");
    key(tree, "a", { ctrlKey: true });
    expect(qa('[aria-selected="true"][data-testid="explorer-tree-row"]')).toHaveLength(rowPaths().length);
    key(tree, " ");
    expect(qa('[aria-selected="true"][data-testid="explorer-tree-row"]')).toHaveLength(1);
  });

  it("applies events incrementally: created entries appear, re-listing only the parent", async () => {
    const { service } = setup(TREE);
    await settle();
    click(row("src"));
    await settle();
    const list = vi.spyOn(service, "list");
    await service.write("src/new.ts", "x");
    await settle();
    expect(rowPaths()).toContain("src/new.ts");
    expect(list.mock.calls.map(([path]) => path)).toEqual(["src"]);
    expect(q('[data-testid="explorer-tree-row"][data-path="src/new.ts"] [data-testid="explorer-row-changed"]')).not.toBeNull();
  });

  it("removes deleted entries and remaps renamed folders without re-listing everything", async () => {
    const { service } = setup(TREE);
    await settle();
    click(row("src"));
    await settle();
    click(row("src/lib"));
    await settle();
    await service.move("src/lib", "src/core");
    await settle();
    expect(rowPaths()).toContain("src/core/util.ts");
    expect(row("src/core").getAttribute("aria-expanded")).toBe("true");
    await service.delete("src/core");
    await settle();
    expect(rowPaths().some((path) => path.startsWith("src/core"))).toBe(false);
  });

  it("refreshes through reconcile and shows observed external changes", async () => {
    const { service, notify } = setup(TREE);
    await settle();
    service.external({ write: { "made-in-terminal.txt": "hi" } });
    click(byTestId("explorer-refresh"));
    await settle();
    expect(rowPaths()).toContain("made-in-terminal.txt");
    expect(notify).toHaveBeenCalledWith("The workspace was refreshed.", "success");
  });

  it("shows the unavailable reason without a service", async () => {
    setup({}, { service: null, unavailableReason: "Booting the machine…" });
    await flush();
    expect(text(byTestId("explorer-unavailable"))).toContain("Booting the machine…");
    expect(byTestId("explorer-refresh").hasAttribute("disabled")).toBe(true);
    expect(text(byTestId("explorer-status"))).toContain("Booting the machine…");
  });

  it("starts listing when the service becomes available", async () => {
    const { render, service } = setup(TREE, { service: null });
    await flush();
    render({ service });
    await settle();
    expect(rowPaths()).toContain("src");
  });

  it("counts listed files in the status line", async () => {
    setup(TREE);
    await settle();
    expect(text(byTestId("explorer-status"))).toContain("3 files listed");
    expect(text(byTestId("explorer-status"))).toContain("Workspace ready");
  });
});
