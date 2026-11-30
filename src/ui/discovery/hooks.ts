/**
 * The three hooks the Scrolltide builds pair with the scroll engine — reduced
 * motion, once-only reveals, and the fitted wordmark — ported from SELENE's
 * `src/hooks/` with the guards a test environment needs (jsdom has neither
 * `IntersectionObserver` nor `ResizeObserver`; the hooks degrade to "everything
 * visible", which is also the no-JavaScript state).
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

/** jsdom (and a few old browsers) have no `matchMedia`; absence reads as "no preference". */
function prefersReduced(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(REDUCED_QUERY).matches
    : false;
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => prefersReduced());

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(REDUCED_QUERY);
    const onChange = (): void => setReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

/**
 * Watches every `[data-reveal]` inside the returned ref's element and adds
 * `.is-in` the first time each one is seen — once, never replaying on the way
 * back up. The hiding CSS is keyed on the `js` class `index.html` sets, so a
 * browser without JavaScript (and a jsdom without observers) renders everything.
 */
export function useReveals<T extends HTMLElement>(): React.MutableRefObject<T | null> {
  const ref = useRef<T>(null);

  useEffect(() => {
    const root = ref.current;
    if (root === null) return;

    if (typeof IntersectionObserver === "undefined") {
      root.querySelectorAll("[data-reveal]").forEach((el) => el.classList.add("is-in"));
      return;
    }

    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        });
      },
      { rootMargin: "0px 0px -10% 0px" },
    );

    const watch = (): void =>
      root.querySelectorAll("[data-reveal]:not(.is-in)").forEach((el) => io.observe(el));
    watch();
    const mo = new MutationObserver(watch);
    mo.observe(root, { childList: true, subtree: true });

    return () => {
      mo.disconnect();
      io.disconnect();
    };
  }, []);

  return ref;
}

/**
 * Sizes a single line of text so it spans its parent exactly — the closing
 * wordmark runs edge to edge at every width without guessing at `vw` values,
 * which overflow one screen and fall short on another (`patterns/type.md`).
 */
export function useFitText<T extends HTMLElement>(): React.MutableRefObject<T | null> {
  const ref = useRef<T>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (el === null || parent === undefined || parent === null) return;
    if (typeof ResizeObserver === "undefined") return;

    const PROBE = 100;
    const fit = (): void => {
      el.style.fontSize = `${String(PROBE)}px`;
      const styles = getComputedStyle(parent);
      const available =
        parent.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
      // offsetWidth is the layout box — unaffected by per-letter transforms.
      const natural = el.offsetWidth;
      if (natural <= 0) return;
      let size = (PROBE * available) / natural;
      // One Newton step: set the size, re-measure, correct. This is what keeps
      // the word honest across a font swap — the first measurement may be in
      // the fallback face, whose advance widths differ from Fraunces'.
      el.style.fontSize = `${String(size)}px`;
      const settled = el.offsetWidth;
      if (Math.abs(settled - available) > 1) size = (size * available) / settled;
      // 0.995 keeps a hair of slack: a wordmark that clips one stroke is worse
      // than one that falls a pixel short of the edge.
      el.style.fontSize = `${String(size * 0.995)}px`;
    };

    fit();
    // Re-fit while the web fonts settle: `fonts.ready` can resolve before a
    // late subset loads, so a short burst of periodic fits plus the loading
    // event is what survives every load order.
    document.fonts?.ready.then(fit).catch(() => undefined);
    document.fonts?.addEventListener?.("loadingdone", fit);
    const settleTimer = window.setInterval(fit, 250);
    window.setTimeout(() => window.clearInterval(settleTimer), 2500);
    const ro = new ResizeObserver(fit);
    ro.observe(parent);
    return () => {
      window.clearInterval(settleTimer);
      document.fonts?.removeEventListener?.("loadingdone", fit);
      ro.disconnect();
    };
  }, []);

  return ref;
}
