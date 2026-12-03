/**
 * The Workspace Explorer (PRD 06 §6, §7): the user's direct interface to the Unkernel filesystem —
 * a lazy file tree, a multi-tab editor with conflict-safe saves, search, previews, change
 * tracking, every file operation, and the Composer integration (Add to Composer, Ask AI, drag
 * out, open-on-intent).
 *
 * Self-contained by design: give it a `WorkspaceService` and a `storageKey` (the project id) and
 * it lists, subscribes to workspace events (applied incrementally), restores its UI metadata, and
 * talks to the Composer only through the typed `WorkspaceIntents` bus.
 *
 * Layout follows its *container*, not the viewport: from 48rem wide it is the desktop two-column
 * tree/editor split (resizable, width remembered per user); narrower — a phone, or a slim
 * inspector column — it is two stages, the file list and a full-height editor with a Back button.
 * Both panes stay mounted, so a draft survives switching stages.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  ArrowDownUp,
  Download,
  FilePlus,
  FolderPlus,
  MessageSquarePlus,
  MoreHorizontal,
  Paperclip,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { IconButton } from "@/ui/components/icon-button";
import { ConfirmDialog } from "@/connectors/ui/dialog";
import { downloadZip } from "@/ui/zip-export";
import { DEFAULT_IGNORED, type WorkspaceEntryKind, type WorkspaceEvent, type WorkspaceService } from "@/workspace/types";
import { useWorkspaceIntents, WORKSPACE_DRAG_MIME, type WorkspaceIntent } from "@/workspace/intents";
import {
  applyEventToSelection,
  countListedFiles,
  EMPTY_SELECTION,
  entryPaths,
  findEntry,
  knownDirectories,
  selectPath,
  targetDirectory,
  visibleRows,
  type SelectionState,
  type SortKey,
  type SortOrder,
} from "@/ui/explorer/tree-state";
import { restoreTabs, tabsClosedBy } from "@/ui/explorer/editor-tabs";
import { changedPaths, EMPTY_CHANGES, recordEvent, SnapshotStore, type ChangeLog } from "@/ui/explorer/changes";
import { isDirty } from "@/ui/explorer/save-state";
import {
  clampTreeWidth,
  loadExplorerState,
  loadTreeWidth,
  saveExplorerState,
  saveTreeWidth,
  type SearchPreferences,
  TREE_WIDTH_MAX,
  TREE_WIDTH_MIN,
} from "@/ui/explorer/persistence";
import {
  deleteDescription,
  errorCode,
  errorMessage,
  menuItemsFor,
  validateUpload,
  zipNameFor,
  ZIP_MAX_BYTES,
  ZIP_MAX_FILES,
  type DeleteTarget,
  type MenuAction,
} from "@/ui/explorer/operations";
import { joinPath, nameOf, parentOf, topLevelPaths } from "@/ui/explorer/paths";
import { MAX_READ_BYTES } from "@/ui/explorer/file-kind";
import { useExplorerTree } from "@/ui/explorer/use-tree";
import { useDocuments } from "@/ui/explorer/use-documents";
import { FileTree } from "@/ui/explorer/file-tree";
import { ContextMenu, type MenuPosition } from "@/ui/explorer/context-menu";
import { MoveDialog, NameDialog, UnsavedDialog } from "@/ui/explorer/dialogs";
import { SearchPanel } from "@/ui/explorer/search-panel";
import { ChangesView } from "@/ui/explorer/changes-view";
import { EditorPane, type CloseAction } from "@/ui/explorer/editor-pane";
import { DEFAULT_EDITOR_PREFERENCES, type EditorPreferences } from "@/ui/editor-preferences";

export type ExplorerView = "files" | "changes";
export type NotifyTone = "success" | "danger" | "info";

export interface WorkspaceExplorerProps {
  service: WorkspaceService | null;
  /** The project id: scopes the remembered UI metadata. */
  storageKey: string;
  /** Shown instead of the tree while there is no service. */
  unavailableReason?: string | null;
  /** Toast bridge. Every operation reports success or failure here (and to the live region). */
  onNotify?: (message: string, tone: NotifyTone) => void;
  initialView?: ExplorerView;
  /** Names hidden from the tree (defaults to the workspace's ignore list). */
  ignored?: readonly string[];
  /**
   * The code editor's appearance (`editor-preferences.ts`), owned by the app above the
   * Explorer because it is a preference about the app, not about this project: the same
   * font size and theme apply in every project. Absent means the defaults.
   */
  editor?: EditorPreferences;
  className?: string;
}

/** Remount per project, so one project's tabs and folders never leak into another's. */
export function WorkspaceExplorer(props: WorkspaceExplorerProps): ReactNode {
  return <ExplorerBody key={props.storageKey} {...props} />;
}

type Dialog =
  | { type: "new-file" | "new-folder"; directory: string }
  | { type: "rename"; path: string; kind: WorkspaceEntryKind }
  | { type: "move" | "copy"; path: string; kind: WorkspaceEntryKind }
  | { type: "delete"; targets: DeleteTarget[] }
  | { type: "unsaved"; paths: string[]; closing: string[] }
  | { type: "overwrite"; path: string }
  | { type: "upload-overwrite"; directory: string; items: { path: string; bytes: Uint8Array }[] };

