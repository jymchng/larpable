/**
 * A media query as React state, for the one decision CSS cannot make alone.
 *
 * The layout itself never uses this hook — which pane is visible is a stylesheet rule
 * keyed on `data-stage`, applied before hydration and impossible to desynchronise from a
 * render. But a *choice between two different components* (the project selector's anchored
 * popover on a wide screen, its bottom sheet on a phone) is a React decision, and React
 * needs the answer as a boolean.
 *
 * The hook subscribes to the query's change event, so a window dragged across the
 * breakpoint re-renders honestly instead of remembering the size it was mounted at.
 * Server renders and static-markup tests have no window; they get `false`, which is the
 * phone presentation — the one that has to work with no JS at all.
 */

import { useEffect, useState } from "react";

/** Pure so the decision is testable without a window: does this query string match now? */
export function evaluateMediaQuery(query: string, matcher: MediaQueryList | null): boolean {
  return matcher?.matches ?? false;
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return evaluateMediaQuery(query, window.matchMedia(query));
  });

  useEffect(() => {
    // jsdom (and any window without the API) gets the phone presentation — the same
    // fallback the static render gets — rather than an exception on first render.
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    setMatches(evaluateMediaQuery(query, list));
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}
