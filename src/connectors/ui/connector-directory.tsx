/**
 * The connector directory (PRD §5.1, as amended): the user's own MCP connectors, with search,
 * a category filter, A–Z / recently-added sorting, a "Connected" filter and the prominent
 * "Add connector" action.
 *
 * Larpable ships no catalogue, so an empty directory is the first thing most people see. It
 * says in plain words what a connector is and offers the one thing to do about it.
 */

import { Plus, Search, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import type { ConnectorView } from "@/connectors/core/service";
import { BUILTIN_CATEGORIES, type ConnectorConnection } from "@/connectors/core/types";
import type { BusyKind } from "@/connectors/core/service";
import { ConnectorCard } from "@/connectors/ui/connector-card";
import { cardStateFor, liveConnections, type ConnectorCardState } from "@/connectors/ui/format";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/components/button";
import { Input } from "@/ui/components/input";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

export type DirectorySort = "az" | "recent";

export interface DirectoryQuery {
  search: string;
  /** "" means every category. */
  category: string;
  sort: DirectorySort;
  connectedOnly: boolean;
}

export const DEFAULT_DIRECTORY_QUERY: DirectoryQuery = { search: "", category: "", sort: "az", connectedOnly: false };

export interface DirectoryEntry {
  connector: ConnectorView;
  state: ConnectorCardState;
  connectionCount: number;
}

/** Pure: the cards the directory shows for a query, in order. */
export function filterDirectory(
  connectors: readonly ConnectorView[],
  connections: readonly ConnectorConnection[],
  busy: Readonly<Record<string, BusyKind>>,
  query: DirectoryQuery,
): DirectoryEntry[] {
  const needle = query.search.trim().toLowerCase();
  const entries = connectors.map((connector) => ({
    connector,
    state: cardStateFor(connector, connections, busy),
    connectionCount: liveConnections(connections, connector.id).length,
  }));
  const filtered = entries.filter(({ connector, state }) => {
    if (query.category !== "" && connector.category !== query.category) return false;
    if (query.connectedOnly && state !== "connected" && state !== "auth_required" && state !== "error") return false;
    if (needle.length === 0) return true;
    return [connector.name, connector.description, connector.category, connector.serverUrl ?? "", ...(connector.keywords ?? [])]
      .some((text) => text.toLowerCase().includes(needle));
  });
  return filtered.sort((a, b) =>
    query.sort === "recent"
      ? b.connector.addedAt - a.connector.addedAt || a.connector.name.localeCompare(b.connector.name)
      : a.connector.name.localeCompare(b.connector.name, undefined, { sensitivity: "base" }),
  );
}

export interface ConnectorDirectoryProps {
  connectors: readonly ConnectorView[];
  connections: readonly ConnectorConnection[];
  busy: Readonly<Record<string, BusyKind>>;
  onAdd: () => void;
  onOpen: (connectorId: string) => void;
  onConnect: (connectorId: string) => void;
  onReconnect: (connectorId: string) => void;
}

export function ConnectorDirectory({
  connectors,
  connections,
  busy,
  onAdd,
  onOpen,
  onConnect,
  onReconnect,
}: ConnectorDirectoryProps): ReactNode {
  const [query, setQuery] = useState<DirectoryQuery>(DEFAULT_DIRECTORY_QUERY);
  const update = (patch: Partial<DirectoryQuery>) => setQuery((current) => ({ ...current, ...patch }));

  const categories = useMemo(() => {
    const present = new Set(connectors.map((connector) => connector.category));
    return [
      ...BUILTIN_CATEGORIES.filter((category) => present.has(category)),
      ...[...present].filter((category) => !(BUILTIN_CATEGORIES as readonly string[]).includes(category)).sort(),
    ];
  }, [connectors]);

  const entries = useMemo(
    () => filterDirectory(connectors, connections, busy, query),
    [connectors, connections, busy, query],
  );

  if (connectors.length === 0) {
    return (
      <div
        data-testid="connectors-empty"
        className="bg-card/60 rounded-xl border border-dashed px-5 py-10 text-center"
      >
        <p className="text-[14px] font-medium">Connect your first app</p>
        <p className="text-muted-foreground mx-auto mt-1.5 max-w-[52ch] text-[12.5px] leading-relaxed">
          A connector lets the agent use another service on your behalf — search your docs, read a
          ticket, post an update. Connectors speak MCP (the Model Context Protocol): if a service
          gives you an MCP server URL, add it here, sign in or paste its key, and choose which of its
          tools the agent may use.
        </p>
        <Button className={cn("mt-4", TOUCH_TARGET_BLOCK)} data-testid="connectors-empty-add" onClick={onAdd}>
          <Plus aria-hidden="true" />
          Add connector
        </Button>
      </div>
    );
  }

  const filtered =
    query.search.trim().length > 0 || query.category !== "" || query.connectedOnly;

  return (
    <div data-testid="connector-directory">
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        <div className="relative min-w-0 flex-[1_1_14rem] sm:max-w-xs">
          <Search
            aria-hidden="true"
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2"
          />
          <Input
            type="search"
            data-testid="connectors-search"
            aria-label="Search connectors"
            value={query.search}
            onChange={(event) => update({ search: event.target.value })}
            placeholder="Search connectors…"
            spellCheck={false}
            className="pl-7 max-lg:h-9 max-lg:text-base"
          />
          {query.search.length > 0 ? (
            <button
              type="button"
              aria-label="Clear the search"
              onClick={() => update({ search: "" })}
              className="text-muted-foreground hover:text-foreground absolute top-1/2 right-1.5 -translate-y-1/2 rounded outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
        </div>

        <label className="sr-only" htmlFor="connectors-category">
          Category
        </label>
        <select
          id="connectors-category"
          data-testid="connectors-category"
          value={query.category}
          onChange={(event) => update({ category: event.target.value })}
          className="border-input bg-background h-8 rounded-md border px-2 text-[12.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:h-11 max-lg:text-base pointer-coarse:text-base"
        >
          <option value="">All categories</option>
          {categories.map((category) => (
            <option key={category} value={category}>
              {category}
            </option>
          ))}
        </select>

        <label className="sr-only" htmlFor="connectors-sort">
          Sort
        </label>
        <select
          id="connectors-sort"
          data-testid="connectors-sort"
          value={query.sort}
          onChange={(event) => update({ sort: event.target.value as DirectorySort })}
          className="border-input bg-background h-8 rounded-md border px-2 text-[12.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:h-11 max-lg:text-base pointer-coarse:text-base"
        >
          <option value="az">A–Z</option>
          <option value="recent">Recently added</option>
        </select>

        <button
          type="button"
          data-testid="connectors-connected-filter"
          aria-pressed={query.connectedOnly}
          onClick={() => update({ connectedOnly: !query.connectedOnly })}
          className={cn(
            TOUCH_TARGET_BLOCK,
            "inline-flex h-8 items-center rounded-full border px-3 text-[12.5px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
            query.connectedOnly ? "border-primary/50 bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted/60",
          )}
        >
          Connected
        </button>

        <Button className={cn("ml-auto", TOUCH_TARGET_BLOCK)} data-testid="connectors-add" onClick={onAdd}>
          <Plus aria-hidden="true" />
          Add connector
        </Button>
      </div>

      <p className="sr-only" role="status" aria-live="polite">
        {filtered ? `${String(entries.length)} of ${String(connectors.length)} connectors shown` : ""}
      </p>

      {entries.length === 0 ? (
        <div data-testid="connectors-no-match" className="bg-card/60 rounded-xl border border-dashed px-4 py-8 text-center">
          <p className="text-[13px] font-medium">No connector matches.</p>
          <p className="text-muted-foreground mt-1 text-[12px]">Change the search or the filters to see more.</p>
          <Button
            variant="ghost"
            size="sm"
            className={cn("mt-2", TOUCH_TARGET_BLOCK)}
            onClick={() => setQuery(DEFAULT_DIRECTORY_QUERY)}
          >
            Clear filters
          </Button>
        </div>
      ) : (
        <ul data-testid="connectors-grid" aria-label="Connectors" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {entries.map((entry) => (
            <ConnectorCard
              key={entry.connector.id}
              connector={entry.connector}
              state={entry.state}
              connectionCount={entry.connectionCount}
              onOpen={onOpen}
              onConnect={onConnect}
              onReconnect={onReconnect}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
