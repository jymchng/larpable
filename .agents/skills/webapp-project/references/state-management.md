# State management

Which state belongs where — URL, server, React Query cache, component, or provider — and the exact conventions the template encodes in `src/lib/query-client.ts` and `src/lib/query-keys.ts`.

The template deliberately has **no global client store**. Most "state management" problems disappear once data has one owner.

## The five kinds of state

| Kind | Example | Owner | Tool |
| --- | --- | --- | --- |
| Server data | Projects, members, invoices | Database + React Query cache | `useQuery` / Server Components |
| URL state | Filters, sort, page, tab, selected id | The address bar | `useSearchParams`, `<Link>`, `router.replace` |
| Form state | Draft values, field errors, dirty flag | The form | `react-hook-form` + `zod` |
| Local UI state | Open dialog, hovered row, accordion | The component | `useState` / `useReducer` |
| App-wide preferences | Theme, sidebar collapsed | A provider | `next-themes`, context |

If a value does not fit one of these, the question is usually "who *actually* owns it?" — and the answer is almost always the server or the URL.

## Decision table

| Question | Yes → | No → |
| --- | --- | --- |
| Can the server render this on first paint? | Server Component + query | keep reading |
| Should a link to this view reproduce it? | URL state | keep reading |
| Is it edited before submission with validation? | `react-hook-form` | keep reading |
| Does it reset when the component unmounts? | `useState` | keep reading |
| Is it needed by many unrelated components? | Context provider (rare) | keep it local |

## Server state: two entry points

| Situation | Pattern |
| --- | --- |
| Page renders data and nothing re-fetches it | Server Component calls a query directly. No client cache involved. |
| Data changes on the client (polling, mutation-driven refresh, infinite scroll) | Client Component + `useQuery` seeded by hydration |
| Both | Server Component fetches, dehydrates, client `useQuery` continues |

Server Components never import `getQueryClient()` for their own reads; direct query calls are simpler and avoid a cache the request does not need.

### The QueryClient factory

| Rule | Implementation |
| --- | --- |
| One client per browser tab | `browserQueryClient ??= makeQueryClient()` |
| A **new** client per server request | `if (isServer) return makeQueryClient()` |
| Consistent defaults | `staleTime: 60s`, `gcTime: 5min`, `retry: 1`, `refetchOnWindowFocus: false`, mutations `retry: 0` |

A shared server-side client is a data-leak bug: one user's cached rows get served to the next request. Never hoist the server client to module scope.

`staleTime: 60s` is a deliberate compromise — long enough to stop refetch storms during navigation, short enough that a change made elsewhere shows up quickly. Override per query when the data is volatile (billing) or effectively static (plans).

### Hydration boundary

```tsx
// server
const qc = getQueryClient();
void qc.prefetchQuery({ queryKey: queryKeys.projects.list(orgSlug), queryFn: () => listProjects(orgId) });
return (
  <HydrationBoundary state={dehydrate(qc)}>
    <ProjectList orgSlug={orgSlug} />
  </HydrationBoundary>
);
```

`void` marks the prefetch as intentional fire-and-forget (`no-floating-promises` is an error). Don't await it unless the section must be in the first paint — awaiting turns streaming into blocking.

## Cache keys

All keys come from `src/lib/query-keys.ts`. String literals in components are how stale data and impossible invalidation happen.

| Group | Key | Invalidates |
| --- | --- | --- |
| `queryKeys.projects.all` | `["projects"]` | Everything project-related |
| `queryKeys.projects.lists()` | `["projects","list"]` | All project lists |
| `queryKeys.projects.list(orgSlug)` | `[...,"list",orgSlug]` | One tenant's list |
| `queryKeys.projects.detail(id)` | `[...,"detail",id]` | One project |
| `queryKeys.organisations.members(orgSlug)` | tenant-scoped | Membership table |
| `queryKeys.billing.plans()` | `["billing","plans"]` | Pricing UI |
| `queryKeys.session.current()` | `["session","current"]` | Header avatar, sign-out |

Rules:

