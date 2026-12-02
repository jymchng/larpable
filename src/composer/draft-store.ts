/**
 * The Composer's draft, per project (PRD 06 §5.3, §9.1): text, workspace attachments and mode
 * persisted in localStorage, so a draft survives surface switches and reloads; cleared only
 * after a successful handoff (the Composer does that through `onDraftChange`).
 *
 * Local (OS) file attachments are memory only: their bytes are never persisted, so after a
 * reload they cannot come back. Their *names* are remembered just long enough to tell the user
 * what was dropped — never silently discarded (§5.3).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { browserStorage, readJson, writeJson, type KeyValueStorage } from "@/composer/mentions";
import {
  COMPOSER_MODES,
  EMPTY_DRAFT,
  type ComposerAttachment,
  type ComposerDraft,
  type ComposerMode,
  type LocalFileStore,
} from "@/composer/types";

export function draftKey(projectKey: string): string {
  return `larpable.composer.draft.${projectKey}`;
}

interface StoredDraft {
  version: 1;
  text: string;
  mode: ComposerMode;
  attachments: ComposerAttachment[];
  /** Names of local files attached when this was saved; their bytes were not kept. */
  localNames: string[];
}

const isMode = (value: unknown): value is ComposerMode => COMPOSER_MODES.some((entry) => entry.mode === value);

function isWorkspaceAttachment(value: unknown): value is ComposerAttachment {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ComposerAttachment>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.name === "string" &&
    typeof candidate.path === "string" &&
    (candidate.kind === "workspace-file" || candidate.kind === "workspace-directory")
  );
}

export interface RestoredDraft {
  draft: ComposerDraft;
  /** A sentence about local files that could not be restored, or null. */
  notice: string | null;
}

export function droppedLocalNotice(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const list = names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${String(names.length - 3)} more` : "");
  return names.length === 1
    ? `The local file ${list} was not kept after the page reloaded (local files stay in memory only). Attach it again.`
    : `${String(names.length)} local files (${list}) were not kept after the page reloaded (local files stay in memory only). Attach them again.`;
}

/** Read a project's stored draft; anything malformed falls back to an empty draft. */
export function loadDraft(projectKey: string, storage: KeyValueStorage | null = browserStorage()): RestoredDraft {
  const stored = readJson<Partial<StoredDraft> | null>(storage, draftKey(projectKey), null);
  if (stored === null || typeof stored !== "object") return { draft: EMPTY_DRAFT, notice: null };
  const attachments = Array.isArray(stored.attachments) ? stored.attachments : [];
  const localNames = [
    ...(Array.isArray(stored.localNames) ? stored.localNames.filter((name): name is string => typeof name === "string") : []),
    // A local attachment should never have been written; if one was, it is dropped too.
    ...attachments
      .filter((item) => (item as Partial<ComposerAttachment> | null)?.kind === "local-file")
      .map((item) => String((item as ComposerAttachment).name)),
  ];
  return {
    draft: {
      text: typeof stored.text === "string" ? stored.text : "",
      mode: isMode(stored.mode) ? stored.mode : "agent",
      attachments: attachments.filter(isWorkspaceAttachment),
    },
    notice: droppedLocalNotice(localNames),
  };
}

/** Persist a draft (workspace attachments only; local files by name). An empty draft is removed. */
export function saveDraft(projectKey: string, draft: ComposerDraft, storage: KeyValueStorage | null = browserStorage()): void {
  if (storage === null) return;
  const workspace = draft.attachments.filter((item) => item.kind !== "local-file");
  const localNames = draft.attachments.filter((item) => item.kind === "local-file").map((item) => item.name);
  if (draft.text.length === 0 && draft.attachments.length === 0 && draft.mode === "agent") {
    try {
      storage.removeItem(draftKey(projectKey));
    } catch {
      /* ignore */
    }
    return;
  }
  const value: StoredDraft = { version: 1, text: draft.text, mode: draft.mode, attachments: [...workspace], localNames };
  writeJson(storage, draftKey(projectKey), value);
}

/** Everything a Composer needs about its draft; spread it into `<Composer {...binding} />`. */
export interface ComposerDraftBinding {
  draft: ComposerDraft;
  onDraftChange(next: ComposerDraft): void;
  localFiles: LocalFileStore;
  onLocalFilesChange(next: LocalFileStore): void;
  /** Shown above the box (e.g. local files dropped on restore); null when there is nothing. */
  draftNotice: string | null;
  onDismissDraftNotice(): void;
  projectKey: string;
}

export interface UseComposerDraft extends ComposerDraftBinding {
  /** Explicit "clear draft": text, attachments and local bytes (mode is kept). */
  clear(): void;
  /** The props to spread into the Composer. */
  binding: ComposerDraftBinding;
}

/**
 * One draft per project, persisted on every change. Switching `projectKey` loads that
 * project's draft; the local-file bytes belong to the draft in memory and are dropped when the
 * project changes (with the same notice a reload gives).
 */
export function useComposerDraft(projectKey: string, options: { storage?: KeyValueStorage | null } = {}): UseComposerDraft {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const storageRef = useRef(storage);
  storageRef.current = storage;
  const [state, setState] = useState(() => {
    const restored = loadDraft(projectKey, storage);
    return { key: projectKey, draft: restored.draft, notice: restored.notice };
  });
  const [localFiles, setLocalFiles] = useState<LocalFileStore>(() => new Map());

  // A new project: load its draft. Done during render (not in an effect) so the first paint
  // after the switch already shows the right draft.
  let current = state;
  if (state.key !== projectKey) {
    const restored = loadDraft(projectKey, storage);
    current = { key: projectKey, draft: restored.draft, notice: restored.notice };
    setState(current);
    if (localFiles.size > 0) setLocalFiles(new Map());
  }

  const onDraftChange = useCallback(
    (next: ComposerDraft) => {
      setState((previous) => ({ ...previous, key: projectKey, draft: next }));
      saveDraft(projectKey, next, storageRef.current);
      // Bytes follow their attachments: a removed local chip frees its memory.
      setLocalFiles((files) => {
        const ids = new Set(next.attachments.map((item) => item.id));
        if ([...files.keys()].every((id) => ids.has(id))) return files;
        return new Map([...files].filter(([id]) => ids.has(id)));
      });
    },
    [projectKey],
  );

  const onDismissDraftNotice = useCallback(() => setState((previous) => ({ ...previous, notice: null })), []);

  const clear = useCallback(() => {
    setState((previous) => {
      const next = { ...EMPTY_DRAFT, mode: previous.draft.mode };
      saveDraft(projectKey, next, storageRef.current);
      return { ...previous, draft: next, notice: null };
    });
    setLocalFiles(new Map());
  }, [projectKey]);

  // Keep the stored copy in step with a draft restored from a different shape (normalised).
  useEffect(() => {
    saveDraft(current.key, current.draft, storageRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the project changes
  }, [current.key]);

  const binding = useMemo<ComposerDraftBinding>(
    () => ({
      draft: current.draft,
      onDraftChange,
      localFiles,
      onLocalFilesChange: setLocalFiles,
      draftNotice: current.notice,
      onDismissDraftNotice,
      projectKey,
    }),
    [current.draft, current.notice, localFiles, onDraftChange, onDismissDraftNotice, projectKey],
  );

  return { ...binding, clear, binding };
}
