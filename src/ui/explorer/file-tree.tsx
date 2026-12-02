/**
 * The accessible file tree (PRD 06 §6.3, §13).
 *
 * A flat `role="tree"` of `role="treeitem"` rows with `aria-level`, `aria-expanded` on folders and
 * `aria-selected` (`aria-multiselectable` tree). One roving tab stop: Tab enters the tree on the
 * focused row and leaves it on the next control.
 *
 * Keyboard: ArrowUp/ArrowDown move (Shift extends the selection), ArrowRight expands or enters a
 * folder, ArrowLeft collapses or goes to the parent, Home/End, Enter opens (a file) or toggles (a
 * folder), Space selects (Ctrl+Space toggles), Ctrl/Cmd+A selects every visible row, F2 renames,
 * Delete deletes, Shift+F10 / the ContextMenu key opens the actions menu, and typing a name jumps
 * to it (type-ahead).
 *
 * Pointer: click selects and opens, Ctrl/Cmd+click toggles, Shift+click selects a range, right
 * click opens the menu; on touch and pen a long press opens it (no hover is ever required). Rows
 * drag out as `WORKSPACE_DRAG_MIME` (`[{ path, kind }]`) for the Composer; files dragged in from
 * the operating system drop onto a folder row or the tree's root as an upload, with the target
 * visibly highlighted.
 */

