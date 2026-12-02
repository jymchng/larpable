/**
 * `100dvh` is not quite enough on a phone, so this measures the viewport the browser is really
 * showing and hands the number to the shell.
 *
 * `dvh` fixed the old problem (a `100vh` page whose bottom sat under the URL bar); it did not fix
 * the keyboard. On iOS Safari the visual viewport shrinks when the prompt box is focused, while
 * the layout viewport \u2014 and therefore `dvh` \u2014 often keeps its height, so the composer ends up
 * below the keyboard exactly when the user is typing in it. `window.visualViewport.height` is the
 * one number that tracks what the user can actually see, so this hook returns it and the app's
 * root sets its height from it: the shell stays glued to the visible area without any per-panel
 * arithmetic.
 *
 * The fallback matters as much as the measurement: with no `visualViewport` (older browsers, and
 * every server render) the hook returns null, the caller keeps `100dvh`, and the layout is
 * exactly what it was before this file existed. `appHeight` is separated out so the decision is
 * testable without a window \u2014 which is the only way to test it in this suite.
 */

import { useEffect, useRef, useState } from "react";

/**
 * The height to use, in CSS pixels, or null to leave the stylesheet's `100dvh` alone.
 *
 * A visual viewport of 0 (a hidden tab, a transitional resize) and a non-finite number both come
 * back as "no news": writing them would shrink the shell to nothing for a frame. A visual
 * viewport taller than the layout viewport is clamped, because the shell must never claim more
 * room than the document has.
 */
export function appHeight(
  visualViewportHeight: number | null | undefined,
  layoutHeight: number,
): number | null {
  if (typeof visualViewportHeight !== "number" || !Number.isFinite(visualViewportHeight)) return null;
  if (visualViewportHeight <= 0) return null;
  if (!Number.isFinite(layoutHeight) || layoutHeight <= 0) return null;
  return Math.round(Math.min(visualViewportHeight, layoutHeight));
}

/**
 * The visible height in CSS pixels, or null until there is something to say.
 *
 * Returning null for the first paint is deliberate: the first frame uses the stylesheet's `dvh`,
 * so there is no flash of a zero-height shell while the effect measures.
 */
export function useAppHeight(): number | null {
  const [height, setHeight] = useState<number | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const viewport = window.visualViewport ?? null;
    const measure = (): void => {
      setHeight(appHeight(viewport?.height ?? null, window.innerHeight));
    };
    measure();
    // `resize` covers the keyboard and rotation; `scroll` covers iOS moving the visible area
    // instead of resizing it, which it does while the page is scrolled.
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    return () => {
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
    };
  }, []);

  return height;
}

/**
 * How much height the phone layout has to spend, as a word the stylesheet and the shell key on.
 *
 * - `roomy` — a portrait phone (or no measurement yet): the full chrome.
 * - `short` — under 500 px: a landscape phone, or a portrait one with the keyboard up. The
 *   header and the bottom bar compact themselves.
 * - `tiny`  — under 300 px: a landscape phone *with* the keyboard up (844 x 176 measured). The
 *   only thing worth the pixels is the field being typed in and what it is answering.
 */
export type ViewportRoom = "roomy" | "short" | "tiny";

export function viewportRoom(height: number | null): ViewportRoom {
  if (height === null) return "roomy";
  if (height < 300) return "tiny";
  if (height < 500) return "short";
  return "roomy";
}

const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/**
 * Whether focusing this element brings up a phone's on-screen keyboard: a text-like input, a
 * textarea, or a contenteditable host (CodeMirror's `.cm-content`; xterm types into a textarea).
 */
export function isTextEntry(element: Element | null | undefined): boolean {
  if (element === null || element === undefined) return false;
  const tag = element.tagName.toLowerCase();
  if (tag === "textarea") return true;
  if (tag === "input") {
    const type = (element.getAttribute("type") ?? "text").toLowerCase();
    return !NON_TEXT_INPUTS.has(type);
  }
  const editable = element.getAttribute("contenteditable");
  return editable !== null && editable !== "false";
}

/**
 * True while a text field anywhere in the document has focus. Half of "the keyboard is up"
 * (`useSoftKeyboardOpen` adds the other half, the visible area shrinking for it).
 */
export function useTextEntryFocus(): boolean {
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const update = (): void => {
      setTyping(isTextEntry(document.activeElement));
    };
    update();
    // `focusout` fires before the next element is focused, so re-read on the next frame
    // instead of trusting the event's target: moving from one field to another is not a blur.
    const later = (): void => {
      setTimeout(update, 0);
    };
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", later);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", later);
    };
  }, []);

  return typing;
}

/** How far (CSS px) the visible height must drop below its tallest at this width to be a keyboard. */
export const KEYBOARD_MIN_SHRINK_PX = 120;

/** Whether a visible height this far under the tallest seen at the same width means a keyboard. */
export function keyboardShrink(tallest: number, current: number): boolean {
  return tallest - current >= KEYBOARD_MIN_SHRINK_PX;
}

/**
 * True when the visible height has shrunk well below the tallest it has been at the current
 * width — which, while a text field has focus, is the on-screen keyboard. Focus alone is not
 * enough: the terminal focuses itself when it opens, and a programmatic focus does not raise a
 * phone keyboard, so hiding chrome on focus alone would take the bottom bar away with nothing
 * on screen to replace it. Keyed by width so a rotation starts a fresh baseline.
 */
export function useViewportShrunk(visibleHeight: number | null): boolean {
  const tallest = useRef(new Map<number, number>());
  if (visibleHeight === null || typeof window === "undefined") return false;
  const width = Math.round(window.innerWidth);
  const seen = Math.max(tallest.current.get(width) ?? 0, visibleHeight);
  tallest.current.set(width, seen);
  return keyboardShrink(seen, visibleHeight);
}

/**
 * The phone keyboard is up: a text field has focus *and* the visible area has shrunk for it.
 * This is what puts the bottom bar and the surface switcher away.
 */
export function useSoftKeyboardOpen(visibleHeight: number | null): boolean {
  const typing = useTextEntryFocus();
  const shrunk = useViewportShrunk(visibleHeight);
  return typing && shrunk;
}