1. Every key is built by a factory function, never inline.
2. Keys are **hierarchical** so `invalidateQueries({ queryKey: queryKeys.projects.all })` catches lists and details.
3. Tenant-scoped keys include the slug — invalidating one tenant must never flush another's.
4. A new feature adds its key in the same commit that adds its hook.

## Mutations

```ts
const mutation = useMutation({
  mutationFn: updateProject,
  onSuccess: () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.all });
  },
});
```

| Concern | Convention |
| --- | --- |
| Invalidation | Prefer invalidate over manual cache surgery. Correct data beats instant data. |
| Optimistic update | Only for toggles and reordering; snapshot in `onMutate`, restore in `onError`, verify in `onSettled`. |
| Error surface | One place per feature (`toast.error` + inline field error), not three. |
| Duplicate submits | Disable the button from `isPending`; the server must still be idempotent. |
| Server Action bridge | The action returns `{ ok, data }` or `{ ok: false, error }`; the hook maps it to a resolved/rejected mutation. |

A mutation that forgets invalidation produces the "changed it, list still old" bug; a Server Action that forgets `revalidatePath` produces the same bug after a hard reload.

## URL as state

| State | Encoding |
| --- | --- |
| Filters, search | `?q=&status=active` |
| Pagination | `?cursor=` (keyset) or `?page=` |
| Sort | `?sort=created_at&dir=desc` |
| Selected record | Route segment (`/projects/[id]`) rather than a query param |
| Modal-open | Avoid; if needed, `?dialog=new-project` so it is closable with Back |

Read on the server (`page.tsx` gets `searchParams`) and pass down as props; on the client use `useSearchParams` and `router.replace(pathname + "?" + params, { scroll: false })`. Debounce text input ~300 ms before pushing to the URL.

URL state is free persistence: no store to sync, shareable links, working back button.

## Forms

`react-hook-form` + `@hookform/resolvers/zod` with the **same schema** the Server Action validates against.

| Step | Detail |
| --- | --- |
| Schema | Lives in `src/server/actions/<feature>.schemas.ts` (or beside the service) and is imported by both sides. |
| Client | `mode: "onSubmit"` by default; field-level errors from `formState.errors`. |
| Submit | `handleSubmit` → Server Action → map server `fieldErrors` back with `setError`. |
| Reset | `reset()` after success; keep values on validation failure. |
| Server-only rules | Authorisation and entitlement checks live in the action, never in the schema. |

Client validation is UX. The server validates again — always.

## Provider stack

Root layout order matters:

```tsx
<ThemeProvider>            {/* class strategy, no flash */}
  <QueryClientProvider>     {/* browser singleton only */}
    <Toolbar />             {/* Toaster from sonner */}
    {children}
  </QueryClientProvider>
</ThemeProvider>
```

`QueryClientProvider` belongs in a Client Component wrapper, not in `app/layout.tsx` directly, so the layout itself stays a Server Component. React Query DevTools mount only in development.

## Anti-patterns

| Anti-pattern | Why it hurts | Instead |
| --- | --- | --- |
| `useEffect` + `fetch` to load page data | Waterfall, double fetch, no SSR | Server Component or `useQuery` |
| Global store mirroring server data | Two sources of truth drift | React Query cache |
| `useEffect` syncing props → state | Render loops, lost updates | Derive during render or lift the state |
| Inline query key strings | Invalidation misses silently | `queryKeys.*` factory |
| `staleTime: Infinity` everywhere | Data never refreshes | Explicit per-query freshness |
| Storing form state in a global store | Re-renders, validation duplication | `react-hook-form` |
| Context for frequently-changing values | Whole-tree re-renders | Local state or a selector-based hook |
| Optimistic update without rollback | UI lies after failure | `onError` restore or plain invalidation |

## Testing state

- Component tests wrap in a fresh `QueryClient` with `retry: false` and `gcTime: 0`.
- Assert what the user sees after an interaction, not the cache internals.
- Test the key factory itself: `expect(queryKeys.projects.detail("x")).toEqual(["projects", "detail", "x"])` — a cheap guard against accidental key drift.
- e2e covers the flow where a mutation must be visible on a different page; see `testing.md`.