import { useEffect, useRef, type DragEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { AlertTriangle, ChevronRight, File, FileCode, FileImage, FileJson, FileText, Folder, FolderOpen, Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { WORKSPACE_DRAG_MIME } from "@/workspace/intents";
import { previewKindFor, languageFor } from "@/ui/explorer/file-kind";
import { parentOf } from "@/ui/explorer/paths";
import { typeAheadMatch, type SelectModifiers, type SelectionState, type TreeRow } from "@/ui/explorer/tree-state";

type EntryRow = Extract<TreeRow, { type: "entry" }>;

export interface FileTreeProps {
  rows: readonly TreeRow[];
  selection: SelectionState;
  /** Paths with observed changes (badge). */
  changed: ReadonlySet<string>;
  /** Paths with unsaved editor changes (badge). */
  dirty: ReadonlySet<string>;
  /** The file in the active editor tab. */
  activePath: string | null;
  /** Folder currently under an OS file drag (`""` = root), or null. */
  dropTarget: string | null;
  label?: string;
  onSelect: (path: string, modifiers: SelectModifiers) => void;
  /** Click / Enter on a row: open a file, toggle a folder. `pin` for double click. */
  onActivate: (row: EntryRow, pin: boolean) => void;
  onToggle: (path: string, expand?: boolean) => void;
  onFocusRow: (path: string) => void;
  onSelectAll: () => void;
  onContextMenu: (path: string, position: { x: number; y: number } | { anchor: HTMLElement }) => void;
  onRename: (path: string) => void;
  onDelete: () => void;
  onRetry: (directory: string) => void;
  onDragRows: (event: DragEvent<HTMLElement>, path: string) => void;
  onDropTarget: (directory: string | null) => void;
  onDropFiles: (directory: string, files: File[]) => void;
}

const LONG_PRESS_MS = 500;

export function FileIcon({ path, kind, expanded }: { path: string; kind: EntryRow["kind"]; expanded?: boolean }): ReactNode {
  const className = "text-muted-foreground size-3.5 shrink-0";
  if (kind === "directory") return expanded === true ? <FolderOpen aria-hidden="true" className={className} /> : <Folder aria-hidden="true" className={className} />;
  const preview = previewKindFor(path);
  if (preview === "image" || preview === "svg") return <FileImage aria-hidden="true" className={className} />;
  if (preview === "json") return <FileJson aria-hidden="true" className={className} />;
  if (preview === "markdown") return <FileText aria-hidden="true" className={className} />;
  if (languageFor(path).id !== "plain") return <FileCode aria-hidden="true" className={className} />;
  return <File aria-hidden="true" className={className} />;
}

function hasFiles(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

export function FileTree({
  rows,
  selection,
  changed,
  dirty,
  activePath,
  dropTarget,
  label = "Workspace files",
  onSelect,
  onActivate,
  onToggle,
  onFocusRow,
  onSelectAll,
  onContextMenu,
  onRename,
  onDelete,
  onRetry,
  onDragRows,
  onDropTarget,
  onDropFiles,
}: FileTreeProps): ReactNode {
  const tree = useRef<HTMLDivElement | null>(null);
  const longPress = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number; fired: boolean } | null>(null);
  const suppressClick = useRef(false);
  const typeAhead = useRef<{ text: string; at: number }>({ text: "", at: 0 });

  const entries = rows.filter((row): row is EntryRow => row.type === "entry");
  const focused = selection.focused !== null && entries.some((row) => row.path === selection.focused) ? selection.focused : (entries[0]?.path ?? null);

  // Keyboard focus follows the roving stop — only while focus is already inside the tree.
  useEffect(() => {
    const element = tree.current;
    if (element === null || focused === null) return;
    if (!(document.activeElement instanceof Node) || !element.contains(document.activeElement)) return;
    const row = Array.from(element.querySelectorAll<HTMLElement>('[role="treeitem"]')).find((candidate) => candidate.dataset.path === focused) ?? null;
    if (row !== null && row !== document.activeElement) row.focus();
  }, [focused]);

  useEffect(() => () => {
    if (longPress.current !== null) clearTimeout(longPress.current.timer);
  }, []);

  const moveFocus = (index: number, extend: boolean) => {
    const target = entries[Math.max(0, Math.min(entries.length - 1, index))];
    if (target === undefined) return;
    if (extend) onSelect(target.path, { range: true });
    else onFocusRow(target.path);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = entries.findIndex((row) => row.path === focused);
    const row = entries[index];
    const mod = event.ctrlKey || event.metaKey;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        moveFocus(index + 1, event.shiftKey);
        return;
      case "ArrowUp":
        event.preventDefault();
        moveFocus(index - 1, event.shiftKey);
        return;
      case "Home":
        event.preventDefault();
        moveFocus(0, event.shiftKey);
        return;
      case "End":
        event.preventDefault();
        moveFocus(entries.length - 1, event.shiftKey);
        return;
      case "ArrowRight":
        if (row?.kind !== "directory") return;
        event.preventDefault();
        if (row.expanded !== true) onToggle(row.path, true);
        else {
          const child = entries[index + 1];
          if (child !== undefined && parentOf(child.path) === row.path) onFocusRow(child.path);
        }
        return;
      case "ArrowLeft": {
        if (row === undefined) return;
        event.preventDefault();
        if (row.kind === "directory" && row.expanded === true) onToggle(row.path, false);
        else if (parentOf(row.path) !== "") onFocusRow(parentOf(row.path));
        return;
      }
      case "Enter":
        if (row === undefined) return;
        event.preventDefault();
        onSelect(row.path, {});
        onActivate(row, true);
        return;
      case " ":
        if (row === undefined) return;
        event.preventDefault();
        onSelect(row.path, { toggle: mod, range: event.shiftKey });
        return;
      case "F2":
        if (row === undefined) return;
        event.preventDefault();
        onRename(row.path);
        return;
      case "Delete":
        if (selection.selected.size === 0) return;
        event.preventDefault();
        onDelete();
        return;
      case "ContextMenu":
      case "F10":
        if (row === undefined || (event.key === "F10" && !event.shiftKey)) return;
        event.preventDefault();
        if (!selection.selected.has(row.path)) onSelect(row.path, {});
        onContextMenu(row.path, { anchor: event.target as HTMLElement });
        return;
      default:
        break;
    }
    if (mod && event.key.toLowerCase() === "a") {
      event.preventDefault();
      onSelectAll();
      return;
    }
    if (event.key.length === 1 && !mod && !event.altKey && event.key !== " ") {
      const now = Date.now();
      const text = now - typeAhead.current.at < 700 ? typeAhead.current.text + event.key : event.key;
      typeAhead.current = { text, at: now };
      const match = typeAheadMatch(rows, focused, text);
      if (match !== null) onFocusRow(match);
    }
  };

  const startLongPress = (event: PointerEvent<HTMLElement>, path: string) => {
    if (event.pointerType !== "touch" && event.pointerType !== "pen") return;
    if (longPress.current !== null) clearTimeout(longPress.current.timer);
    const { clientX: x, clientY: y } = event;
    const state = {
      x,
      y,
      fired: false,
      timer: setTimeout(() => {
        state.fired = true;
        suppressClick.current = true;
        if (!selection.selected.has(path)) onSelect(path, {});
        onContextMenu(path, { x, y });
      }, LONG_PRESS_MS),
    };
    longPress.current = state;
  };
  const cancelLongPress = (event?: PointerEvent<HTMLElement>) => {
    const state = longPress.current;
    if (state === null) return;
    if (event !== undefined && event.type === "pointermove" && Math.hypot(event.clientX - state.x, event.clientY - state.y) < 10) return;
    clearTimeout(state.timer);
    longPress.current = null;
  };

  const dropHandlers = (directory: string) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "copy";
      if (dropTarget !== directory) onDropTarget(directory);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      onDropTarget(null);
      onDropFiles(directory, Array.from(event.dataTransfer?.files ?? []));
    },
  });

  const rootDrop = dropHandlers("");

  return (
    <div
      ref={tree}
      role="tree"
      aria-label={label}
      aria-multiselectable="true"
      data-testid="explorer-tree"
      data-drop-target={dropTarget === "" ? "true" : undefined}
      onKeyDown={onKeyDown}
      onDragOver={rootDrop.onDragOver}
      onDrop={rootDrop.onDrop}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        onDropTarget(null);
      }}
      className={cn(
        "min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-md py-0.5 outline-none",
        dropTarget === "" && "ring-primary bg-primary/5 ring-2 ring-inset",
      )}
    >
      {rows.map((row) => {
        if (row.type !== "entry") {
          const indent = { paddingLeft: `${String(row.depth * 12 + 24)}px` };
          if (row.type === "loading") {
            return (
              <div key={`loading:${row.parent}`} role="none" data-testid="explorer-tree-loading" style={indent} className="text-muted-foreground flex min-h-7 items-center gap-1.5 text-[12px]">
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" /> Loading…
              </div>
            );
          }
          if (row.type === "empty") {
            return (
              <div key={`empty:${row.parent}`} role="none" data-testid="explorer-tree-empty" style={indent} className="text-muted-foreground min-h-7 py-1 text-[12px] italic">
                {row.parent === "" ? "The workspace is empty." : "Empty folder"}
              </div>
            );
          }
          return (
            <div key={`error:${row.parent}`} role="none" data-testid="explorer-tree-error" style={indent} className="text-destructive flex min-h-7 flex-wrap items-center gap-1.5 py-1 text-[12px]">
              <AlertTriangle aria-hidden="true" className="size-3.5" /> {row.type === "error" ? row.message : null}
              <button type="button" data-testid="explorer-tree-retry" onClick={() => onRetry(row.parent)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded px-2 underline underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:min-h-7 lg:min-w-0 lg:px-1">
                Retry
              </button>
            </div>
          );
        }
        const selected = selection.selected.has(row.path);
        const isDirectory = row.kind === "directory";
        const isDropTarget = isDirectory && dropTarget === row.path;
        const handlers = isDirectory ? dropHandlers(row.path) : {};
        return (
          <div
            key={row.path}
            role="treeitem"
            aria-level={row.depth + 1}
            aria-selected={selected}
            {...(isDirectory ? { "aria-expanded": row.expanded === true } : {})}
            aria-current={row.path === activePath ? "true" : undefined}
            tabIndex={row.path === focused ? 0 : -1}
            draggable
            data-testid="explorer-tree-row"
            data-path={row.path}
            data-kind={row.kind}
            data-drop-target={isDropTarget ? "true" : undefined}
            style={{ paddingLeft: `${String(row.depth * 12 + 4)}px` }}
            onFocus={() => {
              if (selection.focused !== row.path) onFocusRow(row.path);
            }}
            onClick={(event) => {
              if (suppressClick.current) {
                suppressClick.current = false;
                return;
              }
              const modifiers: SelectModifiers = { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey };
              onSelect(row.path, modifiers);
              if (modifiers.toggle !== true && modifiers.range !== true) onActivate(row, false);
            }}
            onDoubleClick={() => {
              if (!isDirectory) onActivate(row, true);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              if (!selected) onSelect(row.path, {});
              onContextMenu(row.path, { x: event.clientX, y: event.clientY });
            }}
            onPointerDown={(event) => startLongPress(event, row.path)}
            onPointerUp={() => cancelLongPress()}
            onPointerCancel={() => cancelLongPress()}
            onPointerLeave={() => cancelLongPress()}
            onPointerMove={(event) => cancelLongPress(event)}
            onDragStart={(event) => onDragRows(event, row.path)}
            {...handlers}
            className={cn(
              "group flex min-h-7 cursor-default items-center gap-1 rounded-md pr-1.5 text-[12.5px] outline-none select-none max-lg:min-h-11",
              "focus-visible:ring-[3px] focus-visible:ring-ring/50",
              selected ? "bg-primary/15 text-foreground" : "hover:bg-muted/60",
              row.path === activePath && !selected && "bg-muted/50",
              isDropTarget && "ring-primary bg-primary/10 ring-2 ring-inset",
            )}
          >
            {isDirectory ? (
              <ChevronRight aria-hidden="true" className={cn("text-muted-foreground size-3.5 shrink-0 transition-transform duration-200 motion-reduce:transition-none", row.expanded === true && "rotate-90")} />
            ) : (
              <span aria-hidden="true" className="w-3.5 shrink-0" />
            )}
            <FileIcon path={row.path} kind={row.kind} {...(row.expanded === undefined ? {} : { expanded: row.expanded })} />
            <span className="min-w-0 flex-1 truncate">{row.name}</span>
            {isDirectory && row.expanded === true && row.status === "loading" ? (
              <Loader2 aria-label="Loading" className="text-muted-foreground size-3 shrink-0 animate-spin motion-reduce:animate-none" />
            ) : null}
            {dirty.has(row.path) ? (
              <span data-testid="explorer-row-dirty" role="img" aria-label="Unsaved changes" title="Unsaved changes in the editor" className="bg-warning size-2 shrink-0 rounded-full" />
            ) : null}
            {changed.has(row.path) ? (
              <span data-testid="explorer-row-changed" role="img" aria-label="Changed" title="Changed since the Explorer opened" className="bg-info size-1.5 shrink-0 rounded-full" />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
