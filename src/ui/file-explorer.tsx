/**
 * The file explorer and its read-only viewer (UI PRD §9.2, §9.3).
 * File operations are delegated to the parent; this component only presents controls.
 */

import { ArrowLeft, ChevronRight, File, FileCode, FileJson, FolderClosed, RefreshCw, Upload, Pencil, Trash2, Copy, Move, Download, FolderPlus, FilePlus, RotateCcw, Save, X, WrapText, Eye, Code, ListTree, Check } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { EditorView } from "@codemirror/view";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { python } from "@codemirror/lang-python";

import { IconButton } from "@/ui/components/icon-button";
import { looksLikeText, type FileTreeNode } from "@/ui/files-tree";
import { cn } from "@/lib/utils";

export interface FileExplorerProps {
  tree: readonly FileTreeNode[];
  changedPaths: ReadonlySet<string>;
  selectedPath: string | null;
  onSelect: (path: string) => void;
  unavailable?: string | null;
  error?: string | null;
  onRefresh?: () => void;
  viewer: ReactNode;
  className?: string;
  onCreateFile?: (path: string) => void;
  onCreateFolder?: (path: string) => void;
  onRename?: (path: string, newPath: string) => void;
  onDelete?: (path: string) => void;
  onDuplicate?: (path: string) => void;
  onMove?: (path: string, newPath: string) => void;
  onCopy?: (path: string, newPath: string) => void;
  onDownloadFile?: (path: string) => void;
  onDownloadFolderZip?: (path: string) => void;
  onUpload?: (directory: string, files: FileList) => void;
  onBackToTree?: () => void;
}

