/**
 * The user's own terminal: tabs of real shells, attached to the guest's ptys.
 *
 * Why xterm and a pty, rather than a text box that calls `execute()`: the guest is a
 * Linux machine and people expect to *be* on it. A pty gives them a shell with a
 * controlling terminal, so `ls` colours, `cat` streams, `cd` persists between
 * commands, `Ctrl-C` interrupts, and the window size is real (`SIGWINCH`), which is
 * what a full-screen program needs to lay itself out.
 *
 * The rules this component follows:
 *
 * - xterm is imported lazily, so the app's first paint (and every Node-side test) does
 *   not pay for it, and a browser that never opens a terminal never downloads it.
 * - **A shell lives in a tab.** `+` opens another shell, and the `×` on a tab closes that
 *   tab's pty and nothing else — which is what makes `+` mean "another shell" instead of
 *   "throw this one away". Tabs are pure state (`terminal-tabs.ts`); a session hangs off its
 *   tab, so closing a tab cannot leave a pty running in a worker nobody can see.
 * - Every failure is shown. A terminal that silently does nothing is worse than one
 *   that says why it could not connect.
 * - `data-testid="terminal-output"` mirrors each tab's transcript in the DOM: xterm renders
 *   to its own canvas/layers, which a test (and a screen reader) cannot read.
 *
 * ## The chrome: clipboard actions and keys a touch screen does not have
 *
 * A terminal in a browser is missing two things a desktop terminal has: the ability to
 * select text with a mouse *and* reach the system clipboard, and modifier keys. So the
 * header carries copy / paste / cut-with-a-caveat / clear, and a key row above the screen
 * carries `CTRL`, `ALT`, `ESC`, `TAB` and the arrows (see `terminal-keys.ts` for why the two
 * modifiers are sticky rather than held).
 *
 * Each of those actions is honest about what it can do. "Cut" copies the selection and
 * clears the highlight, because nothing can remove a line from a shell's scrollback. "Clear"
 * drops the local scrollback, not the shell's history. A refused clipboard permission is
 * reported in the pane instead of a button that appears to work and does nothing.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Plus,
  RotateCcw,
  Scissors,
  Search,
  SquareTerminal,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";

import type { ProcessRegistry } from "@/agent/tools/processes";
import type { ShellOptions, TerminalSession } from "@/env/execution";
import { scanTerminalCwd } from "@/ports/terminal-cwd";
import { createOutputIdleWatcher, type OutputIdleWatcher } from "@/ui/terminal-activity";
import { countMatches, describeMatches, isSearchable } from "@/ui/terminal-search";
import { trackTerminalProcess } from "@/ui/terminal-process";
import { IconButton } from "@/ui/components/icon-button";
import {
  NO_MODIFIERS,
  TERMINAL_KEYS,
  encodeModifiedInput,
  toggleModifier,
  type KeyDefinition,
  type ModifierState,
} from "@/ui/terminal-keys";
import {
  setTerminalFontSize,
  stepTerminalFontSize,
  useTerminalFontSize,
} from "@/ui/terminal-preferences";
import {
  activeTabOf,
  addTab,
  closeTab,
  renameTab,
  restartTab,
  type ShellTab,
} from "@/ui/terminal-tabs";
import {
  clipboardKeyAction,
  copySelection as copyFromTerminal,
  cutSelection as cutFromTerminal,
  pasteClipboard,
  type ClipboardPort,
  type ClipboardResult,
} from "@/ui/terminal-clipboard";
import { createLocalUrlLinkProvider, createWorkspacePathLinkProvider, type LocalUrlTarget } from "@/ui/terminal-links";
import { TranscriptBuffer } from "@/ui/terminal-transcript";
import type { Connection, TerminalStatus } from "@/ui/terminal-connection";
import { TOUCH_TARGET_ICON } from "@/ui/touch";
import { cn } from "@/lib/utils";

export interface TerminalPanelProps {
  /** True once the environment reports ready; before that there is nothing to attach to. */
  ready: boolean;
  /** Guest path the shell starts in, shown in the header. */
  cwd: string;
  /** Opens a pty in the guest. Null until the environment exists. */
  openShell: ((options?: ShellOptions) => Promise<TerminalSession>) | null;
  /** Debug text when `openShell` rejects, e.g. "environment not ready". */
  unavailableReason?: string | null;
  /**
   * Reports the active shell's state to whoever shows the facts.
   *
   * The panel used to paint its own green dot; that dot is gone (user request: "remove the green
   * dot from the terminal panel and move its information into the debug popover"), so this is how
   * the fact reaches the popover. Optional, because a caller that renders the panel alone (the
   * tests, an acceptance page) has no popover to feed.
   */
  onConnectionChange?: (status: TerminalStatus) => void;
  /**
   * Opens a workspace-local URL the shell printed (`http://localhost:5173/`) in Larpable's
   * preview (PRD 07 §11.2). Without it, printed URLs are plain text: a new browser tab would
   * point at the user's machine, not the guest.
   */
  onOpenLocalUrl?: (target: { url: string; port: number; path: string }) => void;
  /**
   * Opens a directory in the workspace Explorer (PRD 08 §5.3, "open current directory in
   * Explorer"). Given the *tracked* directory — the shell's own report — so the button cannot
   * send the user somewhere the shell is not.
   */
  onOpenCwd?: (cwd: string) => void;
  /**
   * Opens a workspace path printed in the output (PRD 08 §8).
   *
   * Given a workspace-relative path that `terminal-paths.ts` already decided is safe and
   * identifiable, so the button cannot be given a host path or one that climbs out of the
   * workspace. Absent means printed paths stay plain text — the safe default, since the pane has no
   * way to know what the caller can open.
   */
  onOpenPath?: (path: string) => void;
  /**
   * Text to place at the active prompt, e.g. paths the Explorer asked to insert (PRD 08 §8).
   *
   * Declarative with a token rather than an imperative ref: the panel may have no tab yet, and an
   * intent that arrives before the first shell opens must not be silently dropped — `token` is what
   * makes a second request with the same text a new event.
   */
  insertAtPrompt?: { text: string; token: number };
  /**
   * Called when a command's output in any tab goes quiet, i.e. a command has probably finished
   * (PRD 08 §8, "refresh Explorer state after relevant filesystem changes").
   *
   * A hint, not a fact: the pty is a byte stream and cannot say what ran. The caller decides
   * whether reconciling the workspace is worth doing, and should debounce it.
   */
  onCommandFinished?: () => void;
  /**
   * The process registry, so a shell opened here appears in the process manager (PRD 08 §6).
   *
   * Optional because the pane is also rendered without one (tests, an acceptance page), where a
   * session must open exactly as before. The registry is not imported by this component: the pane
   * receives it, so the terminal does not gain a dependency on the agent.
   */
  processes?: ProcessRegistry | null;
}

const TRANSCRIPT_LIMIT = 12_000;
/** Transcript flushes are throttled: a build's progress bar can emit hundreds a second. */
const TRANSCRIPT_INTERVAL_MS = 100;

/** The slice of xterm this component drives, so a type import stays a type import. */
interface TerminalLike {
  cols: number;
  rows: number;
  getSelection(): string;
  clearSelection(): void;
  clear(): void;
  paste(data: string): void;
  focus(): void;
  dispose(): void;
}

