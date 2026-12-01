/**
 * The file explorer and its read-only viewer (UI PRD §9.2, §9.3).
 * File operations are delegated to the parent; this component only presents controls.
 */

import { ChevronRight, File, FileCode, FileJson, FolderClosed, RefreshCw, Upload, Pencil, Trash2, Copy, Move, Download, FolderPlus, FilePlus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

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
}

export function FileExplorer({
  tree, changedPaths, selectedPath, onSelect, unavailable = null, error = null,
  onRefresh, viewer, className, onCreateFile, onCreateFolder, onRename, onDelete,
  onDuplicate, onMove, onCopy, onDownloadFile, onDownloadFolderZip, onUpload,
}: FileExplorerProps): ReactNode {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(["src"]));
  const [selectedDirectory, setSelectedDirectory] = useState<string | null>(null);
  const actionPath = selectedPath ?? selectedDirectory;
  const uploadRef = useRef<HTMLInputElement>(null);
  const folderUploadRef = useRef<HTMLInputElement>(null);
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
  const renderNodes = (nodes: readonly FileTreeNode[], depth: number): ReactNode => nodes.map((node) => {
    const isOpen = open.has(node.path);
    const changed = changedPaths.has(node.path);
    if (node.kind === "directory") return (
      <li key={node.path} role="none"><div className="flex items-center">
        <button type="button" role="treeitem" aria-expanded={isOpen} data-testid="file-tree-dir" data-path={node.path} onClick={() => { setSelectedDirectory(node.path); toggle(node.path); }} style={{ paddingLeft: `${String(depth * 12 + 6)}px` }} className="hover:bg-muted/60 flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-0.5 text-left text-[12.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <ChevronRight aria-hidden="true" className={cn("text-muted-foreground size-3.5 shrink-0 transition-transform", isOpen && "rotate-90")} />
          <FolderClosed aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" /><span className="truncate">{node.name}</span>{changed ? <ChangedDot /> : null}
        </button>
        {onDownloadFolderZip ? <Action label={`Download ${node.name} as ZIP`} onClick={() => onDownloadFolderZip(node.path)}><Download /></Action> : null}
      </div>{isOpen ? <ul role="group" className="space-y-px">{renderNodes(node.children, depth + 1)}</ul> : null}</li>
    );
    const selected = node.path === selectedPath;
    return <li key={node.path} role="none"><div className="flex items-center">
      <button type="button" role="treeitem" aria-selected={selected} data-testid="file-tree-file" data-path={node.path} onClick={() => onSelect(node.path)} style={{ paddingLeft: `${String(depth * 12 + 20)}px` }} className={cn("flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-0.5 text-left text-[12.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50", selected ? "bg-primary/10 text-foreground" : "hover:bg-muted/60")}>
        <FileGlyph path={node.path} /><span className="truncate">{node.name}</span>{changed ? <ChangedDot /> : null}
      </button>{onDownloadFile ? <Action label={`Download ${node.name}`} onClick={() => onDownloadFile(node.path)}><Download /></Action> : null}
    </div></li>;
  });
  return <div data-testid="file-explorer" className={cn("flex min-h-0 flex-1 flex-col gap-1", className)}>
    <div className="flex items-center justify-between gap-1 px-0.5"><h3 className="text-muted-foreground text-[10px] font-semibold tracking-[0.1em] uppercase">Files</h3>
      <div className="flex items-center gap-0.5">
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
    {unavailable !== null ? <p data-testid="file-explorer-unavailable" className="text-muted-foreground px-1 text-[11.5px]">{unavailable}</p> : tree.length === 0 ? <p data-testid="file-explorer-empty" className="text-muted-foreground px-1 text-[11.5px]">{error !== null ? `The workspace could not be listed: ${error}` : "The workspace is empty. Files appear here when the agent writes them."}</p> : <ul role="tree" aria-label="Project files" data-testid="file-tree" className="min-h-0 flex-1 space-y-px overflow-y-auto pr-0.5">{renderNodes(tree, 0)}</ul>}
    {viewer}
  </div>;
}