export function FileExplorer({
  tree, changedPaths, selectedPath, onSelect, unavailable = null, error = null,
  onRefresh, viewer, className, onCreateFile, onCreateFolder, onRename, onDelete,
  onDuplicate, onMove, onCopy, onDownloadFile, onDownloadFolderZip, onUpload, onBackToTree,
}: FileExplorerProps): ReactNode {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(["src"]));
  const [selectedDirectory, setSelectedDirectory] = useState<string | null>(null);
  const [contextPath, setContextPath] = useState<string | null>(null);
  const actionPath = selectedPath ?? selectedDirectory;
  const openContext = (path: string, isDirectory: boolean): void => {
    if (isDirectory) setSelectedDirectory(path); else { setSelectedDirectory(null); onSelect(path); }
    setContextPath(path);
  };
  const closeContext = (): void => setContextPath(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const folderUploadRef = useRef<HTMLInputElement | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggered = useRef(false);
  const clearLongPress = (): void => {
    if (longPressTimer.current !== null) window.clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
  };
  const startLongPress = (callback: () => void): void => {
    clearLongPress();
    longPressTimer.current = window.setTimeout(() => { longPressTriggered.current = true; callback(); }, 550);
  };
  useEffect(() => clearLongPress, []);
  const toggle = (path: string): void => setOpen((current) => {
    const next = new Set(current);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });
  const askPath = (label: string, initial = ""): string | null => {
    const value = window.prompt(label, initial);
    return value?.trim() || null;
  };
  const parentOf = (path: string): string => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const baseName = (path: string): string => path.split("/").at(-1) ?? path;
  const operation = (label: string, callback?: (path: string, destination: string) => void) => {
    if (actionPath === null || callback === undefined) return;
    const destination = askPath(label, `${parentOf(actionPath)}${parentOf(actionPath) ? "/" : ""}${baseName(actionPath)}`);
    if (destination !== null) callback(actionPath, destination);
  };
  const isDirectoryPath = (path: string): boolean => {
    const find = (nodes: readonly FileTreeNode[]): boolean | null => {
      for (const node of nodes) {
        if (node.path === path) return node.kind === "directory";
        if (node.kind === "directory") { const nested = find(node.children); if (nested !== null) return nested; }
      }
      return null;
    };
    return find(tree) === true;
  };
  const renderNodes = (nodes: readonly FileTreeNode[], depth: number): ReactNode => nodes.map((node) => {
    const isOpen = open.has(node.path);
    const changed = changedPaths.has(node.path);
    if (node.kind === "directory") return (
      <li key={node.path} role="none"><div className="flex items-center">
        <button type="button" role="treeitem" aria-expanded={isOpen} data-testid="file-tree-dir" data-path={node.path} onClick={() => { if (longPressTriggered.current) { longPressTriggered.current = false; return; } setSelectedDirectory(node.path); toggle(node.path); }} onContextMenu={(event) => { event.preventDefault(); openContext(node.path, true); }} onPointerDown={(event) => { if (event.pointerType === "touch" || event.pointerType === "pen") startLongPress(() => openContext(node.path, true)); }} onPointerUp={clearLongPress} onPointerMove={clearLongPress} onPointerLeave={clearLongPress} onPointerCancel={clearLongPress} style={{ paddingLeft: `${String(depth * 12 + 6)}px` }} className="hover:bg-muted/60 flex min-h-10 min-w-0 flex-1 items-center gap-1 rounded px-2 py-2 text-left text-[12.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:min-h-7 lg:py-0.5">
          <ChevronRight aria-hidden="true" className={cn("text-muted-foreground size-3.5 shrink-0 transition-transform", isOpen && "rotate-90")} />
          <FolderClosed aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" /><span className="truncate">{node.name}</span>{changed ? <ChangedDot /> : null}
        </button>
        {onDownloadFolderZip ? <Action label={`Download ${node.name} as ZIP`} onClick={() => onDownloadFolderZip(node.path)}><Download /></Action> : null}
      </div>{isOpen ? <ul role="group" className="space-y-px">{renderNodes(node.children, depth + 1)}</ul> : null}</li>
    );
    const selected = node.path === selectedPath;
    return <li key={node.path} role="none"><div className="flex items-center">
      <button type="button" role="treeitem" aria-selected={selected} data-testid="file-tree-file" data-path={node.path} onClick={() => { if (longPressTriggered.current) { longPressTriggered.current = false; return; } onSelect(node.path); }} onContextMenu={(event) => { event.preventDefault(); openContext(node.path, false); }} onPointerDown={(event) => { if (event.pointerType === "touch" || event.pointerType === "pen") startLongPress(() => openContext(node.path, false)); }} onPointerUp={clearLongPress} onPointerMove={clearLongPress} onPointerLeave={clearLongPress} onPointerCancel={clearLongPress} style={{ paddingLeft: `${String(depth * 12 + 20)}px` }} className={cn("flex min-h-10 min-w-0 flex-1 items-center gap-1 rounded px-2 py-2 text-left text-[12.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:min-h-7 lg:py-0.5", selected ? "bg-primary/10 text-foreground" : "hover:bg-muted/60")}>
        <FileGlyph path={node.path} /><span className="truncate">{node.name}</span>{changed ? <ChangedDot /> : null}
      </button>{onDownloadFile ? <Action label={`Download ${node.name}`} onClick={() => onDownloadFile(node.path)}><Download /></Action> : null}
    </div></li>;
  });
  return <div data-testid="file-explorer" data-mobile-view={selectedPath === null ? "tree" : "viewer"} className={cn("flex min-h-0 min-w-0 max-w-full flex-1 flex-col gap-1 overflow-x-hidden", className)}>
    <div className="flex items-center justify-between gap-1 px-0.5"><h3 className="text-muted-foreground text-[10px] font-semibold tracking-[0.1em] uppercase">Files</h3>
      <div data-testid="file-explorer-toolbar" className={cn("flex max-w-full flex-wrap items-center justify-end gap-1", selectedPath !== null && "max-[1023px]:hidden")}>
        {onCreateFile ? <Action label="Create file" onClick={() => { const p = askPath("New file path"); if (p) onCreateFile(p); }}><FilePlus /></Action> : null}
        {onCreateFolder ? <Action label="Create folder" onClick={() => { const p = askPath("New folder path"); if (p) onCreateFolder(p); }}><FolderPlus /></Action> : null}
        {onUpload ? <><input ref={uploadRef} type="file" multiple className="sr-only" aria-label="Choose files to upload" onChange={(e) => { if (e.currentTarget.files?.length) onUpload("", e.currentTarget.files); e.currentTarget.value = ""; }} /><input ref={(element) => { folderUploadRef.current = element; element?.setAttribute("webkitdirectory", ""); }} type="file" multiple className="sr-only" aria-label="Choose a folder to upload" onChange={(e) => { if (e.currentTarget.files?.length) onUpload("", e.currentTarget.files); e.currentTarget.value = ""; }} /><Action label="Upload files" onClick={() => uploadRef.current?.click()}><Upload /></Action><Action label="Upload folder" onClick={() => folderUploadRef.current?.click()}><FolderClosed /></Action></> : null}
        {actionPath && onRename ? <Action label="Rename selected" onClick={() => { const p = askPath("New name", baseName(actionPath)); if (p && window.confirm(`Rename ${actionPath} to ${p}?`)) onRename(actionPath, p); }}><Pencil /></Action> : null}
        {actionPath && onDelete ? <Action label="Delete selected" onClick={() => { if (window.confirm(`Delete ${actionPath} and its contents?`)) onDelete(actionPath); }}><Trash2 /></Action> : null}
        {actionPath && onDuplicate ? <Action label="Duplicate selected" onClick={() => onDuplicate(actionPath)}><Copy /></Action> : null}
        {actionPath && onMove ? <Action label="Move selected" onClick={() => { if (window.confirm(`Move ${actionPath}?`)) operation("Move to path", onMove); }}><Move /></Action> : null}
        {actionPath && onCopy ? <Action label="Copy selected to path" onClick={() => operation("Copy to path", onCopy)}><Copy /></Action> : null}
        {onRefresh ? <IconButton testId="file-explorer-refresh" label="Re-list the workspace" hint="Refresh the file tree" tone="muted" onClick={onRefresh}><RefreshCw aria-hidden="true" className="size-3.5" /></IconButton> : null}
      </div>
    </div>
    {contextPath !== null ? <div role="menu" aria-label={`Actions for ${contextPath}`} data-testid="file-context-menu" className="mx-1 flex flex-wrap gap-1 rounded-md border bg-popover p-2 shadow-md">
      <span className="sr-only">Actions for {contextPath}</span>
      {onRename ? <button type="button" role="menuitem" className="min-h-11 rounded px-3 text-sm hover:bg-muted" onClick={() => { const name = askPath("New name", baseName(contextPath)); if (name && window.confirm(`Rename ${contextPath} to ${name}?`)) onRename(contextPath, name); closeContext(); }}>Rename</button> : null}
      {onDelete ? <button type="button" role="menuitem" className="min-h-11 rounded px-3 text-sm text-destructive hover:bg-muted" onClick={() => { if (window.confirm(`Delete ${contextPath} and its contents?`)) onDelete(contextPath); closeContext(); }}>Delete</button> : null}
      {onDuplicate ? <button type="button" role="menuitem" className="min-h-11 rounded px-3 text-sm hover:bg-muted" onClick={() => { onDuplicate(contextPath); closeContext(); }}>Duplicate</button> : null}
      {onMove ? <button type="button" role="menuitem" className="min-h-11 rounded px-3 text-sm hover:bg-muted" onClick={() => { const destination = askPath("Move to path", contextPath); if (destination && window.confirm(`Move ${contextPath}?`)) onMove(contextPath, destination); closeContext(); }}>Move</button> : null}
      {onCopy ? <button type="button" role="menuitem" className="min-h-11 rounded px-3 text-sm hover:bg-muted" onClick={() => { const destination = askPath("Copy to path", contextPath); if (destination) onCopy(contextPath, destination); closeContext(); }}>Copy</button> : null}
      {onDownloadFile && !isDirectoryPath(contextPath) ? <button type="button" role="menuitem" className="min-h-11 rounded px-3 text-sm hover:bg-muted" onClick={() => { onDownloadFile(contextPath); closeContext(); }}>Download</button> : null}
      {onDownloadFolderZip && isDirectoryPath(contextPath) ? <button type="button" role="menuitem" className="min-h-11 rounded px-3 text-sm hover:bg-muted" onClick={() => { onDownloadFolderZip(contextPath); closeContext(); }}>Download ZIP</button> : null}
      <button type="button" role="menuitem" className="min-h-11 rounded px-3 text-sm hover:bg-muted" onClick={closeContext}>Close</button>
    </div> : null}
    {unavailable !== null ? <p data-testid="file-explorer-unavailable" className="text-muted-foreground px-1 text-[11.5px]">{unavailable}</p> : tree.length === 0 ? <p data-testid="file-explorer-empty" className="text-muted-foreground px-1 text-[11.5px]">{error !== null ? `The workspace could not be listed: ${error}` : "The workspace is empty. Files appear here when the agent writes them."}</p> : <ul role="tree" aria-label="Project files" data-testid="file-tree" className={cn("min-h-0 min-w-0 flex-1 space-y-px overflow-y-auto overscroll-y-contain pr-0.5", selectedPath !== null && "max-[1023px]:hidden")}>{renderNodes(tree, 0)}</ul>}
    <div className={cn("min-w-0 flex-1", selectedPath === null && "max-[1023px]:hidden")}>
      {selectedPath !== null ? <button type="button" data-testid="file-viewer-back" onClick={onBackToTree} className="mb-1 inline-flex min-h-11 w-full items-center gap-2 rounded-md border px-3 text-left text-sm font-medium hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:hidden"><ArrowLeft aria-hidden="true" className="size-4" /> All files</button> : null}
      {viewer}
    </div>
  </div>;
}

