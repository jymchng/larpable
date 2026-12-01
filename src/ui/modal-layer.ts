/**
 * The one modal-layer primitive every modal overlay in the app rides on: a layer stack for
 * arbitration, a focus trap, an inert background, pointer dismissal, and focus restoration.
 *
 * Why this exists: the accessibility audit (`prds/03-uiux-audit-enhancement-prd.md`, §6 P1)
 * found that `Sheet` declared `aria-modal="true"` without enforcing it — Tab walked straight
 * out of the sheet into the workspace behind it, the command palette never returned focus to
 * its opener, and nothing stopped `Ctrl+B` from reshuffling the sidebar while a sheet owned
 * the interaction. Each overlay had been accreting half of the contract; the audit's own
 * recommendation is one primitive, "avoid building subtly different traps for each overlay".
 *
 * The contract, as the PRD states it and as this module implements it:
 *
 * 1. **Modal means modal.** While a layer is open, Tab and Shift+Tab stay inside its surface
 *    (wrapping at the ends; with no focusable child, focus stays pinned to the surface itself).
 * 2. **The background cannot be reached.** Every direct child of `document.body` is marked
 *    `inert` — the browser then excludes it from sequential navigation, hit-testing and the
 *    accessibility tree — except the overlay's own root and the explicitly exempt notification
 *    host. `inert`, not a class: it is the platform's own notion of "not interactable", and it
 *    works identically for pointer, keyboard and assistive technology.
 * 3. **One arbitration stack.** Overlays register on open and leave on close; Escape and the
 *    wrap belong to the *topmost* layer only, so a sheet opened over another sheet closes in
 *    the order it was opened, and the second one's backdrop press cannot close the first.
 * 4. **Focus comes home.** On close, focus returns to the invoker — the first button in the
 *    caller's `anchorRef` wrapper, or whatever element held focus when the layer opened —
 *    whenever that element still exists and focus is not already somewhere the user chose
 *    (a background press, another control). When the invoker is gone the browser's own
 *    fallback applies (focus stays on `<body>`), which the tests pin down rather than hide.
 * 5. **Pointer dismissal is pointer-based.** `pointerdown` in the capture phase — the same
 *    signal mouse, touch and pen all emit — dismisses before the press can land on whatever
 *    sits underneath. A press inside the surface is never a dismissal; a press on an exempt
 *    notification pill dismisses the toast, not the modal.
 *
 * What deliberately stays *out* of this module: initial focus (each overlay knows whether the
 * surface or its input should take it), non-modal popovers (`components/popover.tsx` states
 * `aria-modal="false"` and must keep background interaction — they never register here), and
 * scroll locking (the shell keeps `body` unscrollable already; the audit's own note).
 *
 * jsdom has no layout engine and (still) no `inert` *behaviour*, only the attribute — so the
 * unit tests here pin the attribute and the wrap logic, and the browser keyboard behaviour is
 * exercised by `scripts/a11y-evidence.ts` in real Chromium. The two claims are kept separate
 * on purpose: an attribute is not a behaviour.
 */

import { useEffect, useRef, type RefObject } from "react";

/* ------------------------------------------------------------------ stack */

/** Monotonic ids; the array holds them oldest-first, so the last entry is the topmost layer. */
const layers: number[] = [];
let nextLayerId = 0;

/** Register an open modal layer. Returns its id; pair every call with `unregisterModalLayer`. */
export function registerModalLayer(): number {
  const id = nextLayerId;
  nextLayerId += 1;
  layers.push(id);
  return id;
}

/** Remove a layer from the stack. Unknown ids are ignored, so a double cleanup cannot throw. */
export function unregisterModalLayer(id: number): void {
  const at = layers.indexOf(id);
  if (at !== -1) layers.splice(at, 1);
}

/** True when `id` is the layer keyboard interaction belongs to right now. */
export function isTopmostModalLayer(id: number): boolean {
  return layers.length > 0 && layers[layers.length - 1] === id;
}

/** True while any modal layer is open — the global shortcuts' cue to stand down. */
export function hasOpenModalLayer(): boolean {
  return layers.length > 0;
}

/* --------------------------------------------------------- inert background */

/** The attribute marking a body child that must survive a modal (the toast host). */
export const MODAL_INERT_EXEMPT = "data-modal-inert-exempt";
/** The attribute every overlay's outermost element carries, so inert never lands on an overlay. */
export const MODAL_LAYER_ROOT = "data-modal-layer-root";

/**
 * Recompute the background's inertness from the current stack. Called on every register and
 * unregister, so opening a second layer cannot inert the first one's surface, and closing the
 * top of two restores inertness for the one beneath rather than dropping it entirely.
 */
export function syncModalInert(): void {
  if (typeof document === "undefined") return;
  const anyOpen = layers.length > 0;
  for (const child of Array.from(document.body.children)) {
    if (!(child instanceof HTMLElement)) continue;
    // An overlay root is never background; an exempt host (the toast stack) keeps announcing.
    if (child.hasAttribute(MODAL_LAYER_ROOT) || child.hasAttribute(MODAL_INERT_EXEMPT)) {
      child.removeAttribute("inert");
      continue;
    }
    if (anyOpen) child.setAttribute("inert", "");
    else child.removeAttribute("inert");
  }
}

/* ------------------------------------------------------------ focus helpers */

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
  'select:not([disabled]), textarea:not([disabled]), iframe, area[href], ' +
  '[tabindex]:not([tabindex="-1"])';

/**
 * The surface's reachable controls, in DOM order. `aria-hidden`, `hidden` and `inert`
 * subtrees are skipped; jsdom cannot measure boxes, so visibility beyond those markers is
 * the browser run's job, not this function's.
 */
