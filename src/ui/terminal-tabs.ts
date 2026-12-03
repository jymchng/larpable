/**
 * The terminal's tabs: what "new shell" and "close" mean, as pure functions.
 *
 * A terminal pane that can only ever hold one shell makes the "+" button a lie: pressing it
 * kills the session you were reading. So a shell lives in a tab, "+" opens another one, and
 * the × on a tab closes that tab's shell (and only that one — its pty is closed when the tab
 * unmounts, which is why the *set* of tabs is the state and the sessions hang off it).
 *
 * The selection rules are here rather than in the component because they are the part a
 * user notices when they are wrong: closing the active tab must leave you looking at a
 * neighbouring shell, not at an empty pane, and closing the last tab must leave *nothing*
 * selected rather than a dangling id that points at a session that no longer exists.
 */

export interface ShellTab {
  /** Stable id, also the React key. Never reused, so a closed tab cannot be resurrected. */
  id: string;
  /** What the tab shows: `Shell 1`, `Shell 2`, … */
  label: string;
  /**
   * How many times this tab's shell has been started (PRD 08 §5.2 "restart a terminal").
   *
   * Part of the tab rather than the pane because a restart must keep the tab — its position, its
   * name and its selection — and only replace the process behind it. The count is what the pty
   * effect watches: bumping it tears the old shell down and opens a new one, which is exactly a
   * restart. Monotonic, so a restart can never be confused with the initial mount.
   *
   * Optional because a tab is also a value people write in tests and fixtures; absent means "never
   * restarted", which is exactly what generation 0 means. `addTab` always sets it.
   */
  generation?: number;
}

export interface AddTabResult {
  tabs: ShellTab[];
  tab: ShellTab;
  /** The number to use for the *next* tab. Monotonic, so labels never collide. */
  nextNumber: number;
}

/**
 * Append a tab.
 *
 * `nextNumber` is passed in and returned rather than derived from `tabs.length`: after
 * closing `Shell 1` of two, a length-derived label would produce a second `Shell 2`.
 */
export function addTab(tabs: readonly ShellTab[], nextNumber: number): AddTabResult {
  // `generation` is deliberately left off a new tab: absent means "never restarted", which is the
  // same as 0, and `restartTab` counts it from there. Writing the 0 explicitly would make every
  // fixture and literal tab disagree with a freshly added one for no gain.
  const tab: ShellTab = { id: `shell-${String(nextNumber)}`, label: `Shell ${String(nextNumber)}` };
  return { tabs: [...tabs, tab], tab, nextNumber: nextNumber + 1 };
}

export interface CloseTabResult {
  tabs: ShellTab[];
  /** The tab to show next, or null when none are left. */
  activeId: string | null;
}

/**
 * Remove one tab and decide what stays selected.
 *
 * Closing a tab that is not active leaves the selection alone. Closing the active one moves
 * to its left neighbour, or to the first remaining tab when it was leftmost — the behaviour
 * a browser does, so the user does not have to re-find their shell.
 */
export function closeTab(
  tabs: readonly ShellTab[],
  id: string,
  activeId: string | null,
): CloseTabResult {
  const index = tabs.findIndex((tab) => tab.id === id);
  if (index === -1) return { tabs: [...tabs], activeId };

  const remaining = tabs.filter((tab) => tab.id !== id);
  if (activeId !== id) return { tabs: remaining, activeId };

  if (remaining.length === 0) return { tabs: remaining, activeId: null };
  const neighbour = remaining[Math.max(0, index - 1)];
  return { tabs: remaining, activeId: neighbour?.id ?? null };
}

/** The longest label stored, so a pasted paragraph cannot become the tab strip. */
export const MAX_TAB_LABEL_LENGTH = 40;

/**
 * Normalize what the user typed into a label, or null when it is not a name at all.
 *
 * Three things happen here and each one is a decision:
 *
 * - **Whitespace collapses and trims.** A label is one line of 10.5 px monospace in a strip;
 *   a newline or a tab pasted from a document would draw as an invisible (or wrapping) gap and
 *   push the close button away from the words.
 * - **Empty is not a name.** `null` is returned so the caller keeps the old label: a rename that
 *   produced a blank tab would leave the user with a strip of unlabelled shells and no way to
 *   tell them apart — strictly worse than not renaming.
 * - **Long names are cut, not refused.** Refusing would make the commit button appear broken for
 *   a name the user just typed; the label is a memory aid, and its first 40 characters are the
 *   part that stays visible in a narrow strip anyway.
 */
export function normalizeTabLabel(raw: string): string | null {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return null;
  return collapsed.slice(0, MAX_TAB_LABEL_LENGTH);
}

/**
 * Rename one tab, returning the new set of tabs.
 *
 * A name that normalizes to nothing (`""`, `"   "`, a stray newline) leaves the tab exactly as it
 * was — the previous label, not a blank one — and an unknown id changes nothing at all, so a
 * stale click on a tab that closed a moment ago cannot invent one. Untouched tabs keep their
 * identity, which matters because the id is the React key and the handle's key in the panel.
 */
export function renameTab(tabs: readonly ShellTab[], id: string, label: string): ShellTab[] {
  const name = normalizeTabLabel(label);
  if (name === null) return [...tabs];
  return tabs.map((tab) => (tab.id === id ? { ...tab, label: name } : tab));
}

/** The tab to render as active, tolerating an id that no longer exists. */
export function activeTabOf(
  tabs: readonly ShellTab[],
  activeId: string | null,
): ShellTab | null {
  if (tabs.length === 0) return null;
  return tabs.find((tab) => tab.id === activeId) ?? tabs[tabs.length - 1] ?? null;
}

/**
 * Restart one tab's shell (PRD 08 §5.2).
 *
 * Returns the same list with one tab's `generation` bumped, which is what makes the pane open a
 * new pty behind it. Nothing else changes: the id — and so the React key, the selection and the
 * session's place in the strip — and the label are preserved, because a restart is a new process,
 * not a new tab. An unknown id is returned unchanged rather than silently adding a tab.
 */
export function restartTab(tabs: readonly ShellTab[], id: string): { tabs: ShellTab[]; tab: ShellTab | null } {
  const index = tabs.findIndex((tab) => tab.id === id);
  const found = index === -1 ? undefined : tabs[index];
  if (found === undefined) return { tabs: [...tabs], tab: null };
  const restarted: ShellTab = { ...found, generation: (found.generation ?? 0) + 1 };
  const next = [...tabs];
  next[index] = restarted;
  return { tabs: next, tab: restarted };
}
