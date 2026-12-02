/**
 * The Explorer's action menu (PRD 06 §6.5): one component for the right-click / long-press /
 * Shift+F10 menu on a tree row, the toolbar's "More actions" button, the tab strip's menu and
 * the view options.
 *
 * A real `role="menu"`: focus moves to the first item on open, ArrowUp/ArrowDown/Home/End move
 * between items, Enter/Space activate, Escape and Tab close it, and focus returns to whatever
 * opened it. It is non-modal — a press outside closes it and lands where it was aimed — so it
 * does not ride the modal layer (the same documented exception the settings popover makes).
 *
 * Positioned at a point (pointer, long-press) or under an anchor element (keyboard, toolbar),
 * clamped into the viewport.
 */

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";

import { cn } from "@/lib/utils";

export interface ContextMenuItem {
  id: string;
  label: string;
  destructive?: boolean;
  separated?: boolean;
  disabled?: boolean;
  /** Present for checkbox/radio items. */
  checked?: boolean;
  role?: "menuitem" | "menuitemcheckbox" | "menuitemradio";
}

export type MenuPosition = { x: number; y: number } | { anchor: HTMLElement };

export interface ContextMenuProps {
  open: boolean;
  label: string;
  items: readonly ContextMenuItem[];
  position: MenuPosition | null;
  onSelect: (id: string) => void;
  onClose: () => void;
  testId?: string;
}

const MENU_WIDTH = 220;

export function ContextMenu({ open, label, items, position, onSelect, onClose, testId = "explorer-menu" }: ContextMenuProps): ReactNode {
  const surface = useRef<HTMLDivElement | null>(null);
  const invoker = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!open || position === null) return;
    const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
    const viewportHeight = typeof window === "undefined" ? 768 : window.innerHeight;
    let left: number;
    let top: number;
    if ("anchor" in position) {
      const rect = position.anchor.getBoundingClientRect();
      left = rect.left;
      top = rect.bottom + 4;
    } else {
      left = position.x;
      top = position.y;
    }
    const height = surface.current?.offsetHeight ?? 0;
    left = Math.max(8, Math.min(left, viewportWidth - MENU_WIDTH - 8));
    if (height > 0 && top + height > viewportHeight - 8) top = Math.max(8, viewportHeight - height - 8);
    setCoords({ left, top });
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    invoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first = surface.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])');
    (first ?? surface.current)?.focus();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && surface.current?.contains(target)) return;
      onCloseRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      const back = invoker.current;
      invoker.current = null;
      const active = document.activeElement;
      if (back !== null && back.isConnected && (active === document.body || active === null || (surface.current?.contains(active) ?? false))) back.focus();
    };
  }, [open]);

  if (!open || position === null || typeof document === "undefined") return null;

  const move = (delta: number | "first" | "last") => {
    const elements = Array.from(surface.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ?? []);
    if (elements.length === 0) return;
    const current = elements.indexOf(document.activeElement as HTMLElement);
    const next = delta === "first" ? 0 : delta === "last" ? elements.length - 1 : (current + delta + elements.length) % elements.length;
    elements[next]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        move(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        move(-1);
        break;
      case "Home":
        event.preventDefault();
        move("first");
        break;
      case "End":
        event.preventDefault();
        move("last");
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        onClose();
        break;
      case "Tab":
        event.preventDefault();
        onClose();
        break;
      default:
        break;
    }
  };

  return createPortal(
    <div
      ref={surface}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      data-testid={testId}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      style={{ left: coords.left, top: coords.top, width: MENU_WIDTH }}
      className="bg-popover text-popover-foreground fixed z-[70] max-h-[min(70dvh,28rem)] overflow-y-auto rounded-lg border p-1 shadow-xl outline-none animate-in fade-in duration-100 motion-reduce:animate-none"
    >
      {items.map((item) => (
        <div key={item.id} role="none">
          {item.separated === true ? <div role="separator" className="bg-border mx-1 my-1 h-px" /> : null}
          <div
            role={item.role ?? "menuitem"}
            tabIndex={-1}
            aria-disabled={item.disabled === true ? "true" : undefined}
            {...(item.checked === undefined ? {} : { "aria-checked": item.checked })}
            data-testid={`${testId}-item-${item.id}`}
            onClick={() => {
              if (item.disabled === true) return;
              onClose();
              onSelect(item.id);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              if (item.disabled === true) return;
              onClose();
              onSelect(item.id);
            }}
            className={cn(
              "flex min-h-8 cursor-default items-center gap-2 rounded-md px-2 text-[12.5px] outline-none select-none max-lg:min-h-11",
              "hover:bg-accent focus-visible:bg-accent focus:bg-accent",
              item.destructive === true && "text-destructive",
              item.disabled === true && "opacity-50",
            )}
          >
            {item.checked !== undefined ? (
              <Check aria-hidden="true" className={cn("size-3.5 shrink-0", item.checked ? "opacity-100" : "opacity-0")} />
            ) : null}
            <span className="truncate">{item.label}</span>
          </div>
        </div>
      ))}
    </div>,
    document.body,
  );
}