export function focusableElementsIn(surface: HTMLElement): HTMLElement[] {
  const candidates = Array.from(surface.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    if (el.hidden) return false;
    if (el.getAttribute("aria-disabled") === "true") return false;
    // aria-hidden on an ancestor: content that is painted but not announced must not take focus.
    if (el.closest("[aria-hidden='true']") !== null) return false;
    // An inert ancestor inside the surface (a disabled overlay within the dialog).
    if (el.closest("[inert]") !== null) return false;
    return true;
  });
}

/**
 * Keep a Tab press inside `surface`. Returns true when the press was consumed (the caller's
 * handler then calls `preventDefault` through this function itself).
 *
 * Interior movement (one control to the next, no wrap) stays native: the browser's own
 * traversal honours DOM order and disabled state. The wrap, the entry from outside, and the
 * surface-with-nothing-focusable cases are what this function owns — they are exactly the
 * ones native traversal gets wrong once the background is inert.
 */
function trapTab(surface: HTMLElement, event: KeyboardEvent): boolean {
  const focusables = focusableElementsIn(surface);
  const active = document.activeElement;
  const inside = active instanceof Node && surface.contains(active);

  // A dialog with nothing to tab into pins focus to its surface: Escape stays reachable,
  // and the reader's virtual cursor does not wander into the inert background.
  if (focusables.length === 0) {
    event.preventDefault();
    if (!inside) surface.focus();
    return true;
  }

  const first = focusables[0] as HTMLElement;
  const last = focusables[focusables.length - 1] as HTMLElement;
  // The surface itself (focused on open, `tabindex="-1"`) and any stray outside focus are
  // both "not in the list": the next Tab enters from the correct end instead of escaping.
  const currentIndex = inside && active instanceof HTMLElement ? focusables.indexOf(active) : -1;

  if (!inside || currentIndex === -1) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
    return true;
  }

  if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
    return true;
  }
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
    return true;
  }
  return false;
}

/* ------------------------------------------------------------------- hook */

export interface ModalLayerOptions {
  /** Open state. The layer exists exactly while this is true. */
  open: boolean;
  /** The dialog surface: the element Tab must stay inside and presses must not leave. */
  surfaceRef: RefObject<HTMLElement | null>;
  /** Dismissal: Escape (topmost only) and a pointerdown outside the surface. */
  onClose: () => void;
  /**
   * The wrapper holding the control that opened the modal; focus returns to its first button.
   * When omitted, the element focused when the layer opened is remembered and used instead.
   */
  anchorRef?: RefObject<HTMLElement | null>;
}

/**
 * Ride a surface on the modal layer stack. Mount it in the overlay component while `open` is
 * true; the effect registers the layer, arms the trap, syncs inertness, and cleans all of it
 * up on close or unmount — including the focus return.
 */
export function useModalLayer({ open, surfaceRef, onClose, anchorRef }: ModalLayerOptions): void {
  const layerId = useRef<number | null>(null);
  // Whoever held focus when the layer opened — the palette's opener has no wrapper to query,
  // so the element itself is remembered. Skipped when it is inside the surface already.
  const invoker = useRef<HTMLElement | null>(null);
  // The close callback lives in a ref because callers pass inline closures: a fresh identity
  // per render must not re-arm the layer (re-arming would recapture the invoker and, worse,
  // run the cleanup's focus return in the middle of an open modal).
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    if (
      !(document.activeElement instanceof Node) ||
      !surfaceRef.current?.contains(document.activeElement)
    ) {
      invoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }

    const id = registerModalLayer();
    layerId.current = id;
    syncModalInert();

    const onKeyDown = (event: KeyboardEvent): void => {
      // Only the top layer owns the keyboard; a sheet opened over a sheet keeps its own Escape.
      if (!isTopmostModalLayer(id)) return;
      if (event.key === "Escape") {
        // Capture phase + stopPropagation: the dialog beneath this listener must not see the
        // key a second time, and no global shortcut may answer it either.
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key === "Tab") {
        const surface = surfaceRef.current;
        if (surface !== null) trapTab(surface, event);
      }
    };

    const onPointerDown = (event: PointerEvent): void => {
      // Only the top layer dismisses on a press; lower layers are covered by its scrim.
      if (!isTopmostModalLayer(id)) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      const surface = surfaceRef.current;
      if (surface !== null && surface.contains(target)) return;
      // A press that begins on a notification pill is aimed at the pill, not at the modal.
      if (target instanceof Element && target.closest(`[${MODAL_INERT_EXEMPT}]`) !== null) return;
      // Anything else is outside this layer's surface — including another overlay's
      // backdrop, which in a real browser is unreachable under the topmost scrim anyway.
      // The topmost layer owns the whole viewport, so its dismissal is the only answer.
      onCloseRef.current();
    };

    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      unregisterModalLayer(id);
      layerId.current = null;
      syncModalInert();

      // Focus home (PRD P1: "closing restores focus to the invoker when it still exists").
      const fallback = anchorRef?.current?.querySelector<HTMLElement>("button") ?? null;
      const target = fallback ?? invoker.current;
      invoker.current = null;
      if (target === null || !target.isConnected) return; // the documented body fallback
      const active = document.activeElement;
      const stillInside =
        surfaceRef.current !== null && active instanceof Node && surfaceRef.current.contains(active);
      // Restore when focus is still inside the closing surface, or when it is loose on body —
      // the two shapes a dismissal leaves behind. If the user has already landed elsewhere
      // (a background press on a control), their choice stands.
      if (stillInside || active === document.body || active === null) target.focus();
    };
    // `onClose` rides in its ref; `anchorRef`/`surfaceRef` are stable ref objects. Only the
    // open flip may arm or disarm the layer.
  }, [open, surfaceRef, anchorRef]);
}
