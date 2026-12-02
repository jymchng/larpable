/**
 * An on/off switch: a real `<button role="switch">` with `aria-checked`, named by the caller.
 *
 * Paints small (a 32 × 18 track) and keeps the phone's 44 px hit area through `tap-target`.
 */

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { TOUCH_TARGET_HIT_AREA } from "@/ui/touch";

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** The accessible name. Required: a switch nobody can name is a switch nobody can trust. */
  label: string;
  disabled?: boolean;
  testId?: string;
  className?: string;
}

export function Switch({ checked, onCheckedChange, label, disabled = false, testId, className }: SwitchProps): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      data-state={checked ? "on" : "off"}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border border-transparent transition-colors duration-200 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none",
        TOUCH_TARGET_HIT_AREA,
        checked ? "bg-primary" : "bg-muted-foreground/35",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "bg-background pointer-events-none block size-3.5 rounded-full shadow-sm transition-transform duration-200 motion-reduce:transition-none",
          checked ? "translate-x-[15px]" : "translate-x-[1px]",
        )}
      />
    </button>
  );
}
