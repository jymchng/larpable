/**
 * Every cache key in the application is produced here. Scattering string
 * literals through components is how stale data and impossible invalidations
 * happen; a factory keeps each key hierarchical so `invalidateQueries` can
 * target a tenant, a collection or a single record precisely.
 */
export const queryKeys = {
  organisations: {
    all: ["organisations"] as const,
    lists: () => [...queryKeys.organisations.all, "list"] as const,
    detail: (orgSlug: string) => [...queryKeys.organisations.all, "detail", orgSlug] as const,
    members: (orgSlug: string) => [...queryKeys.organisations.detail(orgSlug), "members"] as const,
  },
  projects: {
    all: ["projects"] as const,
    lists: () => [...queryKeys.projects.all, "list"] as const,
    /** Tenant is part of the key: two orgs never share a cache entry. */
    list: (orgSlug: string, filters: { status?: string; page?: number } = {}) =>
      [...queryKeys.projects.lists(), orgSlug, filters] as const,
    details: () => [...queryKeys.projects.all, "detail"] as const,
    detail: (orgSlug: string, projectId: string) =>
      [...queryKeys.projects.details(), orgSlug, projectId] as const,
  },
  billing: {
    all: ["billing"] as const,
    subscription: (orgSlug: string) => [...queryKeys.billing.all, "subscription", orgSlug] as const,
    plans: () => [...queryKeys.billing.all, "plans"] as const,
  },
  session: {
    all: ["session"] as const,
    current: () => [...queryKeys.session.all, "current"] as const,
  },
} as const;

export type QueryKeys = typeof queryKeys;
