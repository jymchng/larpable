/**
 * Shared, framework-agnostic types. Anything used by both a Server Action and
 * a client form belongs here so the two cannot drift apart.
 */

/** Discriminated result for every Server Action: callers must handle failure. */
export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: string; fieldErrors?: Record<string, string[]> };

export type Paginated<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

export type SortDirection = "asc" | "desc";

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  image: string | null;
};

export type NavItem = {
  href: string;
  label: string;
  icon?: string;
  exact?: boolean;
};