/** One live tab, published upwards so the header can act on whichever tab is selected. */
interface TabHandle {
  terminal: TerminalLike;
  session: TerminalSession;
  fit(): void;
  focus(): void;
  /**
   * Re-draw this shell at a new text size.
   *
   * xterm takes the size as a constructor option, so changing it later means writing
   * `options.fontSize` — but the *cell* metrics change with it, which is why the fit and the
   * resize have to follow: a pane that re-draws at 16 px without re-measuring keeps the column
   * count of 12.5 px and overflows its own right edge, and the shell's `$COLUMNS` goes on lying
   * about where the line wraps.
   */
  setFontSize(size: number): void;
  /**
   * Run the search addon over this shell's scrollback (PRD 08 §5.1).
   *
   * An empty query **clears** rather than searches: xterm treats `""` as matching everywhere, so
   * passing it through paints the entire scrollback as a highlight and leaves the user unable to
   * read the log they were trying to search. The guard lives here, at the one place the addon is
   * called, so no caller has to remember it.
   */
  search(query: string, options?: { caseSensitive?: boolean; backwards?: boolean }): void;
  /** Remove the search highlights, leaving the scrollback as it was. */
  clearSearch(): void;
}

const TERMINAL_THEME = {
  background: "#0b1020",
  foreground: "#e7ecf5",
  cursor: "#7dd3fc",
  cursorAccent: "#0b1020",
  selectionBackground: "#2b3a5a",
  black: "#0b1020",
  red: "#ff8080",
  green: "#7ee787",
  yellow: "#ffd479",
  blue: "#82aaff",
  magenta: "#d2a8ff",
  cyan: "#7dd3fc",
  white: "#e7ecf5",
} as const;

type Notice = { kind: "ok" | "error"; text: string };

/**
 * The transcript mirror's classes, in one place because a unit test pins two of them.
 *
 * `sr-only` keeps it out of sight; `select-none` keeps it out of *selections*. Measured in
 * Chromium: a drag that left the terminal extended the document's selection over the pane and a
 * copy put 51 characters of pane text (rows plus prompt) on the clipboard — the mirror holds the
 * entire transcript, so it must never be selectable. It stays in the accessibility tree.
 */
export const TRANSCRIPT_MIRROR_CLASS = "sr-only select-none";

