/**
 * The Explorer's right-hand pane: the tab strip, the open file's metadata, its state banners
 * (conflict, changed on disk, deleted, save failed), the editor or preview, and the file's
 * actions (PRD 06 §6.6–§6.8, §6.10, §6.11). State lives in `use-documents.ts`; this file renders
 * it and forwards intent.
 */

import { useRef, useState, type ReactNode } from "react";
import type { EditorView } from "@codemirror/view";
import { ArrowLeft, Code, Download, Eye, GitCompare, MessageSquarePlus, MoreHorizontal, Paperclip, RotateCcw, Save, Search, WrapText, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";
import type { TabsState } from "@/ui/explorer/editor-tabs";
import { canSave, isDirty, type EditorDocument } from "@/ui/explorer/save-state";
import { previewKindFor } from "@/ui/explorer/file-kind";
import { nameOf } from "@/ui/explorer/paths";
import { CodeEditor, openFind } from "@/ui/explorer/editor";
import type { EditorPreferences } from "@/ui/editor-preferences";
import { MetadataBar } from "@/ui/explorer/metadata-bar";
import { DiffView } from "@/ui/explorer/diff-view";
import { ImagePreview, JsonPreview, MarkdownPreview, UnsupportedPreview } from "@/ui/explorer/preview";
import { ContextMenu, type MenuPosition } from "@/ui/explorer/context-menu";
import { FileIcon } from "@/ui/explorer/file-tree";

const TAB_MIME = "application/x-larpable-explorer-tab";

export type CloseAction = "close" | "others" | "right" | "all";

export interface EditorPaneProps {
  tabs: TabsState;
  docs: ReadonlyMap<string, EditorDocument>;
  wordWrap: boolean;
  /**
   * The editor's appearance (`editor-preferences.ts`). Passed straight through to `CodeEditor`:
   * the pane renders controls and content, it does not own the preferences.
   */
  editor: EditorPreferences;
  composerAvailable: boolean;
  onWordWrap: (value: boolean) => void;
  onActivate: (path: string) => void;
  onClose: (action: CloseAction, path: string | null) => void;
  onMoveTab: (from: number, to: number) => void;
  onEdit: (path: string, text: string) => void;
  onSave: (path: string) => void;
  onRevert: (path: string) => void;
  onReload: (path: string) => void;
  onOverwrite: (path: string) => void;
  onCompare: (path: string) => void;
  onDownload: (path: string) => void;
  onAddToComposer: (path: string) => void;
  onAskAI: (path: string) => void;
  onLineShown: (path: string) => void;
  onBack: () => void;
}

export function EditorPane(props: EditorPaneProps): ReactNode {
  const { tabs, docs, onActivate, onClose, onMoveTab, onBack } = props;
  const active = tabs.active === null ? undefined : docs.get(tabs.active);
  const [menu, setMenu] = useState<{ path: string; position: MenuPosition } | null>(null);
  const tabList = useRef<HTMLDivElement | null>(null);

  const focusTab = (index: number) => {
    const target = tabs.tabs[(index + tabs.tabs.length) % tabs.tabs.length];
    if (target === undefined) return;
    onActivate(target);
    requestAnimationFrame(() => {
      Array.from(tabList.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []).find((element) => element.dataset.path === target)?.focus();
    });
  };

  return (
    <section aria-label="Editor" data-testid="explorer-editor-pane" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-w-0 items-center gap-1 border-b">
        <IconButton label="Back to files" testId="explorer-back" tone="nav" onClick={onBack} className="@3xl/explorer:hidden ml-0.5">
          <ArrowLeft aria-hidden="true" />
        </IconButton>
        {tabs.tabs.length > 0 ? (
          <div ref={tabList} role="tablist" aria-label="Open files" data-testid="explorer-tabs" className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:thin]">
            {tabs.tabs.map((path, index) => {
              const doc = docs.get(path);
              const selected = path === tabs.active;
              const dirty = doc !== undefined && isDirty(doc);
              const gone = doc?.status === "deleted" || doc?.status === "unavailable";
              return (
                <div
                  key={path}
                  role="presentation"
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData(TAB_MIME, String(index));
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onDragOver={(event) => {
                    if (Array.from(event.dataTransfer.types).includes(TAB_MIME)) event.preventDefault();
                  }}
                  onDrop={(event) => {
                    const from = Number(event.dataTransfer.getData(TAB_MIME));
                    if (!Number.isInteger(from)) return;
                    event.preventDefault();
                    onMoveTab(from, index);
                  }}
                  onAuxClick={(event) => {
                    if (event.button === 1) onClose("close", path);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({ path, position: { x: event.clientX, y: event.clientY } });
                  }}
                  className={cn("group flex max-w-48 shrink-0 items-center border-r", selected ? "bg-background" : "bg-muted/30")}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    data-testid="explorer-tab"
                    data-path={path}
                    data-dirty={dirty ? "true" : undefined}
                    data-preview={tabs.preview === path ? "true" : undefined}
                    title={path}
                    onClick={() => onActivate(path)}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowRight") {
                        event.preventDefault();
                        focusTab(index + 1);
                      } else if (event.key === "ArrowLeft") {
                        event.preventDefault();
                        focusTab(index - 1);
                      } else if (event.key === "Delete") {
                        event.preventDefault();
                        onClose("close", path);
                      } else if (event.key === "F10" && event.shiftKey) {
                        event.preventDefault();
                        setMenu({ path, position: { anchor: event.currentTarget } });
                      }
                    }}
                    className={cn(
                      "flex min-h-8 min-w-0 items-center gap-1.5 pr-1 pl-2 text-[12px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset max-lg:min-h-11",
                      selected ? "text-foreground" : "text-muted-foreground",
                      tabs.preview === path && "italic",
                      gone && "line-through",
                    )}
                  >
                    <FileIcon path={path} kind="file" />
                    <span className="truncate">{nameOf(path)}</span>
                    {dirty ? (
                      <span role="img" aria-label="unsaved" className="bg-warning size-2 shrink-0 rounded-full" />
                    ) : null}
                  </button>
                  <button
                    type="button"
                    aria-label={`Close ${nameOf(path)}`}
                    title={`Close ${path}`}
                    data-testid="explorer-tab-close"
                    data-path={path}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => onClose("close", path)}
                    className="text-muted-foreground hover:bg-accent hover:text-foreground mr-0.5 flex size-6 shrink-0 items-center justify-center rounded outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:size-9"
                  >
                    <X aria-hidden="true" className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex-1" />
        )}
        {tabs.tabs.length > 0 ? (
          <IconButton
            label="Tab actions"
            testId="explorer-tab-menu"
            onClick={(event) => setMenu({ path: tabs.active ?? tabs.tabs[0] ?? "", position: { anchor: event.currentTarget } })}
            className="mr-0.5"
          >
            <MoreHorizontal aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>
      <ContextMenu
        open={menu !== null}
        label={menu === null ? "Tab actions" : `Actions for the ${nameOf(menu.path)} tab`}
        position={menu?.position ?? null}
        testId="explorer-tab-actions"
        items={[
          { id: "close", label: "Close" },
          { id: "others", label: "Close others", disabled: tabs.tabs.length < 2 },
          { id: "right", label: "Close tabs to the right", disabled: menu === null || tabs.tabs.indexOf(menu.path) === tabs.tabs.length - 1 },
          { id: "all", label: "Close all" },
          { id: "left", label: "Move tab left", separated: true, disabled: menu === null || tabs.tabs.indexOf(menu.path) <= 0 },
          { id: "move-right", label: "Move tab right", disabled: menu === null || tabs.tabs.indexOf(menu.path) === tabs.tabs.length - 1 },
        ]}
        onClose={() => setMenu(null)}
        onSelect={(id) => {
          if (menu === null) return;
          const index = tabs.tabs.indexOf(menu.path);
          if (id === "left") onMoveTab(index, index - 1);
          else if (id === "move-right") onMoveTab(index, index + 1);
          else onClose(id as CloseAction, menu.path);
        }}
      />
      {active === undefined ? (
        <div data-testid="explorer-editor-empty" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-6 text-center">
          <p className="text-[13px] font-medium">No file open</p>
          <p className="text-muted-foreground text-[12px]">Choose a file in the tree, search for one, or open one the agent mentions.</p>
        </div>
      ) : (
        <DocumentView key={active.path} doc={active} {...props} />
      )}
    </section>
  );
}

function DocumentView({
  doc,
  wordWrap,
  editor,
  composerAvailable,
  onWordWrap,
  onClose,
  onEdit,
  onSave,
  onRevert,
  onReload,
  onOverwrite,
  onCompare,
  onDownload,
  onAddToComposer,
  onAskAI,
  onLineShown,
}: EditorPaneProps & { doc: EditorDocument }): ReactNode {
  const view = useRef<EditorView | null>(null);
  const [rendered, setRendered] = useState(false);
  const [comparing, setComparing] = useState(false);
  const kind = previewKindFor(doc.path);
  const previewable = doc.kind === "text" && (kind === "markdown" || kind === "json" || kind === "svg");
  const path = doc.path;

  if (doc.status === "loading" && doc.kind === "none") {
    return (
      <p data-testid="explorer-doc-loading" className="text-muted-foreground p-3 text-[12px]">
        Reading {path}…
      </p>
    );
  }
  if (doc.status === "unavailable" && doc.kind === "none") {
    return (
      <div data-testid="explorer-doc-unavailable" role="alert" className="flex flex-col items-start gap-2 p-4">
        <p className="text-[13px] font-medium">{path} is unavailable</p>
        <p className="text-muted-foreground text-[12px]">{doc.error}</p>
        <div className="flex gap-2">
          <Button variant="outline" className={TOUCH_TARGET_BLOCK} onClick={() => onReload(path)}>
            Try again
          </Button>
          <Button variant="ghost" className={TOUCH_TARGET_BLOCK} onClick={() => onClose("close", path)}>
            Close tab
          </Button>
        </div>
      </div>
    );
  }

  const dirty = isDirty(doc);
  const savable = canSave(doc);

  return (
    <div data-testid="explorer-document" data-path={path} data-status={doc.status} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <MetadataBar doc={doc} />
      {doc.kind === "text" ? (
        <div role="toolbar" aria-label={`Actions for ${nameOf(path)}`} className="flex flex-wrap items-center gap-0.5 border-b px-1 py-0.5">
          <IconButton label={doc.status === "saving" ? "Saving" : "Save"} hint="Save (Ctrl+S)" testId="explorer-save" tone="run" disabled={!savable} onClick={() => onSave(path)}>
            <Save aria-hidden="true" />
          </IconButton>
          <IconButton label="Revert unsaved changes" testId="explorer-revert" disabled={!dirty || doc.status === "saving"} onClick={() => onRevert(path)}>
            <RotateCcw aria-hidden="true" />
          </IconButton>
          <IconButton label="Find and replace" hint="Find and replace (Ctrl+F)" testId="explorer-find" disabled={rendered} onClick={() => openFind(view.current)}>
            <Search aria-hidden="true" />
          </IconButton>
          <IconButton label="Word wrap" testId="explorer-wrap" aria-pressed={wordWrap} onClick={() => onWordWrap(!wordWrap)} className={cn(wordWrap && "bg-accent text-foreground")}>
            <WrapText aria-hidden="true" />
          </IconButton>
          {previewable ? (
            <IconButton label={rendered ? "Show source" : "Show preview"} testId="explorer-preview-toggle" aria-pressed={rendered} onClick={() => setRendered((value) => !value)}>
              {rendered ? <Code aria-hidden="true" /> : <Eye aria-hidden="true" />}
            </IconButton>
          ) : null}
          <IconButton label="Download" testId="explorer-download" onClick={() => onDownload(path)}>
            <Download aria-hidden="true" />
          </IconButton>
          {composerAvailable ? (
            <>
              <IconButton label="Add to Composer" testId="explorer-doc-attach" onClick={() => onAddToComposer(path)}>
                <Paperclip aria-hidden="true" />
              </IconButton>
              <IconButton label="Ask AI about this file" testId="explorer-doc-ask" onClick={() => onAskAI(path)}>
                <MessageSquarePlus aria-hidden="true" />
              </IconButton>
            </>
          ) : null}
          {kind === "html" ? <span className="text-muted-foreground ml-auto px-1 text-[11px]">HTML is shown as source and never run here.</span> : null}
        </div>
      ) : null}

      {doc.status === "conflict" ? (
        <div role="alert" data-testid="explorer-conflict" className="bg-destructive/10 space-y-1.5 border-b px-2 py-1.5 text-[12px]">
          <p>
            <strong>Not saved:</strong> {path} changed on disk after you opened it. Your edits are still here.
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="outline" className={TOUCH_TARGET_BLOCK} data-testid="explorer-conflict-compare" aria-pressed={comparing} disabled={doc.conflict === null || doc.conflict.text === null} onClick={() => setComparing((value) => !value)}>
              <GitCompare aria-hidden="true" /> {comparing ? "Hide comparison" : "Compare"}
            </Button>
            <Button size="sm" variant="outline" className={TOUCH_TARGET_BLOCK} data-testid="explorer-conflict-reload" onClick={() => onReload(path)}>
              Reload from disk (discard my edits)
            </Button>
            <Button size="sm" variant="destructive" className={TOUCH_TARGET_BLOCK} data-testid="explorer-conflict-overwrite" disabled={doc.conflict === null} onClick={() => onOverwrite(path)}>
              Overwrite with my version
            </Button>
          </div>
        </div>
      ) : doc.status === "external-modification" ? (
        <div role="status" data-testid="explorer-external" className="bg-warning/10 flex flex-wrap items-center gap-1.5 border-b px-2 py-1.5 text-[12px]">
          <p className="min-w-0 flex-1">This file changed on disk while you were editing it. Saving will ask before replacing that change.</p>
          <Button size="sm" variant="outline" className={TOUCH_TARGET_BLOCK} data-testid="explorer-external-compare" onClick={() => {
            setComparing(true);
            onCompare(path);
          }}>
            <GitCompare aria-hidden="true" /> Compare
          </Button>
          <Button size="sm" variant="outline" className={TOUCH_TARGET_BLOCK} data-testid="explorer-external-reload" onClick={() => onReload(path)}>
            Reload from disk
          </Button>
        </div>
      ) : doc.status === "deleted" ? (
        <div role="status" data-testid="explorer-deleted" className="bg-destructive/10 flex flex-wrap items-center gap-1.5 border-b px-2 py-1.5 text-[12px]">
          <p className="min-w-0 flex-1">This file was deleted from the workspace.{doc.kind === "text" ? " Save to re-create it with the contents shown, or close the tab." : ""}</p>
          <Button size="sm" variant="ghost" className={TOUCH_TARGET_BLOCK} onClick={() => onClose("close", path)}>
            Close tab
          </Button>
        </div>
      ) : doc.status === "save-failed" ? (
        <div role="alert" data-testid="explorer-save-failed" className="bg-destructive/10 border-b px-2 py-1.5 text-[12px]">
          Not saved: {doc.error}
        </div>
      ) : null}

      {comparing && doc.conflict !== null && doc.conflict.text !== null ? (
        <div className="max-h-[45%] min-h-0 overflow-auto border-b p-1.5">
          <DiffView oldText={doc.conflict.text} newText={doc.draft} oldLabel="On disk" newLabel="Your version" testId="explorer-conflict-diff" />
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {doc.kind === "image" && doc.bytes !== null ? (
          <ImagePreview path={path} content={doc.bytes} />
        ) : doc.kind === "binary" || doc.kind === "too-large" || doc.kind === "image" ? (
          <UnsupportedPreview path={path} size={doc.size} reason={doc.readOnlyReason ?? "This file cannot be shown here."} onDownload={() => onDownload(path)} />
        ) : rendered && kind === "markdown" ? (
          <MarkdownPreview text={doc.draft} />
        ) : rendered && kind === "json" ? (
          <JsonPreview text={doc.draft} />
        ) : rendered && kind === "svg" ? (
          <ImagePreview path={path} content={doc.draft} />
        ) : (
          <div className="min-h-0 flex-1 overflow-hidden" data-testid="explorer-editor">
            <CodeEditor
              path={path}
              value={doc.draft}
              readOnly={doc.readOnlyReason !== null}
              wordWrap={wordWrap}
              preferences={editor}
              line={doc.line}
              onChange={(text) => onEdit(path, text)}
              onSave={() => onSave(path)}
              onLineShown={() => onLineShown(path)}
              onView={(next) => {
                view.current = next;
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
