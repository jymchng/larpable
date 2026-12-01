/**
 * Query defaults live in one factory so the server and the browser agree on
 * cache behaviour. The server must always build a *new* client per request:
 * a shared server-side cache would leak one tenant's data into another
 * tenant's render.
 */
import { QueryClient, defaultShouldDehydrateQuery, isServer } from "@tanstack/react-query";

let browserQueryClient: QueryClient | undefined;

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // 60s of freshness: enough to stop refetch storms on navigation, short
        // enough that a mutation elsewhere becomes visible quickly.
        staleTime: 60 * 1000,
        gcTime: 5 * 60 * 1000,
        retry: 1,
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: 0,
      },
      dehydrate: {
        shouldDehydrateQuery: (query) =>
          defaultShouldDehydrateQuery(query) || query.state.status === "pending",
      },
    },
  });
}

export function getQueryClient(): QueryClient {
  if (isServer) {
    return makeQueryClient();
  }
  browserQueryClient ??= makeQueryClient();
  return browserQueryClient;
}
