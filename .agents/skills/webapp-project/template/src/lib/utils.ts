import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * `cn` exists so conditional classes and Tailwind overrides cannot conflict:
 * clsx resolves conditionals, tailwind-merge resolves conflicting utilities.
 * Every component uses it instead of string concatenation.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** Deterministic, timezone-stable formatting keeps snapshots and tests honest. */
export function formatDate(date: Date | string, locale = "en-GB", timeZone = "UTC"): string {
  const value = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone,
  }).format(value);
}

export function formatCurrency(
  amountInMinorUnits: number,
  currency = "USD",
  locale = "en-US",
): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
  }).format(amountInMinorUnits / 100);
}

/** URL-safe slug used for tenant addresses; never trust one supplied by a client. */
export function slugify(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1] ?? "") : "";
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
}

export function truncate(value: string, maxLength = 80): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1))}\u2026`;
}

export function absoluteUrl(path: string, base = process.env.NEXT_PUBLIC_APP_URL): string {
  const origin = base ?? "http://localhost:3000";
  return new URL(path, origin).toString();
}