function Action({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }): ReactNode {
  return <button type="button" aria-label={label} title={label} onClick={onClick} className="text-muted-foreground hover:text-foreground flex min-h-11 min-w-11 items-center justify-center rounded p-2 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:min-h-8 lg:min-w-8 lg:p-1 [&>svg]:size-4 lg:[&>svg]:size-3.5">{children}</button>;
}
function ChangedDot(): ReactNode { return <span data-testid="file-changed-dot" role="img" aria-label="Changed recently" title="Changed since the explorer started watching" className="ml-auto size-1.5 shrink-0 rounded-full bg-warning" />; }
function FileGlyph({ path }: { path: string }): ReactNode {
  const lower = path.toLowerCase();
  if (lower.endsWith(".json")) return <FileJson aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />;
  if (looksLikeText(path) && /\.(ts|tsx|js|jsx|css|html|md|vue|svelte)$/.test(lower)) return <FileCode aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />;
  return <File aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />;
}

export interface FileViewerProps {
  path: string | null;
  text: string | null;
  note: string | null;
  sizeBytes?: number | null;
  imageUrl?: string | null;
  loading?: boolean;
  onCopy?: () => void;
  onDownload?: (path: string) => void;
  onSave?: (path: string, expectedText: string, content: string) => Promise<void>;
  onReload?: (path: string) => void;
  manualChange?: boolean;
}
export const FILE_VIEWER_LIMIT_BYTES = 512 * 1024;
export function FileViewer({ path, text, note, sizeBytes = null, imageUrl = null, loading = false, onSave, onReload, onDownload, manualChange = false }: FileViewerProps): ReactNode {
  const [editing, setEditing] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [markdownRendered, setMarkdownRendered] = useState(false);
  const [jsonTree, setJsonTree] = useState(false);
  const [draft, setDraft] = useState("");
  const [baseText, setBaseText] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const editorTheme = typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light";
  useEffect(() => {
    setEditing(false);
    setDraft(text ?? "");
    setBaseText(text ?? "");
    setSaveError(null);
  }, [path, text]);
  if (path === null) return <div data-testid="file-viewer-empty" className="bg-muted/30 border-border rounded-lg border border-dashed px-3 py-4 text-center"><p className="text-[12px] font-medium">Select a file to read it</p><p className="text-muted-foreground mt-0.5 text-[11.5px]">The file viewer is read-only: the agent writes, you review.</p></div>;
  const dirty = editing && draft !== baseText;
  const save = async (): Promise<void> => {
    if (!onSave || !dirty) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(path, baseText, draft);
      setBaseText(draft);
      setEditing(false);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally { setSaving(false); }
  };
  const revert = (): void => { setDraft(baseText); setSaveError(null); };
  return <div data-testid="file-viewer" className="flex min-h-[7rem] flex-col overflow-hidden rounded-lg border">
    <div className="bg-muted/50 flex items-center justify-between gap-2 border-b px-2 py-1">
      <div className="min-w-0 flex-1"><span className="block truncate font-mono text-[11px]" title={path}>{path}</span><span className="text-muted-foreground block truncate text-[9px]">{languageForPath(path)}{sizeBytes === null ? "" : ` · ${formatBytes(sizeBytes)}`} · {path}</span></div>
      {manualChange ? <span data-testid="manual-change-badge" className="text-[10px] text-sky-700">Manual change</span> : null}
      <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
        {dirty ? <span data-testid="file-editor-dirty" className="text-amber-700 text-[10px]">Unsaved changes</span> : null}
        {!editing && text !== null && onSave ? <IconButton label="Enable editing" testId="file-editor-enable" onClick={() => { setDraft(text); setBaseText(text); setEditing(true); }} className="min-h-11 min-w-11 lg:min-h-8 lg:min-w-8"><Pencil /></IconButton> : null}
        {editing ? <>
          <IconButton label="Revert changes" testId="file-editor-revert" disabled={!dirty || saving} onClick={revert} className="min-h-11 min-w-11 lg:min-h-8 lg:min-w-8"><RotateCcw /></IconButton>
          <IconButton label={saving ? "Saving changes" : "Save changes"} testId="file-editor-save" disabled={!dirty || saving} onClick={() => { void save(); }} className="min-h-11 min-w-11 lg:min-h-8 lg:min-w-8">{saving ? <Check /> : <Save />}</IconButton>
          <IconButton label="Cancel editing" onClick={() => { setDraft(baseText); setEditing(false); setSaveError(null); }} className="min-h-11 min-w-11 lg:min-h-8 lg:min-w-8"><X /></IconButton>
        </> : <>
          <IconButton label={wrap ? "Disable line wrapping" : "Enable line wrapping"} onClick={() => setWrap((value) => !value)} className="min-h-11 min-w-11 lg:min-h-8 lg:min-w-8"><WrapText /></IconButton>
          {/\.md$/i.test(path) && text !== null ? <IconButton label={markdownRendered ? "Show Markdown source" : "Preview Markdown"} onClick={() => setMarkdownRendered((value) => !value)} className="min-h-11 min-w-11 lg:min-h-8 lg:min-w-8">{markdownRendered ? <Code /> : <Eye />}</IconButton> : null}
          {/\.json$/i.test(path) && text !== null ? <IconButton label={jsonTree ? "Show JSON source" : "Show JSON tree"} onClick={() => setJsonTree((value) => !value)} className="min-h-11 min-w-11 lg:min-h-8 lg:min-w-8"><ListTree /></IconButton> : null}
          <CopyButton text={text} />
          {onDownload ? <IconButton label="Download file" onClick={() => onDownload(path)} className="min-h-11 min-w-11 lg:min-h-8 lg:min-w-8"><Download /></IconButton> : null}
        </>}
      </div>
    </div>
      <nav aria-label="File path" data-testid="file-breadcrumbs" className="min-w-0 overflow-x-auto border-b px-2 py-1 [scrollbar-width:thin]">
        <ol className="flex w-max min-w-full items-center gap-1 whitespace-nowrap text-[10px]">
          {path.split("/").filter(Boolean).map((part, index, parts) => <li key={`${index}-${part}`} className="flex shrink-0 items-center gap-1">
            {index > 0 ? <ChevronRight aria-hidden="true" className="size-3 text-muted-foreground" /> : null}
            <span aria-current={index === parts.length - 1 ? "page" : undefined} className={index === parts.length - 1 ? "font-medium" : "text-muted-foreground"}>{part}</span>
          </li>)}
        </ol>
      </nav>
      {loading ? <p className="text-muted-foreground px-2 py-2 font-mono text-[11.5px]">Reading…</p> : note !== null ? <p data-testid="file-viewer-note" className="text-muted-foreground px-2 py-2 text-[11.5px]">{note}</p> : imageUrl !== null ? <img data-testid="file-viewer-image" src={imageUrl} alt={`Preview of ${path}`} className="max-h-56 max-w-full object-contain p-2" /> : editing ? <div className="min-h-[10rem] flex-1" data-testid="file-editor">
      <CodeMirror
        theme={editorTheme}
        aria-label={`Edit ${path}`}
        value={draft}
        height="10rem"
        extensions={[javascript()]}
        basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true }}
        onChange={(value) => { setDraft(value); setSaveError(null); }}
        className="text-[11px]"
      />
      <p className="text-muted-foreground border-t px-2 py-1 text-[10px]">CodeMirror editor · manual editing is explicitly enabled.</p>
      {saveError ? <div role="alert" data-testid="file-editor-conflict" className="border-t bg-destructive/10 px-2 py-2 text-[11px]">{saveError}{onReload ? <button type="button" className="ml-2 underline" onClick={() => onReload(path)}>Reload latest</button> : null}</div> : null}
    </div> : markdownRendered && text !== null ? <MarkdownPreview source={text} /> : jsonTree && text !== null ? <JsonTree source={text} /> : <CodeMirror theme={editorTheme} value={text ?? ""} readOnly editable={false} height="14rem" extensions={[...languageExtensions(path), ...(wrap ? [EditorView.lineWrapping] : [])]} basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: false }} className="text-[11px]" />}
  </div>;
}
function languageForPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  return ({ ts: "TypeScript", tsx: "TypeScript JSX", js: "JavaScript", jsx: "JavaScript JSX", json: "JSON", md: "Markdown", css: "CSS", html: "HTML", py: "Python" } as Record<string, string>)[ext ?? ""] ?? "Plain text";
}
function languageExtensions(path: string) {
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext === "json") return [json()];
  if (ext === "md" || ext === "markdown") return [markdown()];
  if (ext === "css") return [css()];
  if (ext === "html" || ext === "htm") return [html()];
  if (ext === "py") return [python()];
  if (["js", "jsx", "ts", "tsx", "mjs", "cjs"].includes(ext ?? "")) return [javascript({ typescript: ["ts", "tsx"].includes(ext ?? ""), jsx: ["jsx", "tsx"].includes(ext ?? "") })];
  return [];
}
function formatBytes(bytes: number): string { return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`; }
function MarkdownPreview({ source }: { source: string }): ReactNode {
  return <article data-testid="markdown-preview" className="max-h-56 overflow-auto p-3 text-[12px] leading-relaxed">{source.split(/\n\s*\n/).map((block, index) => {
    const heading = /^(#{1,6})\s+(.+)$/.exec(block);
    if (heading) { const Tag = `h${heading[1]!.length}` as "h1"; return <Tag key={index} className="my-2 font-semibold">{heading[2]}</Tag>; }
    return <p key={index} className="my-2 whitespace-pre-wrap">{block.replace(/^[-*] /gm, "• ")}</p>;
  })}</article>;
}
function JsonTree({ source }: { source: string }): ReactNode {
  try { return <pre data-testid="json-tree" className="max-h-56 overflow-auto p-2 font-mono text-[11px]">{renderJson(JSON.parse(source), "root")}</pre>; }
  catch { return <p role="alert" className="p-2 text-[11px]">Invalid JSON; switch to Source to inspect it.</p>; }
}
function renderJson(value: unknown, key: string): ReactNode {
  if (value !== null && typeof value === "object") return <details key={key} open><summary>{key} {Array.isArray(value) ? `[${value.length}]` : `{${Object.keys(value).length}}`}</summary><div className="pl-4">{Object.entries(value).map(([k, v]) => renderJson(v, k))}</div></details>;
  return <div key={key}><strong>{key}: </strong>{JSON.stringify(value)}</div>;
}
function CopyButton({ text }: { text: string | null }): ReactNode {
  const [copied, setCopied] = useState(false);
  if (text === null) return null;
  const copy = () => { void (async () => { try { if (navigator.clipboard !== undefined) await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* Do not announce a refused copy. */ } })(); };
  return <IconButton label={copied ? "Copied" : "Copy the file's contents"} testId="file-viewer-copy" onClick={copy} className="min-h-11 min-w-11 lg:min-h-8 lg:min-w-8">{copied ? <Check /> : <Copy />}</IconButton>;
}
