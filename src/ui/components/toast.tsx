/**
 * The toasts themselves: a stack of small cards near the top of the window.
 *
 * Why the design is what it is:
 *
 * - **A card, not a coloured block.** The first version painted the whole pill in the tone's
 *   wash (`bg-danger/20` with red text), which made every failure a red slab across the top of a
 *   phone and made a long sentence hard to read. A toast now sits on the app's own floating
 *   surface — `bg-popover` at 90 %, `backdrop-blur`, a hairline `border` and a soft `shadow-lg`,
 *   the same recipe as the popovers — and the tone lives in one place: a small glyph in a tinted
 *   disc at the start of the card, plus the progress hairline at its foot. The sentence is
 *   `foreground`, so it reads at full contrast in both themes whatever the tone.
 * - **The colour is the meaning, and the pictogram repeats it.** Four tones, four glyphs: `info`
 *   (blue, a circled i), `success` (green, a check), `warning` (amber, a triangle), `danger` (red,
 *   a circled exclamation mark). Nothing is *only* a colour, which is the rule the status dots
 *   and badges follow.
 * - **Where it sits.** On a phone the stack is top-centre with side margins, just under the
 *   measured top chrome (`--top-chrome`, `globals.css`), because that is where the user's
 *   standing request put it and where the eye goes for "something just happened". On a desktop
 *   it is top-right, under the floating header: the top-left belongs to the sidebar toggle and
 *   the agent's tabs, the bottom-left to the composer (where the hands are), and a top-centre
 *   card landed on the seam between the agent and preview panes, covering both panes' tab rows.
 *   The top-right corner keeps the "notifications are at the top" rule while covering only the
 *   right end of the preview's toolbar, for a few seconds, and never the controls the user is
 *   typing into.
 * - **Long text is clamped, not cut.** Two lines, `overflow-wrap: anywhere` so a URL in a boot
 *   error cannot push the close button off the card, the full sentence in `title`, and a
 *   "Show more" link that unclamps it in place for a sentence long enough to need it.
 * - **Timed toasts show their clock.** A 2 px hairline shrinks across the card's foot over the
 *   toast's lifetime. Pointer hover or keyboard focus inside the card *pauses* both the hairline
 *   and the real timer (`use-toast.ts`'s `pause`/`resume`), so a sentence never vanishes while
 *   someone is reading it or reaching for its button. With reduced motion the hairline is not
 *   drawn (a bar that jumps to empty is noise) and the timer still runs.
 * - **At most three on screen.** A fourth and fifth collapse into a "+N more" pill above the
 *   stack (the hidden ones are the *oldest*: the newest is painted last, nearest the content),
 *   which expands the stack in place.
 * - **It enters and leaves.** A slide + fade on the way in, a fade + shrink on the way out
 *   (`leaving` copies are kept for 200 ms, `aria-hidden`, without ids or test ids and with their
 *   buttons out of the tab order, so nothing can address a toast that is already gone). `prefers-reduced-motion` turns both into
 *   instant changes through the global kill switch in `globals.css`.
 * - **It is a live region that exists before the news.** The stack container is always mounted
 *   and carries `aria-live="polite"`, because a live region added *together with* its content is
 *   usually not announced at all. Each card is `role="status"` for news and `role="alert"` for a
 *   warning or a failure, which interrupts. The container is `pointer-events-none` so the row
 *   cannot eat a press meant for the pane behind it; each card turns pointer events back on.
 * - **Every toast is dismissible.** The close control is an `IconButton` — a real named button
 *   ("Dismiss this message") with the shell's focus ring, 32 px visually, and a 44 px hit area
 *   below the laptop breakpoint (`tap-target`, grown to 6 px a side here).
 */

import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { IconButton } from "@/ui/components/icon-button";
import { MODAL_INERT_EXEMPT } from "@/ui/modal-layer";
import { TOAST_VISIBLE, toastRole, type Toast, type ToastTone } from "@/ui/toast";
import { cn } from "@/lib/utils";

/** One tone's paint: the disc behind the glyph, the glyph, and the progress hairline. */
const TONE_DISC: Record<ToastTone, string> = {
  // The *text* grade of each hue for the glyph: it sits on a tinted disc on a light card, where
  // the indicator grade is a shade too pale in the light theme (docs/evidence/contrast-matrix.md).
  info: "bg-info/15 text-info-text ring-info/25",
  success: "bg-success/15 text-success-text ring-success/25",
  warning: "bg-warning/20 text-warning-text ring-warning/30",
  danger: "bg-destructive/15 text-destructive-text ring-destructive/25",
};

