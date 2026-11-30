/**
 * Scroll arithmetic for the discovery page, ported from the Scrolltide AI Studio
 * skill's `patterns/engine.md` (itself the shared source of the SELENE and NAÏADE
 * builds). Every beat on the page is a window of progress; every window is eased
 * with `easeOutCubic` or `smoothstep`; nothing here is timed — the scrollbar is
 * the clock.
 *
 * The one adaptation to an app shell: Larpable's landing scrolls in an inner
 * container (the shell keeps every surface mounted; `body` never scrolls), so
 * `pinProgress` measures the *container's* box rather than the viewport's, and
 * stage heights are written in `cqh` so a phone's surface-switcher strip is
 * already accounted for. The maths is otherwise the library's own.
 */

export const clamp = (v: number, min = 0, max = 1): number => Math.min(max, Math.max(min, v));

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Where `v` sits between `a` and `b`, clamped to 0–1. The unit every beat is written in. */
export const range = (v: number, a: number, b: number): number => clamp((v - a) / (b - a));

export const smoothstep = (t: number): number => t * t * (3 - 2 * t);

export const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3);

/**
 * Progress through a tall section whose child is `position: sticky`, measured
 * against the scroll container the section lives in: 0 when the section's top
 * meets the container's visible top, 1 when the pinned child is about to unpin.
 */
export function pinProgress(
  section: HTMLElement,
  container: HTMLElement,
): { p: number; rect: DOMRect; cRect: DOMRect } {
  const rect = section.getBoundingClientRect();
  const cRect = container.getBoundingClientRect();
  const span = Math.max(1, rect.height - cRect.height);
  return { p: clamp((cRect.top - rect.top) / span), rect, cRect };
}