interface MenuState {
  paths: string[];
  position: MenuPosition;
}

type AttachItem = { path: string; kind: "file" | "directory" };

const SORT_LABELS: Record<SortKey, string> = { name: "Name", type: "Type", modified: "Modified", size: "Size" };

function ExplorerBody({ service, storageKey, unavailableReason = null, onNotify, initialView = "files", ignored = DEFAULT_IGNORED, editor = DEFAULT_EDITOR_PREFERENCES, className }: WorkspaceExplorerProps): ReactNode {
  const persisted = useMemo(() => loadExplorerState(storageKey), [storageKey]);
  const intents = useWorkspaceIntents();
  const snapshots = useMemo(() => new SnapshotStore(), []);

  const [view, setView] = useState<ExplorerView>(initialView);
  const [stage, setStage] = useState<"list" | "editor">(persisted.activeTab !== null ? "editor" : "list");
  const [searchOpen, setSearchOpen] = useState(false);
  const [sort, setSort] = useState<SortOrder>(persisted.sort);
  const [showHidden, setShowHidden] = useState(persisted.showHidden);
  const [showIgnored, setShowIgnored] = useState(false);
  const [wordWrap, setWordWrap] = useState(persisted.wordWrap);
  const [searchPrefs, setSearchPrefs] = useState<SearchPreferences>(persisted.search);
  const [selection, setSelection] = useState<SelectionState>(() => ({ ...EMPTY_SELECTION, focused: persisted.selectedDirectory === "" ? null : persisted.selectedDirectory }));
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [viewMenu, setViewMenu] = useState<MenuPosition | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [changes, setChanges] = useState<ChangeLog>(EMPTY_CHANGES);
  const [live, setLive] = useState<{ polite: string; alert: string }>({ polite: "", alert: "" });
  const [treeWidth, setTreeWidth] = useState(() => loadTreeWidth());
  const uploadInput = useRef<HTMLInputElement | null>(null);
  const uploadDirectory = useRef("");
  const root = useRef<HTMLElement | null>(null);

  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const notify = useCallback((message: string, tone: NotifyTone) => {
    onNotifyRef.current?.(message, tone);
    // Re-announce identical text: toggling a trailing space makes the live region speak again.
    setLive((current) =>
      tone === "danger"
        ? { polite: current.polite, alert: current.alert === message ? `${message} ` : message }
        : { alert: current.alert, polite: current.polite === message ? `${message} ` : message },
    );
  }, []);

  const tree = useExplorerTree(service, persisted.expanded);
  const docs = useDocuments(service, useMemo(() => restoreTabs(persisted.tabs, persisted.activeTab), [persisted]), snapshots, notify);

  const visibility = useMemo(() => ({ showHidden, ignored: showIgnored ? [] : ignored, sort }), [showHidden, showIgnored, ignored, sort]);
  const rows = useMemo(() => visibleRows(tree.state, visibility), [tree.state, visibility]);
  const selectedDirectory = targetDirectory(tree.state, selection.focused);
  const changed = useMemo(() => changedPaths(changes), [changes]);
  const dirtyPaths = useMemo(() => new Set([...docs.docs.values()].filter(isDirty).map((doc) => doc.path)), [docs.docs]);
  const composerAvailable = intents !== null;

  /* -------------------------------------------------------------- persistence */

  useEffect(() => {
    const timer = setTimeout(() => {
      saveExplorerState(storageKey, {
        expanded: [...tree.state.expanded],
        selectedDirectory,
        tabs: [...docs.tabs.tabs],
        activeTab: docs.tabs.active,
        sort,
        showHidden,
        wordWrap,
        search: searchPrefs,
      });
    }, 150);
    return () => clearTimeout(timer);
  }, [storageKey, tree.state.expanded, selectedDirectory, docs.tabs, sort, showHidden, wordWrap, searchPrefs]);

  // A tab with unsaved edits makes leaving the page ask first.
  useEffect(() => {
    if (dirtyPaths.size === 0) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirtyPaths.size]);

  /* ------------------------------------------------------------------ events */

  const handlers = useRef<(event: WorkspaceEvent) => void>(() => undefined);
  handlers.current = (event: WorkspaceEvent) => {
    tree.handleEvent(event);
    docs.handleEvent(event);
    setSelection((current) => applyEventToSelection(current, event));
    setChanges((current) => recordEvent(current, event));
  };
  useEffect(() => {
    if (service === null) return;
    return service.subscribe((event) => handlers.current(event));
  }, [service]);

  /* ----------------------------------------------------------------- helpers */

  const kindOf = useCallback(
    (path: string): WorkspaceEntryKind => findEntry(tree.state, path)?.kind ?? (tree.state.listings.has(path) ? "directory" : "file"),
    [tree.state],
  );
  const attachItems = (paths: readonly string[]): AttachItem[] => paths.map((path) => ({ path, kind: kindOf(path) === "directory" ? "directory" : "file" }));

  const openFile = useCallback(
    (path: string, options: { line?: number; pin?: boolean; background?: boolean } = {}) => {
      docs.open(path, {
        preview: options.pin !== true && options.line === undefined,
        ...(options.background === true ? { background: true } : {}),
        ...(options.line === undefined ? {} : { line: options.line }),
      });
      tree.reveal(path);
      setView("files");
      if (options.background !== true) setStage("editor");
    },
    [docs, tree],
  );

  const reveal = useCallback(
    (path: string) => {
      tree.reveal(path, true);
      setSelection({ selected: new Set(path === "" ? [] : [path]), anchor: path || null, focused: path || null });
      setView("files");
      setSearchOpen(false);
      setStage("list");
    },
    [tree],
  );

  /* ----------------------------------------------------------------- intents */

  const intentHandler = useRef<(intent: WorkspaceIntent) => void>(() => undefined);
  intentHandler.current = (intent) => {
    if (intent.type === "openFile") openFile(intent.path, { pin: true, ...(intent.line === undefined ? {} : { line: intent.line }) });
    else if (intent.type === "revealDirectory") reveal(intent.path);
  };
  useEffect(() => {
    if (intents === null) return;
    return intents.subscribe((intent) => intentHandler.current(intent));
  }, [intents]);

  const addToComposer = (paths: readonly string[], ask = false) => {
    if (paths.length === 0) return;
    if (intents === null) {
      notify("The Composer is not available here.", "danger");
      return;
    }
    intents.dispatch({ type: "attach", items: attachItems(paths) });
    if (ask) intents.dispatch({ type: "focusComposer" });
    notify(paths.length === 1 ? `Added ${nameOf(paths[0] as string)} to the Composer.` : `Added ${String(paths.length)} items to the Composer.`, "success");
  };

  /* --------------------------------------------------------------- operations */

  const requireService = (): WorkspaceService | null => {
    if (service === null) notify(unavailableReason ?? "The workspace is not available yet.", "danger");
    return service;
  };

  const run = async (label: string, action: (current: WorkspaceService) => Promise<string | void>): Promise<string | null> => {
    const current = requireService();
    if (current === null) return "The workspace is not available.";
    setBusy(true);
    try {
      const success = await action(current);
      if (typeof success === "string") notify(success, "success");
      return null;
    } catch (error) {
      const message = errorCode(error) === "ALREADY_EXISTS" ? "Something with that name already exists there." : `${errorMessage(error).replace(/^./, (c) => c.toUpperCase())}.`;
      notify(`${label} failed: ${message}`, "danger");
      return message;
    } finally {
      setBusy(false);
    }
  };

  const createEntry = (type: "new-file" | "new-folder", directory: string, name: string) =>
    run(type === "new-file" ? "Creating the file" : "Creating the folder", async (current) => {
      const path = joinPath(directory, name);
      if (type === "new-file") {
        await current.createFile(path);
        tree.reveal(path);
        setSelection({ selected: new Set([path]), anchor: path, focused: path });
        openFile(path, { pin: true });
      } else {
        await current.createDirectory(path);
        tree.reveal(path);
        setSelection({ selected: new Set([path]), anchor: path, focused: path });
      }
      setDialog(null);
      return `Created ${path}.`;
    });

  const renameEntry = (path: string, name: string) =>
    run("Renaming", async (current) => {
      const next = await current.rename(path, name);
      setDialog(null);
      return `Renamed ${nameOf(path)} to ${nameOf(next)}.`;
    });

  const moveOrCopy = (mode: "move" | "copy", path: string, destination: string) =>
    run(mode === "move" ? "Moving" : "Copying", async (current) => {
      if (mode === "move") await current.move(path, destination);
      else await current.copy(path, destination);
      tree.reveal(destination);
      setSelection({ selected: new Set([destination]), anchor: destination, focused: destination });
      setDialog(null);
      return `${mode === "move" ? "Moved" : "Copied"} ${nameOf(path)} to ${destination}.`;
    });

  const duplicateEntry = (path: string) =>
    run("Duplicating", async (current) => {
      const copy = await current.duplicate(path);
      setSelection({ selected: new Set([copy]), anchor: copy, focused: copy });
      return `Duplicated ${nameOf(path)} as ${nameOf(copy)}.`;
    });

  const deleteEntries = async (targets: readonly DeleteTarget[]) => {
    const current = requireService();
    if (current === null) return;
    setBusy(true);
    const failures: string[] = [];
    const paths = topLevelPaths(targets.map((target) => target.path));
    for (const path of paths) {
      try {
        await current.delete(path);
      } catch (error) {
        failures.push(`${nameOf(path)}: ${errorMessage(error)}`);
      }
    }
    setBusy(false);
    setDialog(null);
    const done = paths.length - failures.length;
    if (failures.length === 0) notify(done === 1 ? `Deleted ${paths[0] ?? ""}.` : `Deleted ${String(done)} items.`, "success");
    else notify(`Could not delete ${failures.join("; ")}.${done > 0 ? ` ${String(done)} other ${done === 1 ? "item was" : "items were"} deleted.` : ""}`, "danger");
  };

  const triggerDownload = (bytes: Uint8Array, filename: string) => {
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer]));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };

  const downloadFile = (path: string) =>
    void run("Downloading", async (current) => {
      const { bytes } = await current.read(path, { maxBytes: ZIP_MAX_BYTES });
      triggerDownload(bytes, nameOf(path));
      return `Downloaded ${nameOf(path)}.`;
    });

  const downloadDirectory = (path: string) =>
    void run("Preparing the ZIP", async (current) => {
      const files = await current.readTree(path, { maxBytes: ZIP_MAX_BYTES, maxFiles: ZIP_MAX_FILES });
      if (files.length === 0) {
        notify(`${path === "" ? "The workspace" : nameOf(path)} has no files to download.`, "info");
        return;
      }
      downloadZip(zipNameFor(path), files);
      return files.length >= ZIP_MAX_FILES
        ? `Downloaded ${zipNameFor(path)} with the first ${String(ZIP_MAX_FILES)} files only (the limit).`
        : `Downloaded ${zipNameFor(path)} (${String(files.length)} ${files.length === 1 ? "file" : "files"}).`;
    });

  const uploadFiles = async (directory: string, files: readonly File[]) => {
    const candidates = files.map((file) => ({ path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name, size: file.size }));
    const problem = validateUpload(candidates);
    if (problem !== null) {
      notify(`Upload refused: ${problem}`, "danger");
      return;
    }
    const current = requireService();
    if (current === null) return;
    let items: { path: string; bytes: Uint8Array }[];
    try {
      items = await Promise.all(files.map(async (file, index) => ({ path: candidates[index]?.path ?? file.name, bytes: new Uint8Array(await file.arrayBuffer()) })));
    } catch (error) {
      notify(`Upload failed: could not read the files (${errorMessage(error)}).`, "danger");
      return;
    }
    await sendUpload(current, directory, items, false);
  };

  const sendUpload = async (current: WorkspaceService, directory: string, items: { path: string; bytes: Uint8Array }[], overwrite: boolean) => {
    setBusy(true);
    try {
      const written = await current.upload(directory, items, { overwrite });
      setDialog(null);
      if (directory !== "") tree.reveal(directory, true);
      notify(`Uploaded ${String(written.length)} ${written.length === 1 ? "file" : "files"} to ${directory === "" ? "the workspace" : directory}.`, "success");
    } catch (error) {
      if (errorCode(error) === "ALREADY_EXISTS" && !overwrite) setDialog({ type: "upload-overwrite", directory, items });
      else notify(`Upload failed: ${errorMessage(error)}.`, "danger");
    } finally {
      setBusy(false);
    }
  };

  const copyPaths = (paths: readonly string[]) => {
    const text = paths.join("\n");
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clipboard === undefined) {
      notify("Copying is not available in this browser.", "danger");
      return;
    }
    clipboard.writeText(text).then(
      () => notify(paths.length === 1 ? `Copied ${paths[0] ?? ""}.` : `Copied ${String(paths.length)} paths.`, "success"),
      () => notify("The browser refused to copy.", "danger"),
    );
  };

  const refresh = () =>
    void run("Refreshing", async (current) => {
      await current.reconcile();
      await tree.relistAll();
      return "The workspace was refreshed.";
    });

  /* --------------------------------------------------------------- selection */

  const selectedPaths = useMemo(() => entryPaths(rows).filter((path) => selection.selected.has(path)), [rows, selection.selected]);
  const single = selectedPaths.length === 1 ? (selectedPaths[0] as string) : null;

  const askDelete = (paths: readonly string[]) => {
    if (paths.length === 0) return;
    setDialog({ type: "delete", targets: topLevelPaths(paths).map((path) => ({ path, kind: kindOf(path) })) });
  };

  const performMenuAction = (action: MenuAction, paths: readonly string[]) => {
    const path = paths[0];
    if (path === undefined) return;
    const kind = kindOf(path);
    switch (action) {
      case "open":
        if (kind === "directory") reveal(path);
        else openFile(path, { pin: true });
        break;
      case "open-new-tab":
        openFile(path, { pin: true });
        break;
      case "toggle":
        tree.toggle(path);
        break;
      case "add-to-composer":
        addToComposer(paths);
        break;
      case "ask-ai":
        addToComposer(paths, true);
        break;
      case "copy-path":
        copyPaths(paths);
        break;
      case "insert-in-terminal":
        // §8 "copy file paths into the terminal": the paths go to the prompt, not the clipboard, so
        // there is nothing to paste and nothing to lose when the browser refuses clipboard access.
        intents?.dispatch({ type: "insertInTerminal", paths });
        break;
      case "new-file":
        setDialog({ type: "new-file", directory: kind === "directory" ? path : parentOf(path) });
        break;
      case "new-folder":
        setDialog({ type: "new-folder", directory: kind === "directory" ? path : parentOf(path) });
        break;
      case "upload":
        uploadDirectory.current = kind === "directory" ? path : parentOf(path);
        uploadInput.current?.click();
        break;
      case "rename":
        setDialog({ type: "rename", path, kind });
        break;
      case "duplicate":
        void duplicateEntry(path);
        break;
      case "move":
        setDialog({ type: "move", path, kind });
        break;
      case "copy":
        setDialog({ type: "copy", path, kind });
        break;
      case "download":
        downloadFile(path);
        break;
      case "download-zip":
        downloadDirectory(path);
        break;
      case "delete":
        askDelete(paths);
        break;
    }
  };

  const openMenu = (path: string, position: MenuPosition) => {
    const paths = selection.selected.has(path) && selection.selected.size > 1 ? selectedPaths : [path];
    setMenu({ paths, position });
  };

  const menuItems = menu === null ? [] : menuItemsFor(menu.paths.length > 1 ? "multiple" : kindOf(menu.paths[0] ?? ""), { expanded: tree.state.expanded.has(menu.paths[0] ?? ""), composer: composerAvailable });

  /* --------------------------------------------------------------- tabs */

  const requestClose = (action: CloseAction, path: string | null) => {
    const closing = tabsClosedBy(docs.tabs, action, path);
    const dirty = closing.filter((each) => {
      const doc = docs.docs.get(each);
      return doc !== undefined && isDirty(doc);
    });
    if (dirty.length === 0) {
      docs.close(closing);
      if (docs.tabs.tabs.length === closing.length) setStage("list");
      return;
    }
    setDialog({ type: "unsaved", paths: dirty, closing });
  };

  /* --------------------------------------------------------------- drag */

  const onDragRows = (event: DragEvent<HTMLElement>, path: string) => {
    const paths = selection.selected.has(path) ? selectedPaths : [path];
    const items = attachItems(paths);
    event.dataTransfer.setData(WORKSPACE_DRAG_MIME, JSON.stringify(items));
    event.dataTransfer.setData("text/plain", paths.join("\n"));
    event.dataTransfer.effectAllowed = "copy";
  };

  /* ------------------------------------------------------------- resizing */

  const resizeFrom = (event: ReactPointerEvent<HTMLDivElement>) => {
    const element = root.current;
    if (element === null) return;
    event.preventDefault();
    const left = element.getBoundingClientRect().left;
    let latest = treeWidth;
    const move = (pointer: PointerEvent) => {
      latest = clampTreeWidth(pointer.clientX - left);
      setTreeWidth(latest);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      saveTreeWidth(latest);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };
  const resizeByKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === "ArrowLeft" ? -16 : event.key === "ArrowRight" ? 16 : 0;
    const absolute = event.key === "Home" ? TREE_WIDTH_MIN : event.key === "End" ? TREE_WIDTH_MAX : null;
    if (delta === 0 && absolute === null) return;
    event.preventDefault();
    const next = clampTreeWidth(absolute ?? treeWidth + delta);
    setTreeWidth(next);
    saveTreeWidth(next);
  };

  /* ------------------------------------------------------------------ render */

  const listedFiles = countListedFiles(tree.state);
  const status = service === null ? (unavailableReason ?? "Workspace unavailable") : busy ? "Working…" : "Workspace ready";
  const actionPaths = selectedPaths.length > 0 ? selectedPaths : [];

  const toolbar = (
    <div role="toolbar" aria-label="File actions" data-testid="explorer-toolbar" className="flex flex-wrap items-center gap-0.5">
      <IconButton label="New file" testId="explorer-new-file" disabled={service === null} onClick={() => setDialog({ type: "new-file", directory: selectedDirectory })}>
        <FilePlus aria-hidden="true" />
      </IconButton>
      <IconButton label="New folder" testId="explorer-new-folder" disabled={service === null} onClick={() => setDialog({ type: "new-folder", directory: selectedDirectory })}>
        <FolderPlus aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Upload files"
        hint={`Upload files to ${selectedDirectory === "" ? "the workspace root" : selectedDirectory}`}
        testId="explorer-upload"
        disabled={service === null}
        onClick={() => {
          uploadDirectory.current = selectedDirectory;
          uploadInput.current?.click();
        }}
      >
        <Upload aria-hidden="true" />
      </IconButton>
      {composerAvailable ? (
        <>
          <IconButton label={actionPaths.length > 1 ? `Add ${String(actionPaths.length)} items to Composer` : "Add to Composer"} testId="explorer-attach" disabled={actionPaths.length === 0} onClick={() => addToComposer(actionPaths)}>
            <Paperclip aria-hidden="true" />
          </IconButton>
          <IconButton label="Ask AI" hint="Attach the selection and go to the Composer" testId="explorer-ask" disabled={actionPaths.length === 0} onClick={() => addToComposer(actionPaths, true)}>
            <MessageSquarePlus aria-hidden="true" />
          </IconButton>
        </>
      ) : null}
      <IconButton label="Rename" testId="explorer-rename" disabled={single === null} onClick={() => single !== null && setDialog({ type: "rename", path: single, kind: kindOf(single) })}>
        <Pencil aria-hidden="true" />
      </IconButton>
      <IconButton label={actionPaths.length > 1 ? `Delete ${String(actionPaths.length)} items` : "Delete"} tone="stop" testId="explorer-delete" disabled={actionPaths.length === 0} onClick={() => askDelete(actionPaths)}>
        <Trash2 aria-hidden="true" />
      </IconButton>
      <IconButton
        label={single !== null && kindOf(single) === "directory" ? "Download as ZIP" : "Download"}
        testId="explorer-download-selected"
        disabled={single === null}
        onClick={() => {
          if (single === null) return;
          if (kindOf(single) === "directory") downloadDirectory(single);
          else downloadFile(single);
        }}
      >
        <Download aria-hidden="true" />
      </IconButton>
      <IconButton label="More actions" testId="explorer-more" disabled={actionPaths.length === 0} onClick={(event) => setMenu({ paths: actionPaths, position: { anchor: event.currentTarget } })}>
        <MoreHorizontal aria-hidden="true" />
      </IconButton>
    </div>
  );

  const unsavedPaths = [...dirtyPaths];

  return (
    <section
      ref={root}
      aria-label="Workspace explorer"
      data-testid="workspace-explorer"
      data-view={view}
      data-mobile-stage={stage}
      style={{ ["--explorer-tree-width" as string]: `${String(treeWidth)}px` }}
      className={cn("@container/explorer relative flex min-h-0 min-w-0 flex-1 flex-col", className)}
    >
      <header className="flex min-w-0 flex-wrap items-center gap-1 border-b px-1 py-1">
        <div role="tablist" aria-label="Explorer views" className="flex items-center gap-0.5">
          {(["files", "changes"] as const).map((each) => (
            <button
              key={each}
              type="button"
              role="tab"
              aria-selected={view === each}
              data-testid={`explorer-view-${each}`}
              onClick={() => setView(each)}
              className={cn(
                "min-h-7 rounded-md px-2 text-[12px] font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:min-h-9",
                view === each ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60",
              )}
            >
              {each === "files" ? "Files" : `Changes${changes.records.size + unsavedPaths.length > 0 ? ` · ${String(changes.records.size + unsavedPaths.length)}` : ""}`}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-0.5">
          <IconButton
            label="Search files"
            testId="explorer-search-toggle"
            aria-pressed={searchOpen}
            disabled={service === null}
            onClick={() => {
              setSearchOpen((value) => !value);
              setView("files");
              setStage("list");
            }}
          >
            <Search aria-hidden="true" />
          </IconButton>
          <IconButton label="Sort and view options" testId="explorer-view-options" onClick={(event) => setViewMenu({ anchor: event.currentTarget })}>
            <ArrowDownUp aria-hidden="true" />
          </IconButton>
          <IconButton label="Refresh" hint="Re-read the workspace from the machine" testId="explorer-refresh" disabled={service === null || busy} onClick={refresh}>
            <RefreshCw aria-hidden="true" className={cn(busy && "animate-spin motion-reduce:animate-none")} />
          </IconButton>
        </div>
      </header>

      {view === "changes" ? (
        <ChangesView
          log={changes}
          unsaved={unsavedPaths}
          onOpen={(path) => openFile(path, { pin: true })}
          previousText={(path) => snapshots.previous(path)}
          readCurrent={async (path) => {
            if (service === null) throw new Error("The workspace is not available.");
            return (await service.readText(path, { maxBytes: MAX_READ_BYTES })).text;
          }}
        />
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1">
          <div
            data-testid="explorer-list-pane"
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col gap-1 p-1 @3xl/explorer:w-[var(--explorer-tree-width)] @3xl/explorer:flex-none",
              stage === "editor" && "@max-3xl/explorer:hidden",
            )}
          >
            {service === null ? (
              <p data-testid="explorer-unavailable" role="status" className="text-muted-foreground p-2 text-[12px]">
                {unavailableReason ?? "The workspace is not available yet. Files appear once the Linux machine is ready."}
              </p>
            ) : searchOpen ? (
              <SearchPanel
                service={service}
                scope={selectedDirectory}
                onClearScope={() => setSelection((current) => ({ ...current, focused: null }))}
                preferences={searchPrefs}
                onPreferences={setSearchPrefs}
                onOpen={(path, line) => openFile(path, { pin: true, ...(line === undefined ? {} : { line }) })}
                onClose={() => setSearchOpen(false)}
              />
            ) : (
              <>
                {toolbar}
                {selectedPaths.length > 1 ? (
                  <p data-testid="explorer-selection-count" className="text-muted-foreground px-1 text-[11.5px]">
                    {String(selectedPaths.length)} selected
                  </p>
                ) : null}
                <FileTree
                  rows={rows}
                  selection={selection}
                  changed={changed}
                  dirty={dirtyPaths}
                  activePath={docs.tabs.active}
                  dropTarget={dropTarget}
                  onSelect={(path, modifiers) => setSelection((current) => selectPath(current, rows, path, modifiers))}
                  onActivate={(row, pin) => {
                    if (row.kind === "directory") tree.toggle(row.path);
                    else openFile(row.path, { pin });
                  }}
                  onToggle={(path, expand) => tree.toggle(path, expand)}
                  onFocusRow={(path) => setSelection((current) => ({ ...current, focused: path }))}
                  onSelectAll={() => setSelection((current) => ({ ...current, selected: new Set(entryPaths(rows)) }))}
                  onContextMenu={openMenu}
                  onRename={(path) => setDialog({ type: "rename", path, kind: kindOf(path) })}
                  onDelete={() => askDelete(selectedPaths)}
                  onRetry={(directory) => tree.relist(directory)}
                  onDragRows={onDragRows}
                  onDropTarget={setDropTarget}
                  onDropFiles={(directory, files) => void uploadFiles(directory, files)}
                />
                {dropTarget !== null ? (
                  <p role="status" data-testid="explorer-drop-hint" className="text-primary px-1 text-[11.5px] font-medium">
                    Drop to upload into {dropTarget === "" ? "the workspace root" : dropTarget}
                  </p>
                ) : null}
              </>
            )}
          </div>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the file tree"
            aria-valuemin={TREE_WIDTH_MIN}
            aria-valuemax={TREE_WIDTH_MAX}
            aria-valuenow={treeWidth}
            tabIndex={0}
            data-testid="explorer-resize"
            onPointerDown={resizeFrom}
            onKeyDown={resizeByKey}
            className="hover:bg-primary/40 focus-visible:bg-primary/60 hidden w-1 shrink-0 cursor-col-resize bg-border outline-none @3xl/explorer:block"
          />
          <div data-testid="explorer-editor-column" className={cn("flex min-h-0 min-w-0 flex-1 flex-col", stage === "list" && "@max-3xl/explorer:hidden")}>
            <EditorPane
              tabs={docs.tabs}
              docs={docs.docs}
              wordWrap={wordWrap}
              editor={editor}
              composerAvailable={composerAvailable}
              onWordWrap={setWordWrap}
              onActivate={docs.activate}
              onClose={requestClose}
              onMoveTab={docs.move}
              onEdit={docs.edit}
              onSave={(path) => void docs.save(path)}
              onRevert={docs.revert}
              onReload={docs.reload}
              onOverwrite={(path) => setDialog({ type: "overwrite", path })}
              onCompare={(path) => void docs.fetchConflict(path)}
              onDownload={downloadFile}
              onAddToComposer={(path) => addToComposer([path])}
              onAskAI={(path) => addToComposer([path], true)}
              onLineShown={docs.lineShown}
              onBack={() => setStage("list")}
            />
          </div>
        </div>
      )}

      <footer data-testid="explorer-status" className="text-muted-foreground flex flex-wrap items-center gap-x-2 border-t px-2 py-0.5 text-[11px] tabular-nums">
        <span>
          {String(listedFiles)} {listedFiles === 1 ? "file" : "files"} listed
        </span>
        <span aria-hidden="true">·</span>
        <span>{String(changes.records.size)} changed</span>
        {unsavedPaths.length > 0 ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-warning">{String(unsavedPaths.length)} unsaved</span>
          </>
        ) : null}
        <span aria-hidden="true">·</span>
        <span>{status}</span>
      </footer>

      <div role="status" aria-live="polite" data-testid="explorer-live" className="sr-only">
        {live.polite}
      </div>
      <div role="alert" aria-live="assertive" data-testid="explorer-alert" className="sr-only">
        {live.alert}
      </div>

      <input
        ref={uploadInput}
        type="file"
        multiple
        hidden
        aria-hidden="true"
        tabIndex={-1}
        data-testid="explorer-upload-input"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length > 0) void uploadFiles(uploadDirectory.current, files);
        }}
      />

      <ContextMenu
        open={menu !== null}
        label={menu === null ? "Actions" : menu.paths.length > 1 ? `Actions for ${String(menu.paths.length)} items` : `Actions for ${menu.paths[0] ?? ""}`}
        position={menu?.position ?? null}
        items={menuItems.map((item) => ({ id: item.action, label: item.label, ...(item.destructive === true ? { destructive: true } : {}), ...(item.separated === true ? { separated: true } : {}) }))}
        onClose={() => setMenu(null)}
        onSelect={(id) => {
          if (menu !== null) performMenuAction(id as MenuAction, menu.paths);
        }}
      />
      <ContextMenu
        open={viewMenu !== null}
        label="Sort and view options"
        position={viewMenu}
        testId="explorer-view-menu"
        items={[
          ...(Object.keys(SORT_LABELS) as SortKey[]).map((key) => ({ id: `sort:${key}`, label: `Sort by ${SORT_LABELS[key].toLowerCase()}`, role: "menuitemradio" as const, checked: sort.key === key })),
          { id: "direction", label: sort.direction === "asc" ? "Descending order" : "Ascending order", separated: true },
          { id: "hidden", label: "Show hidden files", role: "menuitemcheckbox" as const, checked: showHidden, separated: true },
          { id: "ignored", label: `Show ignored folders (${ignored.slice(0, 3).join(", ")}${ignored.length > 3 ? ", …" : ""})`, role: "menuitemcheckbox" as const, checked: showIgnored },
        ]}
        onClose={() => setViewMenu(null)}
        onSelect={(id) => {
          if (id.startsWith("sort:")) setSort({ key: id.slice(5) as SortKey, direction: sort.direction });
          else if (id === "direction") setSort({ key: sort.key, direction: sort.direction === "asc" ? "desc" : "asc" });
          else if (id === "hidden") setShowHidden((value) => !value);
          else if (id === "ignored") setShowIgnored((value) => !value);
        }}
      />

      <NameDialog
        open={dialog?.type === "new-file" || dialog?.type === "new-folder"}
        title={dialog?.type === "new-folder" ? "New folder" : "New file"}
        description={dialog?.type === "new-file" || dialog?.type === "new-folder" ? `In ${dialog.directory === "" ? "the workspace root" : dialog.directory}` : undefined}
        label="Name"
        confirmLabel="Create"
        onClose={() => setDialog(null)}
        onSubmit={async (name) => (dialog?.type === "new-file" || dialog?.type === "new-folder" ? await createEntry(dialog.type, dialog.directory, name) : null)}
      />
      <NameDialog
        open={dialog?.type === "rename"}
        title={dialog?.type === "rename" ? `Rename ${nameOf(dialog.path)}` : "Rename"}
        label="New name"
        initial={dialog?.type === "rename" ? nameOf(dialog.path) : ""}
        confirmLabel="Rename"
        testId="explorer-rename-dialog"
        onClose={() => setDialog(null)}
        onSubmit={async (name) => {
          if (dialog?.type !== "rename") return null;
          if (name === nameOf(dialog.path)) return "Choose a different name.";
          return await renameEntry(dialog.path, name);
        }}
      />
      <MoveDialog
        open={dialog?.type === "move" || dialog?.type === "copy"}
        mode={dialog?.type === "copy" ? "copy" : "move"}
        source={dialog?.type === "move" || dialog?.type === "copy" ? dialog.path : ""}
        kind={dialog?.type === "move" || dialog?.type === "copy" ? dialog.kind : "file"}
        directories={knownDirectories(tree.state)}
        initialDirectory={dialog?.type === "move" || dialog?.type === "copy" ? parentOf(dialog.path) : ""}
        onClose={() => setDialog(null)}
        onSubmit={async (destination) => (dialog?.type === "move" || dialog?.type === "copy" ? await moveOrCopy(dialog.type, dialog.path, destination) : null)}
      />
      <ConfirmDialog
        open={dialog?.type === "delete"}
        title={dialog?.type === "delete" && dialog.targets.length > 1 ? `Delete ${String(dialog.targets.length)} items?` : `Delete ${dialog?.type === "delete" ? nameOf(dialog.targets[0]?.path ?? "") : ""}?`}
        description={dialog?.type === "delete" ? deleteDescription(dialog.targets) : ""}
        confirmLabel="Delete"
        busy={busy}
        testId="explorer-delete-dialog"
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.type === "delete") void deleteEntries(dialog.targets);
        }}
      />
      <ConfirmDialog
        open={dialog?.type === "overwrite"}
        title="Overwrite the newer version on disk?"
        description="The file on disk was changed by someone else (the agent, the terminal or another tool). Overwriting replaces that change with your version. Compare first if you are unsure."
        confirmLabel="Overwrite"
        testId="explorer-overwrite-dialog"
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.type !== "overwrite") return;
          const path = dialog.path;
          setDialog(null);
          void docs.overwrite(path);
        }}
      />
      <ConfirmDialog
        open={dialog?.type === "upload-overwrite"}
        title="Replace existing files?"
        description={dialog?.type === "upload-overwrite" ? `Some of these files already exist in ${dialog.directory === "" ? "the workspace root" : dialog.directory}. Replacing them overwrites their contents.` : ""}
        confirmLabel="Replace"
        busy={busy}
        testId="explorer-upload-dialog"
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.type !== "upload-overwrite" || service === null) return;
          void sendUpload(service, dialog.directory, dialog.items, true);
        }}
      />
      <UnsavedDialog
        open={dialog?.type === "unsaved"}
        paths={dialog?.type === "unsaved" ? dialog.paths : []}
        {...(dialog?.type === "unsaved" && dialog.paths.length === 1 && dialog.closing.length === 1
          ? {
              onSave: () => {
                const path = dialog.paths[0] as string;
                setDialog(null);
                void docs.save(path).then((saved) => {
                  if (saved) docs.close([path]);
                });
              },
            }
          : {})}
        onCancel={() => setDialog(null)}
        onDiscard={() => {
          if (dialog?.type !== "unsaved") return;
          docs.close(dialog.closing);
          if (docs.tabs.tabs.length === dialog.closing.length) setStage("list");
          setDialog(null);
          notify(dialog.paths.length === 1 ? `Discarded unsaved changes to ${nameOf(dialog.paths[0] ?? "")}.` : `Discarded unsaved changes in ${String(dialog.paths.length)} files.`, "info");
        }}
      />
    </section>
  );
}
