/**
 * Open files: the tab model (`editor-tabs.ts`), one `EditorDocument` per tab (`save-state.ts`),
 * and every service call that reads or writes them (PRD 06 §6.6–§6.8).
 *
 * - Reading picks the honest representation: text (read-only past `MAX_EDIT_BYTES`), an image's
 *   bytes, or "binary"/"too large" with the size, never mojibake.
 * - Saving passes `expectedVersion`; `CONFLICT` reads the newer version for Compare and
 *   Overwrite. Overwrite names that exact version, so an even newer change still conflicts.
 * - Workspace events keep tabs truthful: a rename remaps them, a deletion marks them deleted, an
 *   update from anyone else reloads a clean tab (and says so) or marks a dirty one "changed on
 *   disk". A write of our own is recognised by its fingerprint and ignored.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import type { FileVersion, WorkspaceEvent, WorkspaceService } from "@/workspace/types";
import {
  canSave,
  createDocument,
  documentReducer,
  isDirty,
  overwriteRequest,
  saveRequest,
  type DocumentAction,
  type EditorDocument,
} from "@/ui/explorer/save-state";
import { closeTabs, openTab, pinTab, activateTab, moveTab, remapTabs, type OpenTabOptions, type TabsState } from "@/ui/explorer/editor-tabs";
import { MAX_EDIT_BYTES, MAX_IMAGE_PREVIEW_BYTES, MAX_READ_BYTES, previewKindFor } from "@/ui/explorer/file-kind";
import { errorCode, errorMessage } from "@/ui/explorer/operations";
import { isWithin, nameOf, remapPath } from "@/ui/explorer/paths";
import type { SnapshotStore } from "@/ui/explorer/changes";

export type Notify = (message: string, tone: "success" | "danger" | "info") => void;

export interface Documents {
  tabs: TabsState;
  docs: ReadonlyMap<string, EditorDocument>;
  open: (path: string, options?: OpenTabOptions & { line?: number }) => void;
  close: (paths: readonly string[]) => void;
  activate: (path: string) => void;
  move: (from: number, to: number) => void;
  edit: (path: string, text: string) => void;
  revert: (path: string) => void;
  reload: (path: string) => void;
  save: (path: string) => Promise<boolean>;
  overwrite: (path: string) => Promise<boolean>;
  /** Read the on-disk version for a dirty, externally changed file (Compare). */
  fetchConflict: (path: string) => Promise<void>;
  lineShown: (path: string) => void;
  handleEvent: (event: WorkspaceEvent) => void;
}

const SAVED_SETTLE_MS = 2_000;

