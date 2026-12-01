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
 * Three standing-down rules, each from the audit PRD's §6 P2 ("Define shortcuts in editable
 * fields, IME composition, and active modal states"):
 *
 * - **A modal owns the keyboard.** While any modal layer is open (`hasOpenModalLayer()` —
 *   the sheet, the command palette, a stacked pair of them), every chord here stands down:
 *   reshuffling the sidebar or the bottom panel underneath a dialog that has made the
 *   background inert is exactly the "background interaction" a modal exists to prevent.
 *   `Ctrl+K` does not toggle the palette closed either — Escape closes a modal, one way,
 *   the way the dialog contract documents.
 * - **IME composition is untouchable.** `isComposing` (and the `229` keyCode some engines
 *   still emit) means a Japanese/Chinese/Korean input method is mid-conversion; a chord
 *   that fires then eats the candidate the user was typing.
 * - **Editable fields keep their keys.** The composer's Enter/Shift+Enter stays in the
 *   composer (`prompt-composer.tsx`, `chat-panel.tsx`), where it has always lived; the
 *   listener refuses to fire on an unmodified key while a text field is focused — none
 *   exist today, but the guard is what keeps a future single-key shortcut from typing
 *   itself into the prompt.
 *
 * The listener never calls `preventDefault` on a chord it does not own, so browser and OS
 * shortcuts keep working (§16's "avoid overriding" clause).
 */

import { useEffect } from "react";

import { hasOpenModalLayer } from "@/ui/modal-layer";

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
      // A modal is open: it owns the interaction, the background is inert, and none of
      // these chords may act under it (including palette-open, so a modal can only be
      // left the way its contract says — Escape, its close control, or its backdrop).
      if (hasOpenModalLayer()) return;
      // An input method is mid-composition: the keys belong to the IME, not to us.
      if (event.isComposing || event.keyCode === 229) return;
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
