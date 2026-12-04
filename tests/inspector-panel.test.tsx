// @vitest-environment jsdom
/**
 * The inspector's shell and its two developer views: tabs switch, the file tree renders
 * the guest listing's shape, the change explorer reads only tool records. The Environment
 * and Diagnostics tabs are gone — machine health has one canonical destination (System
 * Status), so the inspector renders project facts only.
 */

import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { ChangeExplorer, deriveChanges } from "../src/ui/change-explorer";
import { FileExplorer, FileViewer } from "../src/ui/file-explorer";
import { buildFileTree, type FlatEntry } from "../src/ui/files-tree";
import { InspectorPanel, INSPECTOR_TABS } from "../src/ui/inspector-panel";
import type { ChatToolEntry } from "../src/ui/chat";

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

function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
}

function tool(id: string, name: string, summary: string, status: "ok" | "failed" = "ok"): ChatToolEntry {
  return {
    kind: "tool",
    id,
    name,
    label: "Working",
    summary,
    parallel: false,
    status,
    error: null,
    durationMs: 10,
    output: "",
    result: null,
    truncated: false,
  };
}

describe("InspectorPanel", () => {
  const bodies = {
    files: <p>files-body</p>,
    changes: <p>changes-body</p>,
    console: <p>console-body</p>,
  };

  it("renders one tab per view, showing the active body and keeping the other mounted but hidden", () => {
    const html = renderToStaticMarkup(<InspectorPanel tab="files" onTabChange={() => undefined} bodies={bodies} />);
    // Three tabs, not four: environment and diagnostics moved to System Status, and the
    // removal is the point of the consolidation, not a regression. `console` joined after
    // that consolidation: it is the preview's own console, so it belongs beside the files
    // whose lines it links to rather than in System Status.
    // PRD 09 §14 adds "agents". Appended, not inserted: the three PRD 06/07 tabs keep their order so a user's
    // habit of clicking the third tab does not land somewhere else.
    expect(INSPECTOR_TABS.map((tab) => tab.kind)).toEqual(["files", "changes", "console", "agents"]);
    // PRD 06: switching tabs must not unmount the Explorer (open tabs, unsaved edits).
    expect(html).toMatch(/<div class="min-h-0 flex-1 flex-col flex">[^]*files-body/);
    expect(html).toMatch(/<div class="min-h-0 flex-1 flex-col hidden">[^]*changes-body/);
    expect(html).toMatch(/role="tablist"/);
  });

  it("switches tabs and has no inspector-close icon", () => {
    const events: string[] = [];
    mount(
      <InspectorPanel
        tab="files"
        onTabChange={(tab) => events.push(tab)}
        bodies={bodies}
      />,
    );
    act(() => {
      (container!.querySelector('[data-testid="inspector-tab-changes"]') as HTMLButtonElement).click();
    });
    expect(events).toEqual(["changes"]);
    expect(container!.querySelector('[data-testid="inspector-close"]')).toBeNull();
  });
});

