/**
 * Time and save-state wording shared by every surface that shows a project.
 *
 * Extracted from the old `project-switcher.tsx` (a component the IA remediation retired —
 * its list duplicated the Projects page, the landing cards and the sidebar). The *words*
 * survive because three live surfaces still use them: the sidebar's recent rows, the
 * project cards, and the save-state sentence. One owner, so "3 min ago" reads the same
 * everywhere and the tests pin it once.
 */

import type { ProjectState } from "@/projects/manager";

/** "just now" / "3 min ago" / "2 h ago" / "yesterday". Short on purpose: the rows are narrow. */
export function relativeTime(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 10) return "just now";
  if (seconds < 60) return `${String(seconds)} s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${String(hours)} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${String(days)} days ago`;
}

/**
 * One line saying what just happened to the open project, or why nothing is open.
 *
 * The rules it keeps: a save that is running beats a dirty flag (the flag is what *caused*
 * the save), and a project that has never been saved must not claim a time.
 */
export function describeProjectStatus(state: ProjectState, now: number = Date.now()): string {
  if (state.saving) return "Saving…";
  if (state.dirty) return "Unsaved changes";
  if (state.active === null) return "No project is open";
  if (state.lastSavedAt === null) return "Not saved yet";
  return `Saved ${relativeTime(state.lastSavedAt, now)}`;
}
