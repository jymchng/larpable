/**
 * A modal surface that slides in from an edge: the bottom sheet, and the drawer that is
 * the same rules pointed sideways.
 *
 * Why a portal: the shell clips fixed children. `AppShell`'s content column and the
 * dashboard's own box both carry `overflow-x-clip` (the app's answer to "never let a
 * stray wide element scroll the page"), and a `fixed` descendant of a clipped container
 * is clipped by it — the toast host already lives outside the shell for exactly this
 * reason. A sheet rendered into `document.body` sidesteps the question: it is always a
 * child of the element that owns the viewport.
 *
 * The rules, in the order a user meets them:
 *
 * 1. **Closed means not there.** Unlike the settings popover — which stays in the DOM so
 *    its `aria-controls` names something and its fields keep their values — a sheet is
 *    *mounted when open and removed when closed*. A sheet is a mode, not a control: while
 *    it is open the workspace behind it is inert (backdrop), and while it is closed there
 *    is nothing to tab into and nothing for a screen reader to wander into. The trigger
 *    advertises the relationship with `aria-haspopup="dialog"` and `aria-expanded`
 *    instead of `aria-controls`.
 * 2. **It is a modal dialog.** `role="dialog"` + `aria-modal="true"` + a labelled
 *    heading, focused on open (the surface itself, so a screen reader announces the
 *    sheet's name and the first Tab reaches the close button — the same reasoning the
 *    popover documents for focusing the surface rather than its first button).
 * 3. **Escape, the close button and a press outside the surface all close**, and focus
 *    returns to the trigger (via the ref the caller hands in) — because a keyboard user
 *    who dismissed the sheet should not have to tab from the top of the document. A
 *    pointer press on the backdrop deliberately does not restore focus: the press already
 *    chose where focus goes, exactly as the popover reasons.
 * 4. **Safe areas at the edges it touches.** A bottom sheet pads its content by
 *    `--safe-bottom` (the home indicator must not sit on the last row); the drawer pads
 *    its leading edge and its top. The sheet also stops short of the very top
 *    (`max-h`) so the browser's own chrome never fights it.
 * 5. **Motion is one settle, not a performance.** The sheet enters on the house settle
 *    curve; closing is immediate (a modal that lingers after dismissal reads as lag).
 *    The global reduced-motion rule collapses what remains.
 *
 * The drag handle is an *affordance*, not the dismissal: the handle says "this moves",
 * and the close button, Escape and the backdrop are the ways it actually closes. A
 * drag-to-dismiss gesture would be a third way to do something three ways already do,
 * and gestures must never be the only path to an action.
 */

import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { IconButton } from "@/ui/components/icon-button";
import { cn } from "@/lib/utils";

export type SheetSide = "bottom" | "start";

export interface SheetProps {
  /** The visible title — and, through `aria-labelledby`, the sheet's accessible name. */
  title: string;
  open: boolean;
  onClose: () => void;
  /**
   * The trigger's wrapper, so dismissal by keyboard or the close button can put focus
   * back where the user launched the sheet from.
   */
  anchorRef?: RefObject<HTMLElement | null>;
  /** Which edge the sheet slides from: `bottom` (sheet) or `start` (navigation drawer). */
  side?: SheetSide;
  children: ReactNode;
}

export function Sheet({
  title,
  open,
  onClose,
  anchorRef,
  side = "bottom",
  children,
}: SheetProps): ReactNode {
  const surface = useRef<HTMLDivElement | null>(null);
  const headingId = `sheet-heading-${useId()}`;

  // Focus in on open; back to the trigger on dismissal by keyboard or close button. The
  // cleanup runs when `open` flips false, while the trigger is still mounted.
  useEffect(() => {
    if (!open) return;
    surface.current?.focus();
    return () => {
      anchorRef?.current?.querySelector<HTMLElement>("button")?.focus();
    };
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };

    // Capture-phase dismissal, the popover's own trick: the sheet is gone before the
    // press can land on whatever sits underneath it. A press inside the surface is not a
    // dismissal (it may be a scroll or a row); a press anywhere else — backdrop included,
    // since the surface is the only thing excluded — is.
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (surface.current?.contains(target)) return;
      onClose();
    };

    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  const fromBottom = side === "bottom";

  return createPortal(
    // The backdrop is the sheet's parent, so "outside the surface" — the only place a
    // press dismisses — is exactly the backdrop. The z-index matches the command
    // palette's: above everything the app paints, including the toast host.
    <div data-testid="sheet-backdrop" className="fixed inset-0 z-[60] bg-black/40 animate-in fade-in duration-150">
      <div
        ref={surface}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        data-testid="sheet"
        data-side={side}
        className={cn(
          "bg-popover text-popover-foreground absolute flex flex-col shadow-xl outline-none duration-200 animate-in",
          fromBottom ? "slide-in-from-bottom" : "slide-in-from-left",
          fromBottom
            ? cn(
                "inset-x-0 bottom-0 max-h-[min(85dvh,42rem)] rounded-t-2xl border-t",
                // The home indicator must not sit on the last row of a short sheet, and
                // the handle row must not sit under a notch in a tall one.
                "pb-[max(0.5rem,var(--safe-bottom))] pt-1",
              )
            : cn(
                "inset-y-0 left-0 w-[min(19rem,85vw)] border-r",
                "pb-[max(0.5rem,var(--safe-bottom))] pl-[max(0px,var(--safe-left))] pt-[max(0.35rem,var(--safe-top))]",
              ),
        )}
      >
        {fromBottom ? (
          <div aria-hidden="true" className="mx-auto mb-0.5 h-1 w-9 shrink-0 rounded-full bg-border" />
        ) : null}
        <div className="flex items-center justify-between gap-1.5 border-b px-2.5 pb-1.5">
          <h2
            id={headingId}
            className="text-muted-foreground text-[11px] font-semibold tracking-[0.1em] uppercase"
          >
            {title}
          </h2>
          <IconButton
            testId="sheet-close"
            label={`Close ${title.toLowerCase()}`}
            tone="muted"
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 py-2">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
