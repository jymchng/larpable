/**
 * A connector's icon: its own image when it has a safe one, a letter avatar otherwise.
 *
 * Only `https:` and `data:image/…` sources are rendered, and only through `<img>` (no CSS
 * `background-image`, no inline SVG markup), with `referrerPolicy="no-referrer"` so loading
 * a user-supplied icon does not tell its host which page the user was on. An image that fails
 * to load falls back to the avatar rather than a broken-image glyph.
 */

import { useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { hueFor, initialsFor, safeIconUrl } from "@/connectors/ui/format";

export interface ConnectorIconProps {
  /** The connector id: the avatar's colour is derived from it. */
  id: string;
  name: string;
  icon?: string | undefined;
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
}

const SIZE_CLASS = {
  xs: "size-4 rounded text-[8px]",
  sm: "size-6 rounded-md text-[10px]",
  md: "size-9 rounded-lg text-[13px]",
  lg: "size-12 rounded-xl text-[17px]",
} as const;

export function ConnectorIcon({ id, name, icon, size = "md", className }: ConnectorIconProps): ReactNode {
  const [failed, setFailed] = useState(false);
  const url = failed ? null : safeIconUrl(icon);
  if (url !== null) {
    return (
      <img
        src={url}
        alt=""
        aria-hidden="true"
        data-testid="connector-icon-img"
        referrerPolicy="no-referrer"
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className={cn("bg-muted shrink-0 object-cover", SIZE_CLASS[size], className)}
      />
    );
  }
  const hue = hueFor(id);
  return (
    <span
      aria-hidden="true"
      data-testid="connector-icon-avatar"
      className={cn(
        "inline-flex shrink-0 items-center justify-center font-semibold select-none",
        SIZE_CLASS[size],
        className,
      )}
      style={{
        background: `oklch(0.62 0.11 ${String(hue)} / 0.18)`,
        color: `oklch(0.72 0.12 ${String(hue)})`,
        boxShadow: `inset 0 0 0 1px oklch(0.62 0.11 ${String(hue)} / 0.3)`,
      }}
    >
      {initialsFor(name)}
    </span>
  );
}
