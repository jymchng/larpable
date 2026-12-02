/**
 * The connector UI's modal dialog: a centred card on a laptop, a bottom sheet on a phone.
 *
 * It rides the app's shared modal layer (`src/ui/modal-layer.ts`) exactly like `Sheet` does —
 * Tab containment, an inert background, Escape and backdrop dismissal, focus returned to the
 * invoker — and differs only in geometry: from `lg` up a connect flow reads better as a card in
 * the middle of the screen than as a sheet rising from the bottom edge.
 *
 * Initial focus goes to the first element marked `data-autofocus` (the form's first field),
 * else to the surface itself so a screen reader announces the dialog's name.
 */

import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { useModalLayer } from "@/ui/modal-layer";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

export interface DialogProps {
  title: string;
  /** A sentence under the title; also the dialog's `aria-describedby`. */
  description?: ReactNode;
  open: boolean;
  onClose: () => void;
  anchorRef?: RefObject<HTMLElement | null>;
  /** `alertdialog` for confirmations that interrupt. */
  role?: "dialog" | "alertdialog";
  /** Sticky action row at the bottom. */
  footer?: ReactNode;
  testId?: string;
  size?: "sm" | "md" | "lg";
  children?: ReactNode;
}

const WIDTH = { sm: "lg:max-w-sm", md: "lg:max-w-lg", lg: "lg:max-w-2xl" } as const;

export function Dialog({
  title,
  description,
  open,
  onClose,
  anchorRef,
  role = "dialog",
  footer,
  testId = "connector-dialog",
  size = "md",
  children,
}: DialogProps): ReactNode {
  const surface = useRef<HTMLDivElement | null>(null);
  const id = useId();
  const headingId = `dialog-heading-${id}`;
  const descriptionId = `dialog-description-${id}`;

  useModalLayer({ open, surfaceRef: surface, onClose, ...(anchorRef === undefined ? {} : { anchorRef }) });

  useEffect(() => {
    if (!open) return;
    const element = surface.current;
    if (element === null) return;
    const preferred = element.querySelector<HTMLElement>("[data-autofocus]");
    (preferred ?? element).focus();
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      data-testid={`${testId}-backdrop`}
      data-modal-layer-root=""
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 animate-in fade-in duration-150 motion-reduce:animate-none lg:items-center lg:p-6"
    >
      <div
        ref={surface}
        role={role}
        aria-modal="true"
        aria-labelledby={headingId}
        {...(description === undefined ? {} : { "aria-describedby": descriptionId })}
        tabIndex={-1}
        data-testid={testId}
        className={cn(
          "bg-popover text-popover-foreground relative flex w-full flex-col shadow-xl outline-none",
          "max-h-[min(90dvh,46rem)] rounded-t-2xl border-t pb-[max(0.5rem,var(--safe-bottom))]",
          "animate-in slide-in-from-bottom duration-200 motion-reduce:animate-none",
          "lg:rounded-2xl lg:border lg:pb-0 lg:slide-in-from-bottom-2",
          WIDTH[size],
        )}
      >
        <div aria-hidden="true" className="mx-auto mt-1 mb-0.5 h-1 w-9 shrink-0 rounded-full bg-border lg:hidden" />
        <div className="flex items-start justify-between gap-2 px-4 pt-2 pb-2 lg:pt-4">
          <div className="min-w-0">
            <h2 id={headingId} className="text-[15px] font-semibold tracking-tight">
              {title}
            </h2>
            {description !== undefined ? (
              <div id={descriptionId} className="text-muted-foreground mt-0.5 text-[12.5px]">
                {description}
              </div>
            ) : null}
          </div>
          <IconButton testId={`${testId}-close`} label={`Close: ${title}`} tone="muted" onClick={onClose}>
            <X aria-hidden="true" />
          </IconButton>
        </div>
        {children !== undefined ? (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-3">{children}</div>
        ) : null}
        {footer !== undefined ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-2.5">{footer}</div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
  destructive?: boolean;
  error?: string | null;
  testId?: string;
}

/** "Disconnect Acme Docs?" — an interruption with two answers, the safe one focused first. */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  onConfirm,
  onCancel,
  busy = false,
  destructive = true,
  error = null,
  testId = "connector-confirm",
}: ConfirmDialogProps): ReactNode {
  return (
    <Dialog
      open={open}
      title={title}
      description={description}
      onClose={onCancel}
      role="alertdialog"
      size="sm"
      testId={testId}
      footer={
        <>
          <Button
            variant="ghost"
            data-autofocus=""
            data-testid={`${testId}-cancel`}
            className={TOUCH_TARGET_BLOCK}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            data-testid={`${testId}-confirm`}
            className={TOUCH_TARGET_BLOCK}
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {error !== null ? (
        <p role="alert" data-testid={`${testId}-error`} className="text-destructive-text text-[12.5px]">
          {error}
        </p>
      ) : undefined}
    </Dialog>
  );
}
