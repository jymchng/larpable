/**
 * The discovery page's one rAF loop, ported from the Scrolltide AI Studio skill's
 * `patterns/engine.md` (SELENE's `src/lib/scroll.ts`). One loop runs the page; each
 * scroll-driven section subscribes, reads its own position, and writes styles
 * straight onto its elements. Nothing goes through React state while scrolling, so
 * the page never re-renders mid-scroll.
 *
 * The deliberate deviation from the skill's default: **no Lenis**. Larpable is an
 * app whose landing scrolls in an inner container; Lenis smooths the document, it
 * does not smooth a pane, and the brief rules out a second scroll implementation
 * where the app already owns one. The wheel and the touchpad therefore scroll the
 * pane natively, and the loop only *reads* that scroll — which is exactly the
 * skill's fallback branch ("if the project already runs its own loop, drive the
 * sections from that one").
 */

type Tick = (time: number) => void;

const subscribers = new Set<Tick>();
let raf = 0;

/** Start the loop once per landing mount. Returns the stop function. */
export function startDiscoveryScroll(): () => void {
  if (raf !== 0) return () => undefined;
  const loop = (time: number): void => {
    subscribers.forEach((fn) => fn(time));
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  return () => {
    cancelAnimationFrame(raf);
    raf = 0;
  };
}

export function onFrame(fn: Tick): () => void {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

/**
 * Run `render(p)` for one pinned section, only while it is on screen inside
 * `container`, and only when its progress actually moved. The two guards are
 * what keep a page with five surfaces mounted cheap: a hidden surface has a
 * zero-height container, and an unchanged progress is not a frame of work.
 */
export function drive(
  section: HTMLElement,
  container: HTMLElement,
  render: (p: number) => void,
): () => void {
  let last = -1;
  return onFrame(() => {
    const cRect = container.getBoundingClientRect();
    if (cRect.height < 2) return; // the surface is hidden (another pane is on screen)
    const rect = section.getBoundingClientRect();
    if (rect.bottom < cRect.top || rect.top > cRect.bottom) return;
    const span = Math.max(1, rect.height - cRect.height);
    const p = Math.min(1, Math.max(0, (cRect.top - rect.top) / span));
    if (Math.abs(p - last) < 0.00005) return;
    last = p;
    render(p);
  });
}

/**
 * In-page navigation for the landing's own container: the closing CTA walks the
 * visitor back to the hero. `reducedMotion` skips the glide, per the house rule
 * that reduced motion keeps the mapping but not the smoothing.
 */
export function scrollToWithin(
  container: HTMLElement,
  target: HTMLElement | number,
  reducedMotion: boolean,
): void {
  const top = typeof target === "number" ? target : container.scrollTop + (target.getBoundingClientRect().top - container.getBoundingClientRect().top);
  container.scrollTo({ top, behavior: reducedMotion ? "auto" : "smooth" });
}
