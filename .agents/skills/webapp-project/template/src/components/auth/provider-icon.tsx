import type { ReactNode } from "react";

import type { SocialProviderId } from "@/server/auth/providers";

/**
 * Brand marks for the providers that appear most often. Providers without a
 * mark fall back to a neutral monogram, which keeps the button list complete
 * without shipping sixteen SVG files of dubious provenance.
 */
const ICON_PATHS: Partial<Record<SocialProviderId, ReactNode>> = {
  github: (
    <path
      fill="currentColor"
      d="M12 .5a11.5 11.5 0 0 0-3.64 22.42c.58.1.79-.25.79-.55v-2.13c-3.2.7-3.88-1.36-3.88-1.36-.53-1.33-1.29-1.69-1.29-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.04 1.77 2.73 1.26 3.39.96.11-.75.41-1.26.74-1.55-2.56-.29-5.25-1.28-5.25-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .96-.31 3.16 1.18a10.9 10.9 0 0 1 5.75 0c2.19-1.49 3.15-1.18 3.15-1.18.63 1.59.24 2.76.12 3.05.74.81 1.18 1.84 1.18 3.1 0 4.43-2.69 5.4-5.26 5.69.42.36.79 1.07.79 2.16v3.2c0 .31.21.66.8.55A11.5 11.5 0 0 0 12 .5Z"
    />
  ),
  google: (
    <path
      fill="currentColor"
      d="M21.35 11.1H12v3.2h5.35c-.24 1.4-1.66 4.1-5.35 4.1a5.9 5.9 0 0 1 0-11.8c1.68 0 2.8.71 3.44 1.32l2.4-2.3C16.44 4.3 14.42 3.4 12 3.4a9.6 9.6 0 1 0 0 19.2c5.54 0 9.2-3.9 9.2-9.38 0-.63-.07-1.11-.15-1.62Z"
    />
  ),
  apple: (
    <path
      fill="currentColor"
      d="M16.4 12.9c0-2.4 1.9-3.5 2-3.6-1.1-1.6-2.8-1.8-3.4-1.9-1.4-.1-2.7.9-3.4.9-.7 0-1.8-.9-3-.9-1.5 0-2.9.9-3.7 2.3-1.6 2.8-.4 6.9 1.1 9.2.8 1.1 1.7 2.3 2.9 2.3 1.2 0 1.6-.8 3.1-.8 1.4 0 1.8.8 3 .7 1.2 0 2-1.1 2.8-2.2.9-1.3 1.3-2.5 1.3-2.6-.1 0-2.7-1-2.7-3.4Zm-2.2-6.5c.6-.8 1-1.9.9-3-.9 0-2 .6-2.7 1.4-.6.7-1.1 1.8-.9 2.9 1 .1 2-.6 2.7-1.3Z"
    />
  ),
  microsoft: (
    <path
      fill="currentColor"
      d="M3 3h8.5v8.5H3V3Zm9.5 0H21v8.5h-8.5V3ZM3 12.5h8.5V21H3v-8.5Zm9.5 0H21V21h-8.5v-8.5Z"
    />
  ),
  discord: (
    <path
      fill="currentColor"
      d="M19.5 5.6A16 16 0 0 0 15.6 4.4l-.3.6a12 12 0 0 1 3.4 1.6 11.9 11.9 0 0 0-9.4 0 12 12 0 0 1 3.4-1.6l-.3-.6A16 16 0 0 0 4.5 5.6C2.2 9 1.6 12.3 1.9 15.6a16 16 0 0 0 4.8 2.4l.6-1a10 10 0 0 1-1.6-.8l.4-.3a11.4 11.4 0 0 0 9.8 0l.4.3a10 10 0 0 1-1.6.8l.6 1a16 16 0 0 0 4.8-2.4c.4-3.9-.6-7.2-2.6-10Zm-9.7 8.3c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8c.9 0 1.7.8 1.6 1.8 0 1-.7 1.8-1.6 1.8Zm4.4 0c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8c.9 0 1.6.8 1.6 1.8s-.7 1.8-1.6 1.8Z"
    />
  ),
  gitlab: (
    <path
      fill="currentColor"
      d="M12 21.5 4.2 15.7l-1.9-6.4c-.1-.4.3-.9.8-.7l3 2.3L12 21.5Zm0 0 7.8-5.8 1.9-6.4c.1-.4-.3-.9-.8-.7l-3 2.3L12 21.5Zm0 0 3-9.4h-6l3 9.4Z"
    />
  ),
};

const MONOGRAM_BACKGROUND = "bg-muted text-muted-foreground";

export interface ProviderIconProps {
  provider: SocialProviderId;
  label?: string;
  className?: string;
}

/**
 * Renders a provider's mark, or a monogram for providers without one. Decorative
 * by default: the accessible name comes from the button text, so screen readers
 * are not read a second, redundant label.
 */
export function ProviderIcon({ provider, label, className }: ProviderIconProps) {
  const path = ICON_PATHS[provider];

  if (path) {
    return (
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox="0 0 24 24"
        className={className ?? "size-4"}
      >
        {path}
      </svg>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={`flex size-4 items-center justify-center rounded-sm text-[0.625rem] font-semibold ${MONOGRAM_BACKGROUND} ${className ?? ""}`}
    >
      {(label ?? provider).slice(0, 1).toUpperCase()}
    </span>
  );
}