const TONE_BAR: Record<ToastTone, string> = {
  info: "bg-info/70",
  success: "bg-success/70",
  warning: "bg-warning/80",
  danger: "bg-destructive/70",
};

const TONE_ICON: Record<ToastTone, ReactNode> = {
  info: <Info aria-hidden="true" className="size-4" />,
  success: <CircleCheck aria-hidden="true" className="size-4" />,
  warning: <TriangleAlert aria-hidden="true" className="size-4" />,
  danger: <CircleAlert aria-hidden="true" className="size-4" />,
};

/**
 * Above this many characters a sentence probably needs more than two lines: the first guess for
 * "Show more", which the browser then replaces with a measurement (does the clamped paragraph
 * actually overflow?). The guess is what a static render shows.
 */
const LONG_MESSAGE = 80;

/** How long a dismissed card stays on screen to animate out. */
const EXIT_MS = 200;

export interface ToastHostProps {
  /** Oldest first; the newest is painted closest to the bottom of the stack. */
  toasts: readonly Toast[];
  onDismiss: (id: string) => void;
  /** Hover or focus entered a card: hold its clock. Optional, so a static render needs none. */
  onPause?: (id: string) => void;
  /** Hover and focus have left the card: let its clock run again. */
  onResume?: (id: string) => void;
}

/**
 * A stable serial per toast *object*, so the progress hairline restarts when an id is re-raised
 * (`raiseToast` builds a new object for a refresh) and only then. A WeakMap, so a toast that is
 * gone takes its serial with it.
 */
const serials = new WeakMap<Toast, number>();
let nextSerial = 0;
function serialOf(toast: Toast): number {
  let serial = serials.get(toast);
  if (serial === undefined) {
    nextSerial += 1;
    serial = nextSerial;
    serials.set(toast, serial);
  }
  return serial;
}

interface Leaving {
  toast: Toast;
  /** Where it was in the list, so the hole closes where the card was rather than at the end. */
  index: number;
}

/**
 * The stack itself: the live region, the cards, the dismiss buttons. Pure markup plus a little
 * local state (expanded, leaving), no portal — this is what `tests/toast-view.test.tsx` renders
 * statically, because the portal below needs a real `document` and the markup contract does not.
 */
export function ToastStack({ toasts, onDismiss, onPause, onResume }: ToastHostProps): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const [previous, setPrevious] = useState(toasts);
  const [leaving, setLeaving] = useState<readonly Leaving[]>([]);

  // Derived from the previous render's list, during render (React's "adjusting state when a prop
  // changes" pattern): a card that just left is kept as a `leaving` copy *in the same commit*, so
  // there is no frame where it is gone and then reappears to animate out.
  if (previous !== toasts) {
    const gone: Leaving[] = [];
    previous.forEach((toast, index) => {
      if (!toasts.some((current) => current.id === toast.id)) gone.push({ toast, index });
    });
    setPrevious(toasts);
    setLeaving((current) => [
      ...current.filter((entry) => !toasts.some((toast) => toast.id === entry.toast.id)),
      ...gone.filter((entry) => !current.some((other) => other.toast.id === entry.toast.id)),
    ]);
    if (toasts.length <= TOAST_VISIBLE && expanded) setExpanded(false);
  }

  useEffect(() => {
    if (leaving.length === 0) return undefined;
    const handle = setTimeout(() => {
      setLeaving([]);
    }, EXIT_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [leaving]);

  const hidden = expanded ? 0 : Math.max(0, toasts.length - TOAST_VISIBLE);
  const visible = toasts.slice(hidden);

  // Leaving cards go back where they were, among the visible ones.
  const painted: { toast: Toast; leaving: boolean }[] = visible.map((toast) => ({ toast, leaving: false }));
  for (const entry of leaving) {
    const at = Math.min(Math.max(0, entry.index - hidden), painted.length);
    painted.splice(at, 0, { toast: entry.toast, leaving: true });
  }

  return (
    <div
      data-testid="toast-host"
      // The modal layer's one exemption (see the comment above `ToastHost`).
      {...{ [MODAL_INERT_EXEMPT]: "" }}
      // Always mounted, so the region exists before the first message (see the header).
      aria-live="polite"
      aria-atomic="false"
      aria-label="Notifications"
      className={cn(
        "pointer-events-none fixed inset-x-0 z-[60] flex flex-col items-center gap-2 px-3 sm:px-4",
        // Top, not bottom (user request), clear of the notch; `globals.css` moves it below the
        // measured top chrome. A desktop pins it to the right edge (see the header).
        "top-[max(0.5rem,calc(var(--safe-top)+0.5rem))]",
        "lg:right-4 lg:left-auto lg:w-[23rem] lg:items-stretch lg:px-0",
      )}
    >
      {hidden > 0 || (expanded && toasts.length > TOAST_VISIBLE) ? (
        <button
          type="button"
          data-testid="toast-more"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded((value) => !value);
          }}
          className={cn(
            "pointer-events-auto tap-target inline-flex h-7 items-center gap-1 self-center rounded-full border px-3",
            "bg-popover/95 text-foreground/80 border-border/80 shadow-md shadow-black/[0.06] backdrop-blur-xl dark:shadow-black/30",
            "text-[12px] font-medium tabular-nums transition-colors outline-none",
            "hover:text-foreground focus-visible:ring-ring/50 focus-visible:ring-[3px]",
            "animate-in fade-in-0 duration-200",
          )}
        >
          {expanded ? "Show fewer" : `+${String(hidden)} more`}
        </button>
      ) : null}
      {painted.map(({ toast, leaving: isLeaving }) => (
        <ToastCard
          key={isLeaving ? `leaving-${toast.id}-${String(serialOf(toast))}` : toast.id}
          toast={toast}
          leaving={isLeaving}
          onDismiss={onDismiss}
          onPause={onPause}
          onResume={onResume}
        />
      ))}
    </div>
  );
}