export function useDocuments(service: WorkspaceService | null, initialTabs: TabsState, snapshots: SnapshotStore, notify: Notify): Documents {
  const [tabs, setTabsState] = useState<TabsState>(initialTabs);
  const [docs, setDocsState] = useState<ReadonlyMap<string, EditorDocument>>(new Map());
  const tabsRef = useRef(tabs);
  const docsRef = useRef(docs);
  const serviceRef = useRef(service);
  serviceRef.current = service;
  /** Paths with a write of ours in flight: their `file.updated` events are our own. */
  const writing = useRef(new Map<string, number>());
  const mounted = useRef(true);
  useEffect(() => {
    // Set here, not only at creation: StrictMode runs cleanup and the effect again.
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const setTabs = useCallback((next: TabsState) => {
    tabsRef.current = next;
    setTabsState(next);
  }, []);
  const setDocs = useCallback((next: ReadonlyMap<string, EditorDocument>) => {
    docsRef.current = next;
    setDocsState(next);
  }, []);

  const dispatch = useCallback(
    (path: string, action: DocumentAction) => {
      const doc = docsRef.current.get(path);
      if (doc === undefined) return;
      const next = new Map(docsRef.current);
      next.set(path, documentReducer(doc, action));
      setDocs(next);
    },
    [setDocs],
  );

  /** Keep only documents that still have a tab. */
  const prune = useCallback(
    (state: TabsState) => {
      const keep = new Set(state.tabs);
      if ([...docsRef.current.keys()].every((path) => keep.has(path))) return;
      setDocs(new Map([...docsRef.current].filter(([path]) => keep.has(path))));
    },
    [setDocs],
  );

  const load = useCallback(
    async (path: string) => {
      const current = serviceRef.current;
      if (current === null) {
        dispatch(path, { type: "unavailable", message: "The workspace is not available." });
        return;
      }
      dispatch(path, { type: "load-start" });
      const settle = (action: DocumentAction) => {
        if (mounted.current && docsRef.current.has(path)) dispatch(path, action);
      };
      const kind = previewKindFor(path);
      try {
        if (kind === "image") {
          const stat = await current.stat(path);
          if (stat.kind === "directory") throw Object.assign(new Error("That is a folder."), { code: "IS_A_DIRECTORY" });
          if (stat.size > MAX_IMAGE_PREVIEW_BYTES) {
            settle({ type: "loaded-other", kind: "too-large", size: stat.size, version: stat.version ?? null, reason: "This image is too large to preview here." });
            return;
          }
          const { bytes, version } = await current.read(path, { maxBytes: MAX_IMAGE_PREVIEW_BYTES });
          settle({ type: "loaded-other", kind: "image", bytes, size: bytes.byteLength, version, reason: "Images are previewed, not edited." });
          return;
        }
        if (kind === "binary") {
          const stat = await current.stat(path);
          settle({ type: "loaded-other", kind: "binary", size: stat.size, version: stat.version ?? null, reason: "This file type cannot be previewed or edited here." });
          return;
        }
        const { text, version } = await current.readText(path, { maxBytes: MAX_READ_BYTES });
        snapshots.remember(path, text);
        settle({ type: "loaded-text", text, version, readOnlyReason: version.size > MAX_EDIT_BYTES ? "Large file: opened read-only." : null });
      } catch (error) {
        const code = errorCode(error);
        if (code === "BINARY" || code === "TOO_LARGE") {
          let size: number | null = null;
          try {
            size = (await current.stat(path)).size;
          } catch {
            size = null;
          }
          settle(
            code === "BINARY"
              ? { type: "loaded-other", kind: "binary", size, reason: "This file is not UTF-8 text, so it is not opened in the editor." }
              : { type: "loaded-other", kind: "too-large", size, reason: "This file is too large to open in the editor." },
          );
          return;
        }
        if (code === "NOT_FOUND") settle({ type: "unavailable", message: "This file no longer exists in the workspace." });
        else if (code === "IS_A_DIRECTORY") settle({ type: "unavailable", message: "This path is a folder, not a file." });
        else settle({ type: "unavailable", message: `Could not read this file: ${errorMessage(error)}.` });
      }
    },
    [dispatch, snapshots],
  );

  const open = useCallback(
    (path: string, options: OpenTabOptions & { line?: number } = {}) => {
      const next = openTab(tabsRef.current, path, options);
      setTabs(next);
      const existing = docsRef.current.get(path);
      if (existing === undefined) {
        const map = new Map(docsRef.current);
        map.set(path, createDocument(path, options.line ?? null));
        setDocs(map);
        void load(path);
      } else {
        if (options.line !== undefined) dispatch(path, { type: "goto", line: options.line });
        // Opening a tab that could not be read is a request to try again.
        if (existing.status === "unavailable") void load(path);
      }
      prune(next);
    },
    [dispatch, load, prune, setDocs, setTabs],
  );

  // Restore: the persisted tabs are read again from the workspace once it is available.
  const restored = useRef(false);
  useEffect(() => {
    if (service === null || restored.current) return;
    restored.current = true;
    const map = new Map(docsRef.current);
    for (const path of tabsRef.current.tabs) if (!map.has(path)) map.set(path, createDocument(path));
    setDocs(map);
    for (const path of tabsRef.current.tabs) void load(path);
  }, [service, load, setDocs]);

  const close = useCallback(
    (paths: readonly string[]) => {
      const next = closeTabs(tabsRef.current, paths);
      setTabs(next);
      prune(next);
    },
    [prune, setTabs],
  );

  const readConflict = useCallback(
    async (current: WorkspaceService, path: string) => {
    try {
      const { text, version } = await current.readText(path, { maxBytes: MAX_READ_BYTES });
      if (mounted.current) dispatch(path, { type: "conflict-loaded", text, version });
    } catch (error) {
      const code = errorCode(error);
      if (code === "NOT_FOUND") {
        if (mounted.current) dispatch(path, { type: "deleted" });
        return;
      }
      try {
        const stat = await current.stat(path);
        if (stat.version !== undefined && mounted.current) dispatch(path, { type: "conflict-loaded", text: null, version: stat.version });
      } catch {
        // Leave the conflict without a comparison; Reload still works.
      }
    }
  },
    [dispatch],
  );

  const write = useCallback(
    async (path: string, content: string, expectedVersion: FileVersion | null, verb: string): Promise<boolean> => {
      const current = serviceRef.current;
      if (current === null) return false;
      dispatch(path, { type: "save-start" });
      writing.current.set(path, (writing.current.get(path) ?? 0) + 1);
      try {
        const version = await current.write(path, content, { expectedVersion });
        snapshots.remember(path, content);
        dispatch(path, { type: "save-success", version, text: content });
        notify(`${verb} ${nameOf(path)}.`, "success");
        setTimeout(() => {
          if (mounted.current) dispatch(path, { type: "settle" });
        }, SAVED_SETTLE_MS);
        return true;
      } catch (error) {
        const code = errorCode(error);
        const conflict = code === "CONFLICT" || (code === "ALREADY_EXISTS" && expectedVersion === null);
        dispatch(path, { type: "save-failure", conflict, message: conflict ? "The file changed on disk since you opened it." : errorMessage(error) });
        notify(conflict ? `${nameOf(path)} was not saved: it changed on disk. Compare, reload or overwrite.` : `Could not save ${nameOf(path)}: ${errorMessage(error)}.`, "danger");
        if (conflict) await readConflict(current, path);
        return false;
      } finally {
        const count = (writing.current.get(path) ?? 1) - 1;
        if (count <= 0) writing.current.delete(path);
        else writing.current.set(path, count);
      }
    },
    [dispatch, notify, readConflict, snapshots],
  );

  const save = useCallback(
    async (path: string) => {
      const doc = docsRef.current.get(path);
      if (doc === undefined || !canSave(doc)) return false;
      const request = saveRequest(doc);
      return await write(path, request.content, request.expectedVersion, doc.status === "deleted" ? "Re-created" : "Saved");
    },
    [write],
  );

  const overwrite = useCallback(
    async (path: string) => {
      const doc = docsRef.current.get(path);
      if (doc === undefined) return false;
      const request = overwriteRequest(doc);
      if (request === null) return false;
      return await write(path, request.content, request.expectedVersion, "Overwrote");
    },
    [write],
  );

  const fetchConflict = useCallback(
    async (path: string) => {
      const current = serviceRef.current;
      if (current !== null) await readConflict(current, path);
    },
    [readConflict],
  );

  const edit = useCallback(
    (path: string, text: string) => {
      const doc = docsRef.current.get(path);
      if (doc === undefined || doc.draft === text) return;
      dispatch(path, { type: "edit", text });
      if (tabsRef.current.preview === path) setTabs(pinTab(tabsRef.current, path));
    },
    [dispatch, setTabs],
  );

  const onExternalUpdate = useCallback(
    async (path: string) => {
      const current = serviceRef.current;
      const doc = docsRef.current.get(path);
      if (current === null || doc === undefined || writing.current.has(path)) return;
      let fingerprint: string | undefined;
      try {
        fingerprint = (await current.stat(path)).version?.fingerprint;
      } catch {
        return;
      }
      const latest = docsRef.current.get(path);
      if (latest === undefined || writing.current.has(path)) return;
      if (fingerprint !== undefined && fingerprint === latest.version?.fingerprint) return; // our own write
      snapshots.markModified(path);
      if (isDirty(latest)) {
        dispatch(path, { type: "external-change" });
        notify(`${nameOf(path)} changed on disk. Your unsaved edits are kept; saving will ask before overwriting.`, "info");
      } else {
        await load(path);
        notify(`${nameOf(path)} changed on disk and was reloaded.`, "info");
      }
    },
    [dispatch, load, notify, snapshots],
  );

  const handleEvent = useCallback(
    (event: WorkspaceEvent) => {
      switch (event.type) {
        case "file.updated":
          if (docsRef.current.has(event.path)) void onExternalUpdate(event.path);
          break;
        case "file.created": {
          const doc = docsRef.current.get(event.path);
          if (doc === undefined || writing.current.has(event.path)) break;
          if (doc.status === "deleted" || doc.status === "unavailable") {
            if (isDirty(doc)) dispatch(event.path, { type: "external-change" });
            else void load(event.path);
          }
          break;
        }
        case "file.deleted":
        case "directory.deleted": {
          for (const path of tabsRef.current.tabs) {
            if (!isWithin(path, event.path)) continue;
            dispatch(path, { type: "deleted" });
          }
          snapshots.forget(event.path);
          break;
        }
        case "file.renamed":
        case "file.moved": {
          const { from, to } = event;
          if (!tabsRef.current.tabs.some((path) => isWithin(path, from))) {
            snapshots.rename(from, to);
            break;
          }
          setTabs(remapTabs(tabsRef.current, from, to));
          const map = new Map<string, EditorDocument>();
          for (const [path, doc] of docsRef.current) {
            const next = remapPath(path, from, to);
            map.set(next ?? path, next === null ? doc : documentReducer(doc, { type: "renamed", path: next }));
          }
          setDocs(map);
          snapshots.rename(from, to);
          break;
        }
        default:
          break;
      }
    },
    [dispatch, load, onExternalUpdate, setDocs, setTabs, snapshots],
  );

  return {
    tabs,
    docs,
    open,
    close,
    activate: useCallback((path: string) => setTabs(activateTab(tabsRef.current, path)), [setTabs]),
    move: useCallback((from: number, to: number) => setTabs(moveTab(tabsRef.current, from, to)), [setTabs]),
    edit,
    revert: useCallback((path: string) => dispatch(path, { type: "revert" }), [dispatch]),
    reload: useCallback((path: string) => void load(path), [load]),
    save,
    overwrite,
    fetchConflict,
    lineShown: useCallback((path: string) => dispatch(path, { type: "goto", line: null }), [dispatch]),
    handleEvent,
  };
}
