/**
 * The application's keyboard shortcuts (UI PRD §16).
 *
 * Four global chords, all modifiered so a stray keypress can never trigger them, and all
 * mapped to actions the app actually owns (§16.1's rule for the palette is the rule for
 * these too):
 *
 * | Shortcut | Action |
 * |---|---|
 * | Ctrl/Cmd + K, Ctrl/Cmd + Shift + P | Command palette |
 * | Ctrl/Cmd + B | Toggle the sidebar |
 * | Ctrl/Cmd + J | Toggle the bottom panel |
 *
 * The composer's own Enter/Shift+Enter stays in the composer (`prompt-composer.tsx`,
 * `chat-panel.tsx`), where it has always lived; Escape belongs to the dialog that is open.
 * The listener refuses to fire while a text field is focused for the *unmodified* keys —
 * none exist today, but the guard is what keeps a future single-key shortcut from typing
 * itself into the prompt — and never calls `preventDefault` on a chord it does not own,
 * so browser and OS shortcuts keep working (§16's "avoid overriding" clause).
 */

import { useEffect } from "react";

export interface ShortcutActions {
  onPalette: () => void;
  onToggleSidebar: () => void;
  onToggleBottomPanel: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

/** Register the global shortcuts. Returns nothing; the effect cleans itself up. */
export function useKeyboardShortcuts(actions: ShortcutActions): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "k" || (key === "p" && event.shiftKey)) {
        event.preventDefault();
        actions.onPalette();
        return;
      }
      if (key === "b") {
        // Ctrl+B in a text field is the browser's bold convention in editors that run in
        // the page; there are none here, but the guard costs one line and keeps the rule.
        if (isEditableTarget(event.target) && !event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        actions.onToggleSidebar();
        return;
      }
      if (key === "j") {
        event.preventDefault();
        actions.onToggleBottomPanel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actions]);
}