interface ToastCardProps {
  toast: Toast;
  leaving: boolean;
  onDismiss: (id: string) => void;
  onPause: ((id: string) => void) | undefined;
  onResume: ((id: string) => void) | undefined;
}

function ToastCard({ toast, leaving, onDismiss, onPause, onResume }: ToastCardProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;
  const message = useRef<HTMLParagraphElement | null>(null);
  const [long, setLong] = useState(toast.message.length > LONG_MESSAGE);

  // Measure rather than guess, once laid out: a clamped paragraph that overflows is long.
  useEffect(() => {
    const element = message.current;
    if (element === null || open) return undefined;
    const measure = (): void => {
      // jsdom lays nothing out (both are 0): keep the guess there.
      if (element.clientHeight === 0) return;
      setLong(element.scrollHeight > element.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [open, toast.message]);
  const timed = Number.isFinite(toast.durationMs) && toast.durationMs > 0;

  // One pause/resume per change of "held", not one per mouse event.
  useEffect(() => {
    if (leaving) return undefined;
    if (held) onPause?.(toast.id);
    else onResume?.(toast.id);
    return undefined;
  }, [held, leaving, onPause, onResume, toast.id]);

  return (
    <div
      {...(leaving
        ? { "aria-hidden": true, "data-toast-leaving": toast.id }
        : {
            "data-testid": `toast-${toast.id}`,
            "data-toast-id": toast.id,
            role: toastRole(toast.tone),
          })}
      data-tone={toast.tone}
      data-state={leaving ? "closed" : "open"}
      onPointerEnter={() => {
        setHovered(true);
      }}
      onPointerLeave={() => {
        setHovered(false);
      }}
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
      className={cn(
        "group/toast relative w-full max-w-[min(28rem,calc(100vw-1.5rem))] overflow-hidden lg:max-w-none",
        "rounded-xl border border-border/80 bg-popover/95 text-popover-foreground backdrop-blur-xl backdrop-saturate-150",
        "shadow-lg shadow-black/[0.08] dark:shadow-black/40",
        leaving
          ? "pointer-events-none animate-out fade-out-0 zoom-out-95 duration-200 [animation-fill-mode:forwards]"
          : "pointer-events-auto animate-in fade-in-0 slide-in-from-top-2 zoom-in-[0.97] duration-300 ease-[var(--ease-out-expo)]",
      )}
    >
      <div className="flex items-start gap-3 py-3 pr-2 pl-3">
        <span
          aria-hidden="true"
          className={cn(
            "grid size-8 shrink-0 place-items-center rounded-full ring-1 ring-inset",
            TONE_DISC[toast.tone],
          )}
        >
          {TONE_ICON[toast.tone]}
        </span>
        <div className="min-w-0 flex-1 pt-[0.3125rem]">
          {toast.title !== undefined ? (
            <p className="text-foreground text-[13px] leading-5 font-semibold tracking-[-0.006em]">
              {toast.title}
            </p>
          ) : null}
          <p
            ref={message}
            title={long && !open ? toast.message : undefined}
            className={cn(
              "text-[13px] leading-5 [overflow-wrap:anywhere]",
              toast.title !== undefined ? "text-muted-foreground" : "text-foreground font-medium",
              !open && "line-clamp-2",
            )}
          >
            {toast.message}
          </p>
          {toast.action !== undefined || long ? (
            <div className="mt-1 -ml-2 flex flex-wrap items-center gap-1">
              {toast.action !== undefined ? (
                <button
                  type="button"
                  tabIndex={leaving ? -1 : undefined}
                  data-testid={leaving ? undefined : `toast-action-${toast.id}`}
                  onClick={() => {
                    toast.action?.onClick();
                    onDismiss(toast.id);
                  }}
                  className={cn(
                    "tap-target inline-flex h-7 items-center rounded-md px-2 text-[12px] font-semibold",
                    "text-foreground hover:bg-foreground/[0.07] transition-colors outline-none",
                    "focus-visible:ring-ring/50 focus-visible:ring-[3px]",
                  )}
                >
                  {toast.action.label}
                </button>
              ) : null}
              {long ? (
                <button
                  type="button"
                  tabIndex={leaving ? -1 : undefined}
                  aria-expanded={open}
                  onClick={() => {
                    setOpen((value) => !value);
                  }}
                  className={cn(
                    "tap-target inline-flex h-7 items-center rounded-md px-2 text-[12px] font-medium",
                    "text-muted-foreground hover:text-foreground hover:bg-foreground/[0.07] transition-colors outline-none",
                    "focus-visible:ring-ring/50 focus-visible:ring-[3px]",
                  )}
                >
                  {open ? "Show less" : "Show more"}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <IconButton
          {...(leaving ? { tabIndex: -1 } : { testId: `toast-dismiss-${toast.id}` })}
          label="Dismiss this message"
          hint="Close this notification"
          tone="muted"
          onClick={() => {
            onDismiss(toast.id);
          }}
          // 32 px of ink at every width (`size-8`); below `lg` the `tap-target` margin is grown
          // to 6 px a side, so a thumb still gets 44 px without a 44 px button on a small card.
          className="max-lg:size-8 max-lg:after:-inset-1.5! -mt-0.5 hover:bg-foreground/[0.07] text-muted-foreground/80"
        >
          <X aria-hidden="true" className="size-4" />
        </IconButton>
      </div>
      {timed && !leaving ? (
        // An inset track rather than a flush edge: a flush 2 px line is clipped by the card's
        // rounded corners and reads as a rendering fault; inset, it reads as a gauge.
        <span
          aria-hidden="true"
          className="bg-foreground/[0.06] absolute inset-x-3 bottom-1.5 h-0.5 overflow-hidden rounded-full motion-reduce:hidden"
        >
          <span
            key={serialOf(toast)}
            data-testid={`toast-progress-${toast.id}`}
            className={cn(
              "block h-full origin-left rounded-full",
              "animate-[toast-progress_linear_forwards]",
              held && "[animation-play-state:paused]",
              TONE_BAR[toast.tone],
            )}
            style={{ animationDuration: `${String(toast.durationMs)}ms` }}
          />
        </span>
      ) : null}
    </div>
  );
}

export function ToastHost(props: ToastHostProps): ReactNode {
  // A body-level portal, not a child of the app root: the modal layer (`src/ui/modal-layer.ts`)
  // marks everything outside an open overlay `inert`, and an inert subtree is dropped from the
  // accessibility tree — a notification that stops announcing exactly when a sheet covers the
  // screen would be the worst possible moment to go quiet. Portalled out and exempted
  // (`MODAL_INERT_EXEMPT`), the stack keeps announcing while a modal is open, and a press on a
  // card dismisses the toast rather than the modal underneath it.
  return createPortal(<ToastStack {...props} />, document.body);
}