function Action({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }): ReactNode {
  return <button type="button" aria-label={label} title={label} onClick={onClick} className="text-muted-foreground hover:text-foreground rounded p-1 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&>svg]:size-3.5">{children}</button>;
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
  loading?: boolean;
  onCopy?: () => void;
  onSave?: (path: string, expectedText: string, content: string) => Promise<void>;
  onReload?: (path: string) => void;
  manualChange?: boolean;
}
export const FILE_VIEWER_LIMIT_BYTES = 512 * 1024;
export function FileViewer({ path, text, note, loading = false, onSave, onReload, manualChange = false }: FileViewerProps): ReactNode {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [baseText, setBaseText] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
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
      <span className="truncate font-mono text-[11px]" title={path}>{path}</span>
      {manualChange ? <span data-testid="manual-change-badge" className="text-[10px] text-sky-700">Manual change</span> : null}
      <div className="flex shrink-0 items-center gap-2">
        {dirty ? <span data-testid="file-editor-dirty" className="text-amber-700 text-[10px]">Unsaved changes</span> : null}
        {!editing && text !== null && onSave ? <button type="button" data-testid="file-editor-enable" onClick={() => { setDraft(text); setBaseText(text); setEditing(true); }}>Enable editing</button> : null}
        {editing ? <><button type="button" data-testid="file-editor-revert" disabled={!dirty || saving} onClick={revert}>Revert</button><button type="button" data-testid="file-editor-save" disabled={!dirty || saving} onClick={() => { void save(); }}>{saving ? "Saving…" : "Save"}</button><button type="button" onClick={() => { setDraft(baseText); setEditing(false); setSaveError(null); }}>Cancel</button></> : <CopyButton text={text} />}
      </div>
    </div>
    {loading ? <p className="text-muted-foreground px-2 py-2 font-mono text-[11.5px]">Reading…</p> : note !== null ? <p data-testid="file-viewer-note" className="text-muted-foreground px-2 py-2 text-[11.5px]">{note}</p> : editing ? <div className="relative min-h-[10rem] flex-1">
      <pre aria-hidden="true" className="pointer-events-none absolute inset-0 m-0 overflow-auto whitespace-pre-wrap break-words p-2 font-mono text-[11px] leading-relaxed"><code>{highlightSource(draft)}</code></pre>
      <textarea aria-label={`Edit ${path}`} data-testid="file-editor-input" spellCheck={false} value={draft} onChange={(event) => { setDraft(event.currentTarget.value); setSaveError(null); }} className="relative min-h-[10rem] w-full resize-y overflow-auto bg-transparent p-2 font-mono text-[11px] leading-relaxed text-transparent caret-foreground selection:bg-primary/25 focus-visible:outline-none" />
      <p className="text-muted-foreground border-t px-2 py-1 text-[10px]">Basic editor · syntax colors are approximate; manual editing is explicitly enabled.</p>
      {saveError ? <div role="alert" data-testid="file-editor-conflict" className="border-t bg-destructive/10 px-2 py-2 text-[11px]">{saveError}{onReload ? <button type="button" className="ml-2 underline" onClick={() => onReload(path)}>Reload latest</button> : null}</div> : null}
    </div> : <pre className="bg-muted/30 max-h-56 overflow-auto p-2 font-mono text-[11px] leading-relaxed"><code>{text ?? ""}</code></pre>}
  </div>;
}
function highlightSource(source: string): ReactNode {
  const token = /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|if|else|class|export|import|from|async|await|true|false|null|undefined)\b|\b\d+(?:\.\d+)?\b)/g;
  const pieces: ReactNode[] = [];
  let last = 0;
  for (const match of source.matchAll(token)) {
    const index = match.index ?? 0;
    if (index > last) pieces.push(source.slice(last, index));
    const value = match[0];
    const color = value.startsWith("//") || value.startsWith("/*") ? "text-emerald-700" : /^["'`]/.test(value) ? "text-amber-700" : /^\d/.test(value) ? "text-violet-700" : "text-sky-700";
    pieces.push(<span key={index} className={color}>{value}</span>);
    last = index + value.length;
  }
  if (last < source.length) pieces.push(source.slice(last));
  return pieces;
}
function CopyButton({ text }: { text: string | null }): ReactNode {
  const [copied, setCopied] = useState(false);
  if (text === null) return null;
  const copy = () => { void (async () => { try { if (navigator.clipboard !== undefined) await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* Do not announce a refused copy. */ } })(); };
  return <button type="button" data-testid="file-viewer-copy" onClick={copy} aria-label={copied ? "Copied" : "Copy the file's contents"} className="text-muted-foreground hover:text-foreground shrink-0 rounded px-1 py-0.5 font-mono text-[10.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">{copied ? "Copied" : "Copy"}</button>;
}
