/**
 * Prompt history (PRD 06 §5.13): Arrow Up restores the previous submitted prompt, Arrow Down
 * walks forward again and finally returns to what was being typed. Bounded and per project;
 * only prompt text is stored (never attachment contents).
 */

import { browserStorage, readJson, writeJson, type KeyValueStorage } from "@/composer/mentions";

export const HISTORY_LIMIT = 50;

export function historyKey(projectKey: string): string {
  return `larpable.composer.history.${projectKey}`;
}

export function loadHistory(projectKey: string, storage: KeyValueStorage | null = browserStorage()): string[] {
  const value = readJson<unknown>(storage, historyKey(projectKey), []);
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(-HISTORY_LIMIT) : [];
}

/** Append a submitted prompt (oldest first, consecutive duplicates collapsed, bounded). */
export function pushHistory(
  projectKey: string,
  text: string,
  storage: KeyValueStorage | null = browserStorage(),
  limit = HISTORY_LIMIT,
): string[] {
  const entry = text.trim();
  const current = loadHistory(projectKey, storage);
  if (entry.length === 0) return current;
  const next = (current[current.length - 1] === entry ? current : [...current, entry]).slice(-limit);
  writeJson(storage, historyKey(projectKey), next);
  return next;
}

/**
 * A cursor over the history. `older(draft)` remembers the draft the user was typing the first
 * time it is called, so walking back down with `newer()` past the newest entry restores it
 * instead of losing it.
 */
export interface HistoryCursor {
  /** The previous (older) entry, or null at the oldest. */
  older(currentText: string): string | null;
  /** The next (newer) entry; past the newest, the saved draft; null when not navigating. */
  newer(): string | null;
  /** True while showing a history entry. */
  readonly navigating: boolean;
  /** Stop navigating (the user edited the text or submitted). */
  reset(): void;
}

export function createHistoryCursor(entries: () => readonly string[]): HistoryCursor {
  let index: number | null = null;
  let saved = "";
  return {
    get navigating() {
      return index !== null;
    },
    older(currentText) {
      const list = entries();
      if (list.length === 0) return null;
      if (index === null) {
        saved = currentText;
        index = list.length - 1;
        return list[index] ?? null;
      }
      if (index === 0) return null;
      index -= 1;
      return list[index] ?? null;
    },
    newer() {
      if (index === null) return null;
      const list = entries();
      if (index >= list.length - 1) {
        index = null;
        return saved;
      }
      index += 1;
      return list[index] ?? null;
    },
    reset() {
      index = null;
      saved = "";
    },
  };
}