/** The clipboard API, or null when this context has none (plain http, an old browser). */
function clipboard(): ClipboardPort | null {
  const api = (globalThis.navigator as Navigator | undefined)?.clipboard as
    | { readText?: () => Promise<string>; writeText?: (text: string) => Promise<void> }
    | undefined;
  if (!api || typeof api.readText !== "function" || typeof api.writeText !== "function") {
    return null;
  }
  return { readText: () => api.readText!(), writeText: (text) => api.writeText!(text) };
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** The label being typed, and which tab it belongs to. One rename at a time, like a file tree. */
interface Renaming {
  id: string;
  draft: string;
}

export function TerminalPanel({
  ready,
  cwd,
  openShell,
  unavailableReason,
  onConnectionChange,
  onOpenLocalUrl,
  onOpenCwd,
  onOpenPath,
  insertAtPrompt,
  onCommandFinished,
  processes,
}: TerminalPanelProps) {
  const [tabs, setTabs] = useState<ShellTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<
    Record<string, { connection: Connection; error: string | null; cwd: string | null }>
  >({});
  const [modifiers, setModifiers] = useState<ModifierState>(NO_MODIFIERS);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  /**
   * The search bar (PRD 08 §5.1 "search within output").
   *
   * Closed by default: a terminal is for typing into, and a permanently open field would steal
   * the keystrokes the shell is waiting for. The query is deliberately *not* cleared when the bar
   * closes — reopening it on the same word is the common case when scanning a long log, and the
   * highlights are cleared separately so the scrollback is readable in between.
   */
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  // Mirrors `renaming` for the commit path: Enter and blur can both fire for one keystroke, and
  // whichever runs second must find nothing left to commit rather than commit a stale draft.
  const renamingRef = useRef<Renaming | null>(null);
  // The panel and the Settings page both own this one number (`terminal-preferences.ts`), so it
  // is read from the shared store rather than held here: a size changed in the sheet must re-flow
  // the shell that is already running behind it.
  const fontSize = useTerminalFontSize();

  const handlesRef = useRef(new Map<string, TabHandle>());
  /** Each tab's transcript mirror, for counting matches without asking xterm for its buffer. */
  const transcriptsRef = useRef(new Map<string, string>());
  /** Whether the search bar is open, readable from callbacks that must not re-subscribe. */
  const searchingRef = useRef(false);
  /** Bumped when a transcript changes while the bar is open, so the count re-renders. */
  const [, setTranscriptTick] = useState(0);
  const modifiersRef = useRef<ModifierState>(NO_MODIFIERS);
  const tabsRef = useRef<ShellTab[]>([]);
  const activeIdRef = useRef<string | null>(null);
  const nextNumberRef = useRef(1);
  const autoOpenedRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // Read through a ref so a new callback identity never re-runs a tab's effect (and its pty).
  const openLocalUrlRef = useRef(onOpenLocalUrl);
  openLocalUrlRef.current = onOpenLocalUrl;
  const openPathRef = useRef(onOpenPath);
  openPathRef.current = onOpenPath;
  // Read at fire time inside `ShellTab`'s reader loop, so a caller that changes identity does not
  // tear down and re-open every pty.
  const commandFinishedRef = useRef(onCommandFinished);
  commandFinishedRef.current = onCommandFinished;

  const applyModifiers = useCallback((next: ModifierState) => {
    modifiersRef.current = next;
    setModifiers(next);
  }, []);

  /**
   * Commit the label being typed, or keep the old one when there is nothing to commit.
   *
   * `renameTab` already refuses an empty name — it returns the tabs unchanged — so this is only
   * about leaving edit mode: an Enter on a field the user cleared keeps the old label rather than
   * leaving a blank tab. The draft lives in a ref as well as in state, because a blur and an Enter
   * can both fire for one keystroke and only the first may commit.
   */
  const commitRename = useCallback((commit: boolean) => {
    const current = renamingRef.current;
    renamingRef.current = null;
    setRenaming(null);
    if (current === null || !commit) return;
    const next = renameTab(tabsRef.current, current.id, current.draft);
    tabsRef.current = next;
    setTabs(next);
  }, []);

  const startRename = useCallback((tab: ShellTab) => {
    const next: Renaming = { id: tab.id, draft: tab.label };
    renamingRef.current = next;
    setRenaming(next);
  }, []);

  const openTab = useCallback(() => {
    const result = addTab(tabsRef.current, nextNumberRef.current);
    nextNumberRef.current = result.nextNumber;
    tabsRef.current = result.tabs;
    activeIdRef.current = result.tab.id;
    setTabs(result.tabs);
    setActiveId(result.tab.id);
    setNotice(null);
  }, []);

  const closeShell = useCallback((id: string) => {
    const result = closeTab(tabsRef.current, id, activeIdRef.current);
    tabsRef.current = result.tabs;
    activeIdRef.current = result.activeId;
    setTabs(result.tabs);
    setActiveId(result.activeId);
    handlesRef.current.delete(id);
    setStatuses((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    setNotice(null);
  }, []);

  /**
   * Restart a tab's shell (PRD 08 §5.2).
   *
   * Bumping the tab's `generation` is the whole implementation: the pty effect depends on it, so
   * React tears the old session down and opens a new one in the same tab. The status is cleared
   * because the old connection says nothing about the new one — leaving a green dot over a shell
   * that has not started yet would be the pane's version of a fake working directory.
   */
  const restartShell = useCallback((id: string) => {
    const result = restartTab(tabsRef.current, id);
    if (result.tab === null) return;
    tabsRef.current = result.tabs;
    setTabs(result.tabs);
    setStatuses((current) => {
      const previous = current[id];
      if (previous === undefined) return current;
      // The directory is kept: the new shell starts where the pane tells it to, which is the
      // opening directory, so a stale reported path must not survive as if it were still true.
      return { ...current, [id]: { connection: "waiting", error: null, cwd: null } };
    });
    setNotice(null);
  }, []);

  const reportStatus = useCallback((id: string, connection: Connection, error: string | null) => {
    setStatuses((current) => {
      const previous = current[id];
      if (previous?.connection === connection && previous.error === error) return current;
      // The directory survives a status change: a shell that reconnects has not moved.
      return { ...current, [id]: { connection, error, cwd: previous?.cwd ?? null } };
    });
  }, []);

  /**
   * The active tab's transcript, kept for the search bar's match count.
   *
   * Held per tab and pruned with the tab, like `statuses`, because closing a tab must not leave
   * its output behind for a count that would then describe a shell nobody can see.
   */
  /**
   * Open or close the search bar.
   *
   * Closing always clears the highlights: the bar's whole job is to mark the scrollback, so
   * leaving it marked after the bar is gone would leave a log painted yellow with nothing on
   * screen to explain why. The query itself is kept — reopening on the same word is the common
   * case when scanning a long build.
   */
  const toggleSearch = useCallback(() => {
    setSearching((open) => {
      const next = !open;
      searchingRef.current = next;
      if (!next) currentHandle()?.clearSearch();
      return next;
    });
  }, []);

  const reportTranscript = useCallback((id: string, text: string) => {
    transcriptsRef.current.set(id, text);
    // The count is derived at render from this ref, so a re-render has to be requested — but only
    // when the bar is open. A closed bar counting every flush would re-render the whole pane on
    // every line a build prints.
    if (searchingRef.current) setTranscriptTick((tick) => tick + 1);
  }, []);

  /** A shell reported where it is (PRD 08 §5.3). Only the shell's own word updates this. */
  const reportCwd = useCallback((id: string, cwd: string) => {
    setStatuses((current) => {
      const previous = current[id];
      if (previous?.cwd === cwd) return current;
      return {
        ...current,
        [id]: { connection: previous?.connection ?? "connecting", error: previous?.error ?? null, cwd },
      };
    });
  }, []);

  const register = useCallback((id: string, handle: TabHandle | null) => {
    if (handle === null) handlesRef.current.delete(id);
    else handlesRef.current.set(id, handle);
  }, []);

  // The first shell opens itself once the guest is ready — but only once: after the user
  // closes every tab, an automatic re-open would fight them.
  useEffect(() => {
    if (!ready || openShell === null || autoOpenedRef.current) return;
    autoOpenedRef.current = true;
    openTab();
  }, [ready, openShell, openTab]);

  // Inserting is a write to the pty, not a paste into the widget: xterm renders what the shell
  // echoes back, so the two agree about the line, and the user can edit it before pressing Enter.
  const lastInsertToken = useRef<number | null>(null);
  useEffect(() => {
    if (insertAtPrompt === undefined) return;
    if (lastInsertToken.current === insertAtPrompt.token) return;
    lastInsertToken.current = insertAtPrompt.token;
    const tab = activeIdRef.current;
    const handle = tab === null ? null : (handlesRef.current.get(tab) ?? null);
    // No tab yet: the request is dropped rather than queued, because by the time a shell opens the
    // user is in a different context and text appearing at a fresh prompt would be a surprise.
    if (handle === null) return;
    handle.session.write(insertAtPrompt.text).catch(() => undefined);
    handle.focus();
  }, [insertAtPrompt]);

  const selectTab = useCallback((id: string) => {
    activeIdRef.current = id;
    setActiveId(id);
    setNotice(null);
  }, []);

  const currentHandle = (): TabHandle | null => {
    const id = activeIdRef.current;
    return id === null ? null : (handlesRef.current.get(id) ?? null);
  };

  /**
   * Every clipboard action reports the result the same way, and never touches the DOM: the text
   * comes from `terminal.getSelection()` inside `terminal-clipboard.ts` (see that file for the
   * measured reason — the browser's own copy takes the *document's* selection, which includes the
   * pane's transcript mirror).
   */
  const reportClipboard = useCallback((result: ClipboardResult) => {
    setNotice({ kind: result.ok ? "ok" : "error", text: result.notice });
  }, []);

  const copySelection = useCallback(async (): Promise<string | null> => {
    const result = await copyFromTerminal(currentHandle()?.terminal ?? null, clipboard());
    reportClipboard(result);
    return result.ok ? result.text : null;
  }, [reportClipboard]);

  const paste = useCallback(async (): Promise<void> => {
    reportClipboard(await pasteClipboard(currentHandle()?.terminal ?? null, clipboard()));
  }, [reportClipboard]);

  const cut = useCallback(async (): Promise<void> => {
    reportClipboard(await cutFromTerminal(currentHandle()?.terminal ?? null, clipboard()));
  }, [reportClipboard]);

  const clearScreen = useCallback(() => {
    const handle = currentHandle();
    handle?.terminal.clear();
    handle?.focus();
    setNotice({ kind: "ok", text: "Terminal cleared." });
  }, []);

  /**
   * Ctrl/Cmd+C and Ctrl/Cmd+X, handled here rather than by the browser.
   *
   * Measured in Chromium: the header buttons move focus out of the terminal, and after that the
   * browser's own copy takes the *document's* selection — which is the pane, its header and the
   * sr-only transcript mirror — while xterm's copy handler (bound to the terminal element) never
   * runs at all. This listener sits on the panel in the capture phase, so it runs before xterm's
   * textarea handler and can stop the event; with nothing selected it does nothing, because `^C`
   * is how a user interrupts a build.
   */
  useEffect(() => {
    const element = rootRef.current;
    if (element === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = clipboardKeyAction(
        event.key,
        event.ctrlKey || event.metaKey,
        currentHandle()?.terminal.getSelection() ?? "",
      );
      if (action === "passthrough") return;
      event.preventDefault();
      event.stopPropagation();
      void (action === "copy" ? copySelection() : cut());
    };
    element.addEventListener("keydown", onKeyDown, true);
    return () => {
      element.removeEventListener("keydown", onKeyDown, true);
    };
  }, [copySelection, cut]);

  const pressKey = useCallback(
    (key: KeyDefinition) => {
      const handle = currentHandle();
      if (key.modifier !== undefined) {
        applyModifiers(toggleModifier(modifiersRef.current, key.modifier));
        handle?.focus();
        return;
      }
      handle?.session.write(key.sequence).catch((cause: unknown) => {
        setNotice({ kind: "error", text: messageOf(cause) });
      });
      handle?.focus();
      setNotice(null);
    },
    [applyModifiers],
  );

  const active = activeTabOf(tabs, activeId);
  const activeStatus = active === null ? null : (statuses[active.id] ?? null);
  const attached = activeStatus?.connection === "connected";
  const activeConnection = active === null ? null : (activeStatus?.connection ?? "connecting");
  const activeError = activeStatus?.error ?? null;
  /**
   * The directory the header shows: the shell's own report once it has one, and the directory the
   * session opened in before that. Never derived from what was typed — §5.3 forbids a fake.
   */
  const shownCwd = activeStatus?.cwd ?? cwd;

  /**
   * The match count for the search bar.
   *
   * Computed from the active tab's transcript rather than from the addon: `@xterm/addon-search`
   * reports results for the viewport, so its count answers "how many can I see", not "how many
   * are there". §5.1 asks for search *within output*, and a number that changes as the user
   * scrolls would be worse than none.
   */
  const searchable = isSearchable(query);
  const matchCount = searchable
    ? countMatches((transcriptsRef.current.get(active?.id ?? "") ?? "").split("\n"), query, {
        caseSensitive,
      })
    : 0;

  // The size is applied to every live shell, not only the visible one: a hidden tab is a running
  // program, and leaving it at the old cell grid would make it re-fit — and re-wrap its output —
  // the first time the user switched back to it. A shell still opening has no terminal yet; its
  // constructor reads the current value when it gets there.
  useEffect(() => {
    for (const handle of handlesRef.current.values()) {
      try {
        handle.setFontSize(fontSize);
      } catch {
        // A disposed terminal: the tab's own cleanup is already on its way.
      }
    }
  }, [fontSize]);

  // Clamped, not wrapped: the buttons go `disabled` at the ends rather than jumping from the
  // largest size back to the smallest, which would be a control that lies about its direction.
  const smallerSize = stepTerminalFontSize(fontSize, -1);
  const largerSize = stepTerminalFontSize(fontSize, 1);

  // The fact the header's dot used to paint, handed to the debug popover instead (user request:
  // "remove the green dot from the terminal panel and move its information into the debug
  // popover"). An effect rather than a line in `reportStatus`, because closing the selected tab
  // moves the active shell without any new status being reported, and the answer would then be
  // the closed tab's.
  useEffect(() => {
    onConnectionChange?.({ shells: tabs.length, connection: activeConnection, error: activeError });
  }, [onConnectionChange, tabs.length, activeConnection, activeError]);

  const modifierHints = [modifiers.ctrl ? "CTRL" : null, modifiers.alt ? "ALT" : null].filter(
    (value): value is string => value !== null,
  );

  return (
    <div
      ref={rootRef}
      data-testid="terminal-panel"
      data-connection={activeStatus?.connection ?? "waiting"}
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-slate-800 bg-[#0b1020]"
    >
      {/* Tabs: one shell each. `+` opens another; the × closes only that one. */}
      <div
        data-testid="terminal-tabs"
        role="tablist"
        aria-label="Shells"
        className="flex items-center gap-0.5 overflow-x-auto border-b border-slate-800 px-1.5 py-0.5"
      >
        {tabs.map((tab) => {
          const selected = tab.id === active?.id;
          const status = statuses[tab.id]?.connection ?? "connecting";
          const editing = renaming?.id === tab.id;
          return (
            <span
              key={tab.id}
              className={cn(
                "flex shrink-0 items-center gap-0.5 rounded-md border px-1 py-0",
                selected
                  ? "border-slate-600 bg-slate-800/80 text-slate-100"
                  : "border-transparent bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200",
              )}
            >
              {editing ? (
                // A field *instead of* the tab button, not beside it: a tab that is being renamed
                // is no longer a link, and swapping the element is what lets the field take focus
                // without a keyboard user tabbing through two controls that mean the same thing.
                <input
                  data-testid={`terminal-tab-rename-${tab.id}`}
                  aria-label={`Rename ${tab.label}`}
                  value={renaming.draft}
                  autoFocus
                  spellCheck={false}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => {
                    const next = { id: tab.id, draft: event.target.value };
                    renamingRef.current = next;
                    setRenaming(next);
                  }}
                  // Enter commits, Escape reverts, and losing focus commits — the same three ways
                  // out the project card's rename form has, minus the buttons a 15 px tab strip has
                  // no room for. Leaving without choosing is not a fourth answer: a field the user
                  // clicked away from should keep what they typed, or the typing was wasted.
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitRename(true);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      commitRename(false);
                    }
                  }}
                  onBlur={() => commitRename(true)}
                  // 16 px on a phone and a coarse pointer for the same reason as the preview's
                  // address field: iOS zooms the whole app into any smaller input.
                  className="w-24 rounded border border-sky-400/70 bg-slate-950 px-0.5 font-mono text-[10.5px] text-slate-100 outline-none max-lg:text-base pointer-coarse:text-base"
                />
              ) : (
                <button
                  type="button"
                  role="tab"
                  id={`terminal-tab-${tab.id}`}
                  data-testid={`terminal-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls={`terminal-tabpanel-${tab.id}`}
                  aria-label={`${tab.label} (${status})`}
                  title={`${tab.label} (${status}) — double-click to rename`}
                  onClick={() => selectTab(tab.id)}
                  onDoubleClick={() => startRename(tab)}
                  // A tab is one line of text inside the strip, so it takes the *inline* floor —
                  // 24 px, WCAG 2.5.8 — instead of the 36 px block one. The block floor gave a
                  // two-tab strip 40 px of height for 15 px of words (user request: "the Shell <N>
                  // tab in the terminal pane has too high a y padding around the Shell <B> text").
                  // `data-inline` is what tells the mobile audit which floor applies; it measures
                  // `getBoundingClientRect()` rather than reading class names
                  // (`scripts/mobile-acceptance.ts`), so the two cannot drift apart.
                  data-inline="true"
                  className="inline-flex max-w-32 items-center truncate px-0.5 py-0.5 font-mono text-[10.5px] leading-tight max-lg:min-h-6"
                >
                  {tab.label}
                </button>
              )}
              <button
                type="button"
                data-testid={`terminal-tab-restart-${tab.id}`}
                // Same 24 px inline floor as the tab and its close button: three controls share a
                // 24 px row, so this one may not be the block size.
                data-inline="true"
                aria-label={`Restart ${tab.label}`}
                title={`Restart ${tab.label} — ends this shell and starts a new one in the same tab`}
                onClick={() => restartShell(tab.id)}
                disabled={!ready}
                className="flex size-6 shrink-0 items-center justify-center rounded text-slate-500 outline-none hover:bg-slate-700 hover:text-slate-100 focus-visible:ring-[3px] focus-visible:ring-sky-400/70 disabled:opacity-40"
              >
                <RotateCcw aria-hidden="true" className="size-2.5" />
              </button>
              <button
                type="button"
                data-testid={`terminal-tab-close-${tab.id}`}
                // Inline in a 24 px tab row, so it takes the WCAG 2.5.8 floor (24 px) rather
                // than the 32 px the standalone actions use; the test reads `data-inline`.
                data-inline="true"
                aria-label={`Close ${tab.label}`}
                title={`Close ${tab.label}`}
                onClick={() => closeShell(tab.id)}
                className="flex size-6 shrink-0 items-center justify-center rounded text-slate-500 outline-none hover:bg-slate-700 hover:text-slate-100 focus-visible:ring-[3px] focus-visible:ring-sky-400/70"
              >
                <X aria-hidden="true" className="size-2.5" />
              </button>
            </span>
          );
        })}
        <button
          type="button"
          data-testid="terminal-new-shell"
          aria-label="New shell tab"
          title="New shell tab"
          onClick={openTab}
          disabled={!ready}
          // 32 px is a pointer's size; a thumb gets the 44 px floor below `lg`, same as every
          // other icon button in the app.
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded text-slate-400 outline-none hover:bg-slate-800 hover:text-slate-100 focus-visible:ring-[3px] focus-visible:ring-sky-400/70 disabled:opacity-40",
            TOUCH_TARGET_ICON,
          )}
        >
          <Plus aria-hidden="true" className="size-3.5" />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1 border-b border-slate-800 px-1.5 py-0.5">
        <SquareTerminal aria-hidden="true" className="size-3.5 text-slate-400" />
        {onOpenCwd === undefined ? (
          <span data-testid="terminal-cwd" title={shownCwd} className="max-w-[16rem] truncate font-mono text-[11px] text-slate-200">{shownCwd}</span>
        ) : (
          // The directory is also the way into the Explorer: §5.3 asks for exactly this pair,
          // and making the text the button keeps the strip one row tall.
          <button
            data-testid="terminal-cwd"
            type="button"
            title={`Open ${shownCwd} in the Explorer`}
            onClick={() => onOpenCwd(shownCwd)}
            className="max-w-[16rem] truncate rounded px-0.5 font-mono text-[11px] text-slate-200 outline-none hover:bg-slate-800 hover:text-slate-100 focus-visible:ring-[3px] focus-visible:ring-sky-400/70"
          >
            {shownCwd}
          </button>
        )}
        {/* Search lives beside the directory rather than in the tools row on the right: it acts
            on this pane's output, and keeping it next to the thing it searches is what makes the
            relationship visible. A glyph with an accessible name, like its neighbours. */}
        <button
          type="button"
          data-testid="terminal-search-toggle"
          aria-label="Search output"
          aria-expanded={searching}
          title="Search output"
          onClick={toggleSearch}
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded outline-none focus-visible:ring-[3px] focus-visible:ring-sky-400/70",
            searching
              ? "bg-slate-700 text-sky-300"
              : "text-slate-400 hover:bg-slate-800 hover:text-slate-100",
            TOUCH_TARGET_ICON,
          )}
        >
          <Search aria-hidden="true" className="size-3.5" />
        </button>
        {searching ? (
          <span className="flex min-w-0 items-center gap-0.5">
            <input
              data-testid="terminal-search-input"
              aria-label="Search terminal output"
              // The one field in the pane the user types into *instead of* the shell: it takes
              // focus on open so a search is one keystroke away, and Escape gives the shell back.
              autoFocus
              spellCheck={false}
              value={query}
              onChange={(event) => {
                const next = event.target.value;
                setQuery(next);
                // Every keystroke searches: with `incremental` this highlights as you type, which
                // is the only way to find the interesting line in a log you have not read.
                currentHandle()?.search(next, { caseSensitive });
              }}
              onKeyDown={(event) => {
                // Escape closes the bar and clears the highlights, because a scrollback left
                // painted yellow is a log the user cannot read. Enter is a next-match, the same
                // as the button, so the keyboard and pointer agree.
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  currentHandle()?.clearSearch();
                  setSearching(false);
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  currentHandle()?.search(query, { caseSensitive, backwards: event.shiftKey });
                }
              }}
              placeholder="Find in output"
              className="w-28 rounded border border-slate-700 bg-slate-950 px-1 py-0 font-mono text-[10.5px] text-slate-100 outline-none placeholder:text-slate-500 focus:border-sky-400/70 max-lg:w-36"
            />
            <button
              type="button"
              data-testid="terminal-search-case"
              aria-label="Match case"
              aria-pressed={caseSensitive}
              title="Match case"
              onClick={() => {
                const next = !caseSensitive;
                setCaseSensitive(next);
                // Re-run immediately: a toggle that only takes effect on the next keystroke reads
                // as broken, because the highlight does not change when it is pressed.
                currentHandle()?.search(query, { caseSensitive: next });
              }}
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded font-mono text-[10.5px] outline-none hover:bg-slate-800 focus-visible:ring-[3px] focus-visible:ring-sky-400/70",
                caseSensitive ? "bg-slate-700 text-sky-300" : "text-slate-400 hover:text-slate-100",
                TOUCH_TARGET_ICON,
              )}
            >
              Aa
            </button>
            <button
              type="button"
              data-testid="terminal-search-prev"
              aria-label="Previous match"
              title="Previous match"
              disabled={!searchable}
              onClick={() => currentHandle()?.search(query, { caseSensitive, backwards: true })}
              className="flex size-6 shrink-0 items-center justify-center rounded text-slate-400 outline-none hover:bg-slate-800 hover:text-slate-100 focus-visible:ring-[3px] focus-visible:ring-sky-400/70 disabled:opacity-40"
            >
              <ChevronUp aria-hidden="true" className="size-3" />
            </button>
            <button
              type="button"
              data-testid="terminal-search-next"
              aria-label="Next match"
              title="Next match"
              disabled={!searchable}
              onClick={() => currentHandle()?.search(query, { caseSensitive })}
              className="flex size-6 shrink-0 items-center justify-center rounded text-slate-400 outline-none hover:bg-slate-800 hover:text-slate-100 focus-visible:ring-[3px] focus-visible:ring-sky-400/70 disabled:opacity-40"
            >
              <ChevronDown aria-hidden="true" className="size-3" />
            </button>
            {/* A count the pane can defend: the addon reports only the viewport, so this comes
                from the transcript the pane already keeps. Empty until there is a query to
                answer, and never a fraction that would imply the addon's total is known. */}
            <span
              data-testid="terminal-search-count"
              aria-live="polite"
              className="shrink-0 whitespace-nowrap font-mono text-[10.5px] tabular-nums text-slate-400"
            >
              {describeMatches(matchCount, query)}
            </span>
          </span>
        ) : null}

        {/* The connection dot used to sit here, pushed right by `ml-auto` (user request: "remove
            the green dot from the terminal panel and move its information into the debug
            popover"). Its fact is a `Terminal` row in the popover now, beside the other six —
            readable from either pane, and not painted in this strip's own palette. `ml-auto`
            keeps the actions on the right edge where the dot left them. */}

        <div className="ml-auto flex items-center gap-0.5">
          {/* The text size, here as well as in Settings: the shell is the thing the size is for,
              and making the user leave the pane to change it (or remember where the setting is)
              is how a control goes unused. Steppers rather than a row of five sizes because the
              strip is 15 px tall — the same five values, in the same order, are segmented in the
              Settings page's Terminal row. */}
          <button
            type="button"
            data-testid="terminal-font-smaller"
            aria-label="Smaller terminal text"
            title="Smaller terminal text"
            disabled={fontSize === smallerSize}
            onClick={() => setTerminalFontSize(smallerSize)}
            className={cn(
              "flex size-6 shrink-0 items-center justify-center rounded font-mono text-[10.5px] text-slate-300 outline-none hover:bg-slate-800 hover:text-slate-100 focus-visible:ring-[3px] focus-visible:ring-sky-400/70 disabled:opacity-40",
              TOUCH_TARGET_ICON,
            )}
          >
            A−
          </button>
          <span
            data-testid="terminal-font-size"
            aria-live="polite"
            className="w-6 shrink-0 text-center font-mono text-[10.5px] tabular-nums text-slate-400"
          >
            {fontSize}
          </span>
          <button
            type="button"
            data-testid="terminal-font-larger"
            aria-label="Larger terminal text"
            title="Larger terminal text"
            disabled={fontSize === largerSize}
            onClick={() => setTerminalFontSize(largerSize)}
            className={cn(
              "flex size-6 shrink-0 items-center justify-center rounded font-mono text-[10.5px] text-slate-300 outline-none hover:bg-slate-800 hover:text-slate-100 focus-visible:ring-[3px] focus-visible:ring-sky-400/70 disabled:opacity-40",
              TOUCH_TARGET_ICON,
            )}
          >
            A+
          </button>
          {/* Pictograms, and the terminal's own palette rather than the app's: this strip sits on
              a near-black screen, where `text-muted-foreground` would be unreadable. `IconButton`
              still supplies the accessible name, the tooltip and the 32 px target. */}
          <IconButton
            testId="terminal-copy"
            label="Copy the selection"
            hint="Copy the terminal's selection, not the page's"
            className="size-7 text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
            onClick={() => void copySelection()}
            disabled={!attached}
          >
            <Copy aria-hidden="true" className="size-3.5" />
          </IconButton>
          <IconButton
            testId="terminal-paste"
            label="Paste from the clipboard"
            hint="Paste into the shell at the cursor"
            className="size-7 text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
            onClick={() => void paste()}
            disabled={!attached}
          >
            <ClipboardPaste aria-hidden="true" className="size-3.5" />
          </IconButton>
          <IconButton
            testId="terminal-cut"
            label="Cut: copy the selection and clear the highlight"
            hint="Copy the selection and clear the highlight (a shell's scrollback cannot be removed)"
            tone="stop"
            className="size-7 text-red-300 hover:bg-red-950/60 hover:text-red-100 disabled:opacity-40"
            onClick={() => void cut()}
            disabled={!attached}
          >
            <Scissors aria-hidden="true" className="size-3.5" />
          </IconButton>
          <IconButton
            testId="terminal-clear"
            label="Clear the terminal"
            hint="Clear the terminal's scrollback"
            tone="stop"
            className="size-7 text-red-300 hover:bg-red-950/60 hover:text-red-100 disabled:opacity-40"
            onClick={clearScreen}
            disabled={!attached}
          >
            <Trash2 aria-hidden="true" className="size-3.5" />
          </IconButton>
        </div>
      </div>

      {/* The keys a touch screen does not have. Sticky modifiers show their armed state. */}
      <div
        data-testid="terminal-keys"
        role="toolbar"
        aria-label="Terminal keys"
        // One row that must stay on one line, so the keys share the width: at 44 px per key
        // eight keys plus 2 px gaps fit 390 px exactly, and a wider set scrolls in place rather
        // than pushing the page sideways.
        className="flex items-center gap-0.5 overflow-x-auto border-b border-slate-800 px-1.5 py-0.5 max-lg:px-1"
      >
        {TERMINAL_KEYS.map((key) => {
          const armed =
            key.modifier === "ctrl" ? modifiers.ctrl : key.modifier === "alt" ? modifiers.alt : false;
          return (
            <button
              key={key.id}
              type="button"
              data-testid={`terminal-key-${key.id}`}
              aria-label={key.description}
              aria-pressed={key.modifier === undefined ? undefined : armed}
              title={key.description}
              disabled={!attached}
              onClick={() => pressKey(key)}
              className={cn(
                "shrink-0 rounded border px-1 py-0 font-mono text-[10.5px] leading-4 transition-colors",
                "disabled:opacity-40",
                // A keycap is 22 px tall, which is right for a hardware keyboard's row and wrong
                // for a thumb: below `lg` each key is a 44 x 44 target, still in one row.
                TOUCH_TARGET_ICON,
                armed
                  ? "border-sky-400 bg-sky-500/20 text-sky-200"
                  : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-slate-500 hover:text-slate-100",
              )}
            >
              {key.label}
            </button>
          );
        })}
        {modifierHints.length > 0 && (
          <span
            data-testid="terminal-modifiers"
            aria-live="polite"
            className="ml-1 shrink-0 font-mono text-[10.5px] text-sky-300"
          >
            {modifierHints.join("+")} armed: press a character
          </span>
        )}
      </div>

      {notice !== null && (
        <p
          data-testid="terminal-notice"
          data-kind={notice.kind}
          role="status"
          className={cn(
            "px-2 py-0.5 font-mono text-[11px]",
            notice.kind === "error" ? "bg-red-950/60 text-red-200" : "bg-slate-900/80 text-slate-300",
          )}
        >
          {notice.text}
        </p>
      )}

      <div className="relative min-h-0 flex-1">
        {tabs.map((tab) => (
          <ShellTab
            key={tab.id}
            tab={tab}
            active={tab.id === active?.id}
            ready={ready}
            cwd={cwd}
            openShell={openShell}
            unavailableReason={unavailableReason ?? null}
            modifiersRef={modifiersRef}
            openLocalUrlRef={openLocalUrlRef}
            openPathRef={openPathRef}
            commandFinishedRef={commandFinishedRef}
            fontSize={fontSize}
            onConsumeModifiers={applyModifiers}
            onStatus={reportStatus}
            onCwd={reportCwd}
            onTranscript={reportTranscript}
            processes={processes ?? null}
            register={register}
          />
        ))}

        {tabs.length === 0 && (
          <div
            data-testid="terminal-empty"
            className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-2 text-center"
          >
            <SquareTerminal aria-hidden="true" className="size-5 text-slate-600" />
            <p className="font-mono text-[11.5px] text-slate-400">
              {ready ? "No shell open. Press + for a new shell." : "Boot Linux to get a shell in /workspace."}
            </p>
            {/* The machine's own sentence used to be printed here as well, and it is a toast now
                (user request: "DO NOT DUPLICATE: YOU ALREADY HAVE A TOAST") — the same words, over
                whichever pane the user is looking at, instead of at the bottom of this one. */}
          </div>
        )}
      </div>
    </div>
  );
}

interface ShellTabProps {
  tab: ShellTab;
  active: boolean;
  ready: boolean;
  cwd: string;
  openShell: ((options?: ShellOptions) => Promise<TerminalSession>) | null;
  unavailableReason: string | null;
  /** The panel's sticky-modifier state, shared by every tab (a ref, so it never re-subscribes). */
  modifiersRef: { current: ModifierState };
  /** The panel's `onOpenLocalUrl`, latest value; undefined means printed URLs stay plain text. */
  openLocalUrlRef: { current: ((target: LocalUrlTarget) => void) | undefined };
  /** The panel's `onOpenPath`, latest value; undefined means printed paths stay plain text. */
  openPathRef: { current: ((path: string) => void) | undefined };
  /** The panel's `onCommandFinished`, latest value; undefined means nothing to tell. */
  commandFinishedRef: { current: (() => void) | undefined };
  /**
   * The text size at mount. Only read here: changes arrive through `setFontSize` on the handle,
   * so this changing identity must *not* re-run the effect — that would close and re-open the pty
   * to redraw at a new size, which is how a running build gets killed by a font-size click.
   */
  fontSize: number;
  onConsumeModifiers(next: ModifierState): void;
  onStatus(id: string, connection: Connection, error: string | null): void;
  /** The shell reported its working directory (PRD 08 §5.3). */
  onCwd(id: string, cwd: string): void;
  /**
   * The tab's transcript mirror, reported upward for the search bar's match count.
   *
   * The mirror is the only place the whole output exists as text — xterm's own buffer exposes a
   * viewport, not a scrollback a pure function can count — so this is what the count reads.
   */
  onTranscript(id: string, text: string): void;
  /** The process registry, or null when this pane has none (see `TerminalPanelProps`). */
  processes: ProcessRegistry | null;
  register(id: string, handle: TabHandle | null): void;
}

/**
 * One shell in one tab.
 *
 * Its own effect, its own pty, its own transcript: closing the tab unmounts this component,
 * which closes the pty — that is the whole reason a session hangs off a tab rather than off
 * the panel. A hidden tab keeps its shell running (a build started in one tab must not die
 * because the user looked at another); it simply is not measured or focused until selected.
 */
function ShellTab({
  tab,
  active,
  ready,
  cwd,
  openShell,
  unavailableReason,
  modifiersRef,
  openLocalUrlRef,
  openPathRef,
  commandFinishedRef,
  fontSize,
  onConsumeModifiers,
  onStatus,
  onCwd,
  onTranscript,
  processes,
  register,
}: ShellTabProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<TabHandle | null>(null);
  const [connection, setConnection] = useState<Connection>("waiting");
  const [error, setError] = useState<string | null>(null);
  const [transcript, setTranscript] = useState("");
  // The size the *effect* reads when it constructs the terminal. A ref rather than the prop, so
  // a size change cannot be part of the effect's dependencies: re-running that effect tears the
  // pty down and opens a new one, and a font-size click must not kill a running build.
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;

  useEffect(() => {
    onStatus(tab.id, connection, error);
  }, [tab.id, connection, error, onStatus]);

  // A tab that becomes visible again has to re-measure: xterm cannot fit inside
  // `display: none`, so a hidden tab keeps its old size until it is shown.
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      try {
        handleRef.current?.fit();
        handleRef.current?.focus();
      } catch {
        // A collapsed container has no size to fit; the next resize fixes it.
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [active]);

  useEffect(() => {
    if (!ready || !openShell || !containerRef.current) {
      setConnection("waiting");
      return;
    }

    let disposed = false;
    let term: TerminalLike | null = null;
    let session: TerminalSession | null = null;
    let observer: ResizeObserver | null = null;
    let onData: { dispose: () => void } | null = null;
    let links: { dispose: () => void } | null = null;
    /** Ends this session's row in the process manager; null until the pty exists. */
    let finishTracked: ((exitCode?: number | null) => void) | null = null;
    /** Watches for the output going quiet; null until the pty exists. */
    let idleWatcher: OutputIdleWatcher | null = null;

    // The transcript is buffered and flushed on a timer, so a command that prints
    // thousands of lines costs a handful of renders instead of thousands. The buffer
    // always schedules its own flush: a chunk that arrives moments after the previous
    // flush must not wait for the *next* chunk, because the last line of a command has
    // nothing after it and would otherwise never reach the DOM.
    // The mirror is kept in a ref as well as in state: the parent's match count needs the text,
    // and reporting it from inside the `setTranscript` updater would be a side effect during
    // render. One local value, reported from the buffer callback where the chunk actually arrived.
    let transcriptText = "";
    const transcriptBuffer = new TranscriptBuffer((chunk: string) => {
      const next = transcriptText + chunk;
      transcriptText =
        next.length > TRANSCRIPT_LIMIT ? next.slice(next.length - TRANSCRIPT_LIMIT) : next;
      setTranscript(transcriptText);
      onTranscript(tab.id, transcriptText);
    }, TRANSCRIPT_INTERVAL_MS);

    void (async () => {
      setConnection("connecting");
      setError(null);
      setTranscript("");

      try {
        const [{ Terminal }, { FitAddon }, { SearchAddon }] = await Promise.all([
          import("@xterm/xterm"),
          import("@xterm/addon-fit"),
          // Loaded with the terminal for the same reason: it is only needed once a shell exists.
          import("@xterm/addon-search"),
        ]);
        // Loaded with the terminal, not at module scope: the CSS is only needed here.
        await import("@xterm/xterm/css/xterm.css");
        if (disposed || !containerRef.current) return;

        const terminal = new Terminal({
          convertEol: true,
          cursorBlink: true,
          fontFamily:
            'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
          fontSize: fontSizeRef.current,
          lineHeight: 1.25,
          scrollback: 5_000,
          theme: TERMINAL_THEME,
        });
        const fit = new FitAddon();
        terminal.loadAddon(fit);
        // The search addon highlights matches in the scrollback. It is loaded eagerly rather than
        // on the first Ctrl-F because loading it later would mean the first search either does
        // nothing or jumps, and a search that appears to ignore the first keystroke is worse than
        // a few kilobytes of bundle.
        const searchAddon = new SearchAddon();
        terminal.loadAddon(searchAddon);
        terminal.open(containerRef.current);
        fit.fit();
        terminal.focus();
        term = terminal as unknown as TerminalLike;

        // Always registered, but it offers no links while the panel has no callback, so a
        // caller without a preview gets plain text rather than underlines that do nothing.
        const localUrls = createLocalUrlLinkProvider(terminal, (target) =>
          openLocalUrlRef.current?.(target),
        );
        // Paths are a second provider rather than a second matcher inside the first: xterm asks
        // each provider independently, and a line can hold both a URL and a file name.
        const workspacePaths = createWorkspacePathLinkProvider(terminal, (path) =>
          openPathRef.current?.(path),
        );
        const urlLinks = terminal.registerLinkProvider({
          provideLinks: (y, callback) =>
            openLocalUrlRef.current ? localUrls.provideLinks(y, callback) : callback(undefined),
        });
        const pathLinks = terminal.registerLinkProvider({
          provideLinks: (y, callback) =>
            openPathRef.current ? workspacePaths.provideLinks(y, callback) : callback(undefined),
        });
        links = {
          dispose: () => {
            urlLinks.dispose();
            pathLinks.dispose();
          },
        };

        session = await openShell({ cwd, cols: terminal.cols, rows: terminal.rows });
        if (disposed) {
          await session.close().catch(() => undefined);
          return;
        }
        // Published to the process manager (§6) for as long as this pty lives. Tracked *after* the
        // session exists, so a tab that fails to open never leaves a phantom row, and finished on
        // every way out below — exit, error and unmount — because `finish` is idempotent and a pty
        // really can end twice.
        const tracked = trackTerminalProcess(
          processes,
          { label: tab.label, shell: null, cwd },
          () => session?.kill(),
          // The pty's own pid, so the process manager's row identifies a real guest process
          // (PRD 08 §6.2). `null` when the backend does not report one.
          session.pid ?? null,
        );
        finishTracked = tracked.finish;

        handleRef.current = {
          terminal: term,
          session,
          fit: () => fit.fit(),
          focus: () => terminal.focus(),
          setFontSize: (size) => {
            // xterm re-measures every cell from `fontSize`, but the DOM canvas keeps its old pixel
            // size until something asks it to reflow — hence the fit, and the resize after it: the
            // guest's idea of the window (`stty size`) is what a full-screen program lays itself
            // out with, so it has to hear about the new column count or it will draw past the edge.
            terminal.options.fontSize = size;
            fit.fit();
            session?.resize(terminal.cols, terminal.rows);
          },
          search: (query, options) => {
            // The empty-query guard is inside `isSearchable` so the rule is stated once, in the
            // module that documents why it exists, rather than restated at every call site.
            if (!isSearchable(query)) {
              searchAddon.clearDecorations();
              return;
            }
            const find = {
              caseSensitive: options?.caseSensitive === true,
              // `incremental` is what makes the highlight follow the typing instead of only
              // jumping when Enter is pressed.
              incremental: true,
            };
            if (options?.backwards === true) searchAddon.findPrevious(query, find);
            else searchAddon.findNext(query, find);
          },
          clearSearch: () => searchAddon.clearDecorations(),
        };
        register(tab.id, handleRef.current);
        setConnection("connected");

        onData = terminal.onData((raw) => {
          // Sticky modifiers are applied here, at the one place bytes leave the pane, so
          // the key row and the keyboard cannot disagree about what Ctrl-C means.
          const { data, consumed } = encodeModifiedInput(raw, modifiersRef.current);
          if (consumed !== modifiersRef.current) onConsumeModifiers(consumed);
          if (data.length === 0) return;
          void session?.write(data).catch((cause: unknown) => {
            if (disposed) return;
            setError(messageOf(cause));
          });
        });

        // A 60-column pane inside a wider window still needs the reflow, so one resize
        // observer serves both the layout change and the initial fit.
        if (typeof ResizeObserver !== "undefined") {
          observer = new ResizeObserver(() => {
            if (term === null) return;
            try {
              fit.fit();
              session?.resize(term.cols, term.rows);
            } catch {
              // A collapsed container has no size to fit; the next resize fixes it.
            }
          });
          observer.observe(containerRef.current);
        }

        const reader = session.output.getReader();
        const decoder = new TextDecoder();
        // PRD 08 §8: a command's output going quiet is the only signal this layer has that it
        // finished, so the Explorer can be relisted. The watcher is per-tab, because two shells can
        // be running two commands and each one finishing is its own event.
        idleWatcher = createOutputIdleWatcher({
          onIdle: () => commandFinishedRef.current?.(),
        });
        const idle = idleWatcher;
        /** An escape split across two reads, carried into the next one. */
        let cwdCarry = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          const text = decoder.decode(value, { stream: true });
          if (text.length === 0) continue;
          // The shell reports its directory in an OSC 7 escape (see `ports/terminal-cwd.ts`).
          // Scanned on the raw chunk, before the terminal consumes it, and with the previous
          // chunk's unfinished escape carried in, because an escape can be split across reads.
          const scan = scanTerminalCwd(cwdCarry + text);
          cwdCarry = scan.carry ?? "";
          const reported = scan.matches[scan.matches.length - 1];
          if (reported !== undefined) onCwd(tab.id, reported.path);
          idle.note(text);
          terminal.write(text);
          transcriptBuffer.push(text);
        }

        const tail = decoder.decode();
        if (tail.length > 0) {
          idle.note(tail);
          terminal.write(tail);
          transcriptBuffer.push(tail);
        }
        transcriptBuffer.flush();

        const end = await session.ended.catch(() => ({ type: "lost" as const }));
        if (disposed) return;
        if (end.type === "exit") {
          terminal.write(`\r\n\x1b[2m[shell exited with ${String(end.code)}]\x1b[0m\r\n`);
        } else if (end.type === "signal") {
          terminal.write(`\r\n\x1b[2m[shell killed by signal ${String(end.signal)}]\x1b[0m\r\n`);
        }
        // The code is the shell's own when it exited normally; a signal or a lost connection has
        // none, and null is the honest record of that.
        if (end.type === "exit") tracked.finish(end.code);
        else tracked.finish(null);
        finishTracked = null;
        setConnection("ended");
      } catch (cause) {
        if (disposed) return;
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(message);
        setConnection("error");
        term?.dispose();
        term = null;
        handleRef.current = null;
        register(tab.id, null);
      }
    })();

    return () => {
      disposed = true;
      // Covers exit, error and unmount alike: a pending quiet-period timer must not fire on behalf
      // of a shell that is gone, which is why this is here rather than on the happy path.
      idleWatcher?.stop();
      transcriptBuffer.dispose();
      observer?.disconnect();
      onData?.dispose();
      links?.dispose();
      // A tab that is closed, restarted or unmounted ends its process row here. Without this the
      // process manager would keep a row for a shell nobody can see.
      finishTracked?.(null);
      void session?.close().catch(() => undefined);
      term?.dispose();
      handleRef.current = null;
      register(tab.id, null);
    };
    // `tab.generation` is the restart switch (PRD 08 §5.2): bumping it re-runs this effect, which
    // closes the old pty and opens a new one in the same tab. `tab.id` alone would never change.
  }, [
    ready,
    openShell,
    cwd,
    tab.id,
    tab.generation,
    register,
    modifiersRef,
    openLocalUrlRef,
    onConsumeModifiers,
    onCwd,
    onTranscript,
    processes,
  ]);

  return (
    <div
      id={`terminal-tabpanel-${tab.id}`}
      role="tabpanel"
      aria-labelledby={`terminal-tab-${tab.id}`}
      data-tab-id={tab.id}
      className={cn("absolute inset-0", !active && "hidden")}
    >
      <div
        ref={containerRef}
        data-testid="terminal-screen"
        className="absolute inset-0 px-1.5 py-1"
      />

      {connection !== "connected" && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 px-1.5 py-1">
          <p
            className={cn(
              "font-mono text-[11.5px]",
              connection === "error" ? "text-red-300" : "text-slate-400",
            )}
          >
            {connection === "waiting"
              ? "Waiting for the guest…"
              : connection === "connecting"
                ? "Opening a shell in /workspace…"
                : connection === "ended"
                  ? "The shell exited. Press + for a new shell."
                  : (error ?? (unavailableReason ?? "The terminal could not connect."))}
          </p>
        </div>
      )}

      {error && connection === "connected" && (
        <p className="absolute inset-x-0 bottom-0 bg-red-950/70 px-2 py-0.5 font-mono text-[11px] text-red-200">
          <TriangleAlert aria-hidden="true" className="mr-1 inline size-3" />
          {error}
        </p>
      )}

      {/*
        A readable mirror of what the terminal printed. xterm draws into its own
        layers, so without this neither a screen reader nor a browser test can see the
        output at all.

        `select-none`: the mirror holds the *whole* transcript, and a mouse drag that
        leaves the terminal can otherwise extend the document's selection over it — which
        is how a "copy" of three words could put the entire pane on the clipboard. It stays
        in the accessibility tree; it is only kept out of selections.
      */}
      <pre
        data-testid="terminal-output"
        aria-live="polite"
        aria-atomic="false"
        className={TRANSCRIPT_MIRROR_CLASS}
      >
        {transcript}
      </pre>
    </div>
  );
}

/** Kept for callers that used the old name; the levels live in `terminal-connection.ts`. */
export type { Connection };
