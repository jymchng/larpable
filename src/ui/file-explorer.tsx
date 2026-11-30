/**
 * The file explorer and its read-only viewer (UI PRD §9.2, §9.3).
 *
 * The tree is the guest filesystem as the `useWorkspaceFiles` hook lists it; selecting a
 * file reads its content at selection time and shows it in a `<pre>` — a read-only code
 * viewer, which is what §9.3 says the first implementation may be. The viewer knows its
 * limits and says them: a file that will not decode as text shows a message and its size,
 * never mangled bytes; a read failure shows the failure.
 *
 * Modified-file indication comes from the hook's own listing diffs (real observations,
 * not claims), drawn as a dot beside the file's name with an accessible label.
 */

import { ChevronRight, File, FileCode, FileJson, FolderClosed, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";

import { IconButton } from "@/ui/components/icon-button";
import { looksLikeText, type FileTreeNode } from "@/ui/files-tree";
import { cn } from "@/lib/utils";

export interface FileExplorerProps {
  tree: readonly FileTreeNode[];
  /** Paths observed to change since the workspace was first listed. */
  changedPaths: ReadonlySet<string>;
  selectedPath: string | null;
  onSelect: (path: string) => void;
  unavailable?: string | null;
  error?: string | null;
  onRefresh?: () => void;
  /** The viewer's content, driven by the caller so selection and read stay its business. */
  viewer: ReactNode;
  className?: string;
}

export function FileExplorer({
  tree,
  changedPaths,
  selectedPath,
  onSelect,
  unavailable = null,
  error = null,
  onRefresh,
  viewer,
  className,
}: FileExplorerProps): ReactNode {
  // Directories the user opened, this session. The starter tree is two levels deep, so
  // `src` opens by default rather than making every first look two clicks long.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(["src"]));

  const toggle = (path: string): void => {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const renderNodes = (nodes: readonly FileTreeNode[], depth: number): ReactNode =>
    nodes.map((node) => {
      const isOpen = open.has(node.path);
      const changed = changedPaths.has(node.path);
      if (node.kind === "directory") {
        return (
          <li key={node.path} role="none">
            <button
              type="button"
              role="treeitem"
              aria-expanded={isOpen}
              data-testid="file-tree-dir"
              data-path={node.path}
              onClick={() => toggle(node.path)}
              style={{ paddingLeft: `${String(depth * 12 + 6)}px` }}
              className="hover:bg-muted/60 flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-[12.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <ChevronRight
                aria-hidden="true"
                className={cn("text-muted-foreground size-3.5 shrink-0 transition-transform", isOpen && "rotate-90")}
              />
              <FolderClosed aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
              <span className="truncate">{node.name}</span>
              {changed ? <ChangedDot /> : null}
            </button>
            {isOpen ? (
              <ul role="group" className="space-y-px">
                {renderNodes(node.children, depth + 1)}
              </ul>
            ) : null}
          </li>
        );
      }

      const selected = node.path === selectedPath;
      return (
        <li key={node.path} role="none">
          <button
            type="button"
            role="treeitem"
            aria-selected={selected}
            data-testid="file-tree-file"
            data-path={node.path}
            onClick={() => onSelect(node.path)}
            style={{ paddingLeft: `${String(depth * 12 + 20)}px` }}
            className={cn(
              "flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-[12.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
              selected ? "bg-primary/10 text-foreground" : "hover:bg-muted/60",
            )}
          >
            <FileGlyph path={node.path} />
            <span className="truncate">{node.name}</span>
            {changed ? <ChangedDot /> : null}
          </button>
        </li>
      );
    });

  return (
    <div data-testid="file-explorer" className={cn("flex min-h-0 flex-1 flex-col gap-1", className)}>
      <div className="flex items-center justify-between gap-1 px-0.5">
        <h3 className="text-muted-foreground text-[10px] font-semibold tracking-[0.1em] uppercase">
          Files
        </h3>
        {onRefresh !== undefined ? (
          <IconButton
            testId="file-explorer-refresh"
            label="Re-list the workspace"
            hint="Refresh the file tree"
            tone="muted"
            onClick={onRefresh}
          >
            <RefreshCw aria-hidden="true" className="size-3.5" />
          </IconButton>
        ) : null}
      </div>

      {unavailable !== null ? (
        <p data-testid="file-explorer-unavailable" className="text-muted-foreground px-1 text-[11.5px]">
          {unavailable}
        </p>
      ) : tree.length === 0 ? (
        <p data-testid="file-explorer-empty" className="text-muted-foreground px-1 text-[11.5px]">
          {error !== null
            ? `The workspace could not be listed: ${error}`
            : "The workspace is empty. Files appear here when the agent writes them."}
        </p>
      ) : (
        <ul
          role="tree"
          aria-label="Project files"
          data-testid="file-tree"
          className="min-h-0 flex-1 space-y-px overflow-y-auto pr-0.5"
        >
          {renderNodes(tree, 0)}
        </ul>
      )}

      {viewer}
    </div>
  );
}

/** The one indication a file changed since the explorer started watching. */
function ChangedDot(): ReactNode {
  return (
    <span
      data-testid="file-changed-dot"
      role="img"
      aria-label="Changed recently"
      title="Changed since the explorer started watching"
      className="ml-auto size-1.5 shrink-0 rounded-full bg-warning"
    />
  );
}

function FileGlyph({ path }: { path: string }): ReactNode {
  const lower = path.toLowerCase();
  if (lower.endsWith(".json")) return <FileJson aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />;
  if (looksLikeText(path) && /\.(ts|tsx|js|jsx|css|html|md|vue|svelte)$/.test(lower)) {
    return <FileCode aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />;
  }
  return <File aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />;
}

export interface FileViewerProps {
  /** The selected file's workspace-relative path, or null when nothing is selected. */
  path: string | null;
  /** The file's text, when it decoded as one. Null for binary or unreadable files. */
  text: string | null;
  /** Why the content is not shown (binary, too large, read failure), or null. */
  note: string | null;
  /** True while the read is in flight. */
  loading?: boolean;
  onCopy?: () => void;
}

/** Files above this size are described, not rendered — the viewer is for reading code. */
export const FILE_VIEWER_LIMIT_BYTES = 512 * 1024;

export function FileViewer({ path, text, note, loading = false }: FileViewerProps): ReactNode {
  if (path === null) {
    return (
      <div
        data-testid="file-viewer-empty"
        className="bg-muted/30 border-border rounded-lg border border-dashed px-3 py-4 text-center"
      >
        <p className="text-[12px] font-medium">Select a file to read it</p>
        <p className="text-muted-foreground mt-0.5 text-[11.5px]">
          The file viewer is read-only: the agent writes, you review.
        </p>
      </div>
    );
  }

  return (
    <div data-testid="file-viewer" className="flex min-h-[7rem] flex-col overflow-hidden rounded-lg border">
      <div className="bg-muted/50 flex items-center justify-between gap-2 border-b px-2 py-1">
        <span className="truncate font-mono text-[11px]" title={path}>
          {path}
        </span>
        <CopyButton text={text} />
      </div>
      {loading ? (
        <p className="text-muted-foreground px-2 py-2 font-mono text-[11.5px]">Reading…</p>
      ) : note !== null ? (
        <p data-testid="file-viewer-note" className="text-muted-foreground px-2 py-2 text-[11.5px]">
          {note}
        </p>
      ) : (
        <pre className="bg-muted/30 max-h-56 overflow-auto p-2 font-mono text-[11px] leading-relaxed">
          <code>{text ?? ""}</code>
        </pre>
      )}
    </div>
  );
}

function CopyButton({ text }: { text: string | null }): ReactNode {
  const [copied, setCopied] = useState(false);
  if (text === null) return null;
  const copy = () => {
    const write = async () => {
      try {
        if (navigator.clipboard !== undefined) await navigator.clipboard.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      } catch {
        // Refused copies keep the old label; there is nothing to announce.
      }
    };
    void write();
  };
  return (
    <button
      type="button"
      data-testid="file-viewer-copy"
      onClick={copy}
      aria-label={copied ? "Copied" : "Copy the file's contents"}
      className="text-muted-foreground hover:text-foreground shrink-0 rounded px-1 py-0.5 font-mono text-[10.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}
