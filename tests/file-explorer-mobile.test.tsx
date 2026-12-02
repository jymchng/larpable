// @vitest-environment jsdom
/** Focused mobile-facing file explorer interaction and layout contracts. */
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileExplorer, FileViewer } from "../src/ui/file-explorer";
import type { FileTreeNode } from "../src/ui/files-tree";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tree: FileTreeNode[] = [
  { name: "src", path: "src", kind: "directory", children: [
    { name: "App.tsx", path: "src/App.tsx", kind: "file" },
    { name: "main.ts", path: "src/main.ts", kind: "file" },
  ] },
  { name: "README.md", path: "README.md", kind: "file" },
];
let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});
function mount(element: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(element));
}
function explorer(selectedPath: string | null, onSelect = vi.fn()): React.ReactNode {
  return <FileExplorer tree={tree} changedPaths={new Set()} selectedPath={selectedPath} onSelect={onSelect} viewer={<FileViewer path={selectedPath} text={selectedPath ? "selected file contents" : null} note={null} />} />;
}

describe("mobile file explorer", () => {
  it("styles CodeMirror surfaces and gutters from the active theme palette", () => {
    const css = readFileSync("src/ui/globals.css", "utf8");
    expect(css).toMatch(/\.cm-editor[\s\S]*?background-color:\s*var\(--background\)/);
    expect(css).toMatch(/\.cm-editor[\s\S]*?color:\s*var\(--foreground\)/);
    expect(css).toContain(".cm-editor .cm-gutters");
    expect(css).toContain("var(--muted-foreground)");
  });

  it("shows the empty viewer until a file is selected, then shows that file", () => {
    mount(explorer(null));
    expect(container!.querySelector('[data-testid="file-viewer-empty"]')).not.toBeNull();
    act(() => root!.render(explorer("src/App.tsx")));
    expect(container!.querySelector('[data-testid="file-viewer-empty"]')).toBeNull();
    expect(container!.querySelector('[data-testid="file-viewer"] [title="src/App.tsx"]')).not.toBeNull();
    const breadcrumbs = container!.querySelector<HTMLElement>('[data-testid="file-breadcrumbs"]');
    expect(breadcrumbs?.getAttribute("aria-label")).toBe("File path");
    expect(breadcrumbs?.className).toContain("overflow-x-auto");
    expect(container!.textContent).toContain("selected file contents");
    const toolbar = container!.querySelector<HTMLElement>('[data-testid="file-viewer"] .flex.max-w-full.flex-wrap.items-center.justify-end');
    expect(toolbar?.className).toContain("gap-2");
    const toolbarButton = toolbar?.querySelector("button");
    expect(toolbarButton?.className).toContain("min-h-11");
    expect(toolbarButton?.className).toContain("focus-visible:ring");
    const explorerToolbar = container!.querySelector<HTMLElement>('[data-testid="file-explorer-toolbar"]');
    expect(explorerToolbar?.className).toContain("max-[1023px]:hidden");
    expect(container!.querySelector('[data-testid="file-viewer-back"]')?.textContent).toContain("All files");
    expect(container!.querySelector('[data-testid="file-viewer"] [aria-label="Disable line wrapping"]')).not.toBeNull();
  });

  it("keeps file viewer toolbar controls accessible and preserves their actions", () => {
    const onDownload = vi.fn();
    mount(<FileViewer path="src/App.tsx" text="contents" note={null} onDownload={onDownload} />);

    const wrapping = container!.querySelector<HTMLButtonElement>('[aria-label="Disable line wrapping"]');
    const copy = container!.querySelector<HTMLButtonElement>('[aria-label="Copy the file\'s contents"]');
    const download = container!.querySelector<HTMLButtonElement>('[aria-label="Download file"]');
    expect(wrapping).not.toBeNull();
    expect(copy).not.toBeNull();
    expect(download).not.toBeNull();

    act(() => wrapping!.click());
    expect(container!.querySelector('[aria-label="Enable line wrapping"]')).not.toBeNull();
    act(() => download!.click());
    expect(onDownload).toHaveBeenCalledOnce();
    expect(onDownload).toHaveBeenCalledWith("src/App.tsx");
  });

  it("copies file contents through the clipboard and announces success", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    mount(<FileViewer path="src/App.tsx" text="clipboard payload" note={null} />);
    const copy = container!.querySelector<HTMLButtonElement>('[data-testid="file-viewer-copy"]')!;
    await act(async () => { copy.click(); await Promise.resolve(); });
    expect(writeText).toHaveBeenCalledWith("clipboard payload");
    expect(container!.querySelector('[aria-label="Copied"]')).not.toBeNull();
  });

  it("switches Markdown between source and rendered preview", () => {
    mount(<FileViewer path="README.md" text="# Preview title" note={null} />);
    act(() => container!.querySelector<HTMLButtonElement>('[aria-label="Preview Markdown"]')!.click());
    expect(container!.querySelector('[data-testid="markdown-preview"]')?.textContent).toBe("Preview title");
    expect(container!.querySelector('[aria-label="Show Markdown source"]')).not.toBeNull();
    act(() => container!.querySelector<HTMLButtonElement>('[aria-label="Show Markdown source"]')!.click());
    expect(container!.querySelector('[data-testid="markdown-preview"]')).toBeNull();
    expect(container!.querySelector('[aria-label="Preview Markdown"]')).not.toBeNull();
  });

  it("switches JSON source/tree and supports collapsing nested values", () => {
    mount(<FileViewer path="data.json" text={'{"user":{"name":"Ada"}}'} note={null} />);
    act(() => container!.querySelector<HTMLButtonElement>('[aria-label="Show JSON tree"]')!.click());
    const tree = container!.querySelector<HTMLElement>('[data-testid="json-tree"]')!;
    const details = tree.querySelector<HTMLDetailsElement>("details")!;
    expect(details.open).toBe(true);
    expect(tree.textContent).toContain('"Ada"');
    act(() => { details.open = false; details.dispatchEvent(new Event("toggle", { bubbles: true })); });
    expect(details.open).toBe(false);
    act(() => container!.querySelector<HTMLButtonElement>('[aria-label="Show JSON source"]')!.click());
    expect(container!.querySelector('[data-testid="json-tree"]')).toBeNull();
  });

  it("previews images and formats viewer metadata", () => {
    mount(<FileViewer path="assets/photo.png" text={null} note={null} imageUrl="blob:photo" sizeBytes={1536} />);
    const image = container!.querySelector<HTMLImageElement>('[data-testid="file-viewer-image"]')!;
    expect(image.getAttribute("src")).toBe("blob:photo");
    expect(image.getAttribute("alt")).toBe("Preview of assets/photo.png");
    expect(container!.textContent).toContain("Plain text · 1.5 KB · assets/photo.png");
  });

  it("selects the activated file and marks only it selected in the tree", () => {
    const onSelect = vi.fn();
    mount(explorer(null, onSelect));
    const file = container!.querySelector<HTMLButtonElement>('[data-testid="file-tree-file"][data-path="src/App.tsx"]')!;
    act(() => file.click());
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onSelect).toHaveBeenCalledWith("src/App.tsx");
    act(() => root!.render(explorer("src/App.tsx", onSelect)));
    expect(container!.querySelector('[data-path="src/App.tsx"][aria-selected="true"]')).not.toBeNull();
    expect(container!.querySelector('[data-path="src/main.ts"][aria-selected="true"]')).toBeNull();
  });

  it("keeps the explorer and tree constrained for narrow layouts", () => {
    mount(explorer(null));
    const explorerNode = container!.querySelector<HTMLElement>('[data-testid="file-explorer"]')!;
    const treeNode = container!.querySelector<HTMLElement>('[data-testid="file-tree"]')!;
    expect(explorerNode.className).toContain("min-h-0");
    expect(treeNode.className).toContain("overflow-y-auto");
    expect(treeNode.className).not.toContain("overflow-x-auto");
    expect(container!.querySelector('[data-testid="file-tree-file"] span.truncate')).not.toBeNull();
  });

  it("uses a held touch on a directory to expose its existing context actions", () => {
    vi.useFakeTimers();
    const onDelete = vi.fn();
    mount(<FileExplorer tree={tree} changedPaths={new Set()} selectedPath={null} onSelect={vi.fn()} onDelete={onDelete} viewer={null} />);
    const directory = container!.querySelector<HTMLButtonElement>('[data-testid="file-tree-dir"][data-path="src"]')!;
    const pointerDown = new Event("pointerdown", { bubbles: true });
    Object.defineProperty(pointerDown, "pointerType", { value: "touch" });
    act(() => directory.dispatchEvent(pointerDown));
    act(() => vi.advanceTimersByTime(549));
    expect(container!.querySelector('[aria-label="Delete selected"]')).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    const deleteButton = container!.querySelector<HTMLButtonElement>('[aria-label="Delete selected"]');
    expect(deleteButton).not.toBeNull();
    expect(deleteButton!.className).toContain("min-h-11");
    vi.useRealTimers();
  });

  it("uses a held touch on a file to open and use its accessible context menu", () => {
    vi.useFakeTimers();
    const onSelect = vi.fn();
    const onDuplicate = vi.fn();
    mount(<FileExplorer tree={tree} changedPaths={new Set()} selectedPath={null} onSelect={onSelect} onDuplicate={onDuplicate} viewer={null} />);
    const file = container!.querySelector<HTMLButtonElement>('[data-testid="file-tree-file"][data-path="src/App.tsx"]')!;
    const pointerDown = new Event("pointerdown", { bubbles: true });
    Object.defineProperty(pointerDown, "pointerType", { value: "touch" });
    act(() => file.dispatchEvent(pointerDown));
    act(() => vi.advanceTimersByTime(600));
    expect(container!.querySelector('[data-testid="file-context-menu"]')).not.toBeNull();
    expect(onSelect).toHaveBeenCalledWith("src/App.tsx");
    act(() => file.click());
    expect(onSelect).toHaveBeenCalledOnce();
    act(() => container!.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
    expect(onDuplicate).toHaveBeenCalledWith("src/App.tsx");
    vi.useRealTimers();
  });

  it("keeps an ordinary touch tap on a file as selection without opening the menu", () => {
    vi.useFakeTimers();
    const onSelect = vi.fn();
    mount(<FileExplorer tree={tree} changedPaths={new Set()} selectedPath={null} onSelect={onSelect} viewer={null} />);
    const file = container!.querySelector<HTMLButtonElement>('[data-testid="file-tree-file"][data-path="src/App.tsx"]')!;
    const pointerDown = new Event("pointerdown", { bubbles: true });
    Object.defineProperty(pointerDown, "pointerType", { value: "touch" });
    act(() => file.dispatchEvent(pointerDown));
    act(() => file.dispatchEvent(new Event("pointerup", { bubbles: true })));
    act(() => file.click());
    act(() => vi.advanceTimersByTime(600));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onSelect).toHaveBeenCalledWith("src/App.tsx");
    expect(container!.querySelector('[data-testid="file-context-menu"]')).toBeNull();
    vi.useRealTimers();
  });

  it("keeps a short touch on a directory as expand/collapse, not a context action", () => {
    vi.useFakeTimers();
    mount(<FileExplorer tree={tree} changedPaths={new Set()} selectedPath={null} onSelect={vi.fn()} onDelete={vi.fn()} viewer={null} />);
    const directory = container!.querySelector<HTMLButtonElement>('[data-testid="file-tree-dir"][data-path="src"]')!;
    expect(directory.getAttribute("aria-expanded")).toBe("true");
    const pointerDown = new Event("pointerdown", { bubbles: true });
    Object.defineProperty(pointerDown, "pointerType", { value: "touch" });
    act(() => directory.dispatchEvent(pointerDown));
    act(() => directory.dispatchEvent(new Event("pointerup", { bubbles: true })));
    act(() => directory.click());
    act(() => vi.advanceTimersByTime(600));
    expect(container!.querySelector('[data-path="src"][aria-expanded="false"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="file-context-menu"]')).toBeNull();
    vi.useRealTimers();
  });

  it("cancels a touch long-press when the pointer moves away", () => {
    vi.useFakeTimers();
    mount(<FileExplorer tree={tree} changedPaths={new Set()} selectedPath={null} onSelect={vi.fn()} onDelete={vi.fn()} viewer={null} />);
    const file = container!.querySelector<HTMLButtonElement>('[data-testid="file-tree-file"][data-path="src/App.tsx"]')!;
    const pointerDown = new Event("pointerdown", { bubbles: true });
    Object.defineProperty(pointerDown, "pointerType", { value: "touch" });
    act(() => file.dispatchEvent(pointerDown));
    act(() => file.dispatchEvent(new Event("pointermove", { bubbles: true })));
    act(() => vi.advanceTimersByTime(600));
    expect(container!.querySelector('[data-testid="file-context-menu"]')).toBeNull();
    vi.useRealTimers();
  });

  it("cancels a touch long-press when the pointer is released early", () => {
    vi.useFakeTimers();
    const onDelete = vi.fn();
    mount(<FileExplorer tree={tree} changedPaths={new Set()} selectedPath={null} onSelect={vi.fn()} onDelete={onDelete} viewer={null} />);
    const directory = container!.querySelector<HTMLButtonElement>('[data-testid="file-tree-dir"][data-path="src"]')!;
    const pointerDown = new Event("pointerdown", { bubbles: true });
    Object.defineProperty(pointerDown, "pointerType", { value: "touch" });
    act(() => directory.dispatchEvent(pointerDown));
    act(() => directory.dispatchEvent(new Event("pointerup", { bubbles: true })));
    act(() => vi.advanceTimersByTime(600));
    expect(container!.querySelector('[aria-label="Delete selected"]')).toBeNull();
    vi.useRealTimers();
  });

  it("provides a mobile return-to-tree control when a file is selected", () => {
    const onBackToTree = vi.fn();
    mount(<FileExplorer tree={tree} changedPaths={new Set()} selectedPath="src/App.tsx" onSelect={vi.fn()} onBackToTree={onBackToTree} viewer={<FileViewer path="src/App.tsx" text="contents" note={null} />} />);
    const backControl = container!.querySelector<HTMLButtonElement>('[data-testid="file-viewer-back"]');
    expect(backControl).not.toBeNull();
    expect(backControl!.textContent).toContain("All files");
    expect(backControl!.className).toContain("lg:hidden");
    act(() => backControl!.click());
    expect(onBackToTree).toHaveBeenCalledOnce();
  });
});