describe("FileExplorer", () => {
  const entries: FlatEntry[] = [
    { path: "package.json", kind: "file", size: 300 },
    { path: "src", kind: "directory", size: 0 },
    { path: "src/App.tsx", kind: "file", size: 120 },
  ];

  it("renders the tree from the listing and marks changed files", () => {
    const html = renderToStaticMarkup(
      <FileExplorer
        tree={buildFileTree(entries)}
        changedPaths={new Set(["src/App.tsx"])}
        selectedPath={null}
        onSelect={() => undefined}
        viewer={<FileViewer path={null} text={null} note={null} />}
      />,
    );
    expect(html).toContain('data-testid="file-tree"');
    expect(html).toContain("App.tsx");
    expect(html).toContain("package.json");
    expect(html).toContain('data-testid="file-changed-dot"');
    expect(html).toContain('data-testid="file-viewer-empty"');
  });

  it("says what an empty workspace means instead of rendering nothing", () => {
    const html = renderToStaticMarkup(
      <FileExplorer tree={[]} changedPaths={new Set()} selectedPath={null} onSelect={() => undefined} viewer={null} />,
    );
    expect(html).toContain("The workspace is empty.");
  });

  it("selects a file on press", () => {
    const selected: string[] = [];
    mount(
      <FileExplorer
        tree={buildFileTree(entries)}
        changedPaths={new Set()}
        selectedPath={null}
        onSelect={(path) => selected.push(path)}
        viewer={null}
      />,
    );
    act(() => {
      (container!.querySelector('[data-testid="file-tree-file"][data-path="src/App.tsx"]') as HTMLButtonElement).click();
    });
    expect(selected).toEqual(["src/App.tsx"]);
  });

  it("opens and closes a directory on press", () => {
    mount(
      <FileExplorer
        tree={buildFileTree(entries)}
        changedPaths={new Set()}
        selectedPath={null}
        onSelect={() => undefined}
        viewer={null}
      />,
    );
    const dir = () => container!.querySelector('[data-testid="file-tree-dir"][data-path="src"]') as HTMLButtonElement;
    // `src` is the starter tree's interesting directory, so it opens by default…
    expect(dir().getAttribute("aria-expanded")).toBe("true");
    act(() => {
      dir().click();
    });
    expect(dir().getAttribute("aria-expanded")).toBe("false");
    expect(container!.querySelector('[data-testid="file-tree-file"][data-path="src/App.tsx"]')).toBeNull();
    act(() => {
      dir().click();
    });
    expect(dir().getAttribute("aria-expanded")).toBe("true");
    expect(container!.querySelector('[data-testid="file-tree-file"][data-path="src/App.tsx"]')).not.toBeNull();
  });

  it("shows the viewer's states honestly", () => {
    expect(renderToStaticMarkup(<FileViewer path="a.txt" text={null} note="This file is not text (12 bytes)." />)).toContain(
      "not text",
    );
    expect(renderToStaticMarkup(<FileViewer path="a.ts" text="const x = 1" note={null} />)).toContain("TypeScript");
    expect(renderToStaticMarkup(<FileViewer path="a.ts" text="const x = 1" note={null} sizeBytes={12} />)).toContain("TypeScript");
    const md = renderToStaticMarkup(<FileViewer path="README.md" text="# Hello" note={null} />);
    expect(md).toContain('aria-label="Preview Markdown"');
    const json = renderToStaticMarkup(<FileViewer path="data.json" text="{&quot;x&quot;:1}" note={null} />);
    expect(json).toContain('aria-label="Show JSON tree"');
    expect(renderToStaticMarkup(<FileViewer path="a.ts" text="const x = 1" note={null} />)).not.toContain('aria-label="Enable editing"');
    expect(renderToStaticMarkup(<FileViewer path="a.ts" text="const x = 1" note={null} onSave={async () => undefined} />)).toContain('aria-label="Enable editing"');
    expect(renderToStaticMarkup(<FileViewer path="a.ts" text={null} note={null} loading />)).toContain("Reading");
  });
});

describe("ChangeExplorer", () => {
  it("derives changes from tool records only, folded by path", () => {
    const changes = deriveChanges([
      tool("t1", "write_file", "src/App.tsx"),
      tool("t2", "edit_file", "src/App.tsx"),
      tool("t3", "delete_file", "src/Old.tsx"),
      tool("t4", "read_file", "src/Read.tsx"),
      tool("t5", "write_file", "src/Failed.tsx", "failed"),
    ]);
    expect(changes).toHaveLength(3);
    const byPath = new Map(changes.map((change) => [change.path, change]));
    expect(byPath.get("src/App.tsx")?.action).toBe("modified");
    expect(byPath.get("src/Old.tsx")?.action).toBe("deleted");
    expect(byPath.get("src/Failed.tsx")?.failed).toBe(true);
    // An assistant message is never read for changes; a path mentioned only in prose
    // cannot appear because only tool entries are looked at.
  });

  it("groups created, modified and deleted with counts", () => {
    const html = renderToStaticMarkup(
      <ChangeExplorer entries={[tool("t1", "write_file", "src/App.tsx"), tool("t2", "delete_file", "src/Old.tsx")]} />,
    );
    expect(html).toContain('data-testid="changes-created"');
    expect(html).toContain('data-testid="changes-deleted"');
    expect(html).toContain("src/App.tsx");
  });

  it("explains an empty record instead of rendering an empty panel", () => {
    const html = renderToStaticMarkup(<ChangeExplorer entries={[]} />);
    expect(html).toContain("No file changes yet");
  });
});
