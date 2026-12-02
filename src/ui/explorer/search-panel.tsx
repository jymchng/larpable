/**
 * Workspace search (PRD 06 §6.9): file name, path or content, with an extension filter, case and
 * regular-expression options, and an optional folder scope.
 *
 * Typing is debounced; every new query aborts the previous request (`AbortController`) and a
 * stale answer that still arrives is ignored by its sequence number. An incomplete search — a
 * limit, a timeout, the engine's own cut-off — says so in words; it is never shown as if it were
 * the whole answer. Choosing a result opens the file at the matching line.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Loader2, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { IconButton } from "@/ui/components/icon-button";
import { Input } from "@/ui/components/input";
import type { SearchOutcome, WorkspaceService } from "@/workspace/types";
import type { SearchPreferences } from "@/ui/explorer/persistence";
import { buildSearchOptions, groupResults, SEARCH_DEBOUNCE_MS, validateQuery } from "@/ui/explorer/search";
import { errorCode, errorMessage } from "@/ui/explorer/operations";
import { FileIcon } from "@/ui/explorer/file-tree";

export interface SearchPanelProps {
  service: WorkspaceService;
  /** Folder to search in (`""` = the workspace). */
  scope: string;
  onClearScope: () => void;
  preferences: SearchPreferences;
  onPreferences: (next: SearchPreferences) => void;
  onOpen: (path: string, line?: number) => void;
  onClose: () => void;
}

type Phase = { kind: "idle" } | { kind: "searching" } | { kind: "done"; outcome: SearchOutcome } | { kind: "error"; message: string };

export function SearchPanel({ service, scope, onClearScope, preferences, onPreferences, onOpen, onClose }: SearchPanelProps): ReactNode {
  const [query, setQuery] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const sequence = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const id = useId();
  const invalid = query.trim() === "" ? null : validateQuery(query, preferences);

  useEffect(() => {
    controller.current?.abort();
    controller.current = null;
    const trimmed = query.trim();
    if (trimmed === "" || invalid !== null) {
      sequence.current += 1;
      setPhase({ kind: "idle" });
      return;
    }
    const mine = ++sequence.current;
    const timer = setTimeout(() => {
      const abort = new AbortController();
      controller.current = abort;
      setPhase({ kind: "searching" });
      service
        .search(preferences.regex ? query : trimmed, buildSearchOptions(preferences, scope, abort.signal))
        .then((outcome) => {
          if (mine === sequence.current) setPhase({ kind: "done", outcome });
        })
        .catch((error: unknown) => {
          if (mine !== sequence.current || errorCode(error) === "CANCELLED" || abort.signal.aborted) return;
          setPhase({ kind: "error", message: errorMessage(error) });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, preferences, scope, service, invalid]);

  useEffect(() => () => controller.current?.abort(), []);

  const set = (patch: Partial<SearchPreferences>) => onPreferences({ ...preferences, ...patch });
  const toggleClass = (on: boolean) =>
    cn(
      "min-h-7 rounded-md border px-2 font-mono text-[11.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:min-h-9",
      on ? "border-primary bg-primary/15 text-foreground" : "text-muted-foreground hover:bg-muted/60",
    );

  return (
    <section
      aria-label="Search the workspace"
      data-testid="explorer-search"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
      className="flex min-h-0 flex-1 flex-col gap-1.5"
    >
      <div className="flex items-center gap-1">
        <label htmlFor={`${id}-query`} className="sr-only">
          Search {preferences.mode === "content" ? "file contents" : preferences.mode === "path" ? "paths" : "file names"}
        </label>
        <Input
          id={`${id}-query`}
          data-testid="explorer-search-input"
          autoFocus
          type="search"
          placeholder={preferences.mode === "content" ? "Search in files" : preferences.mode === "path" ? "Search paths" : "Search file names"}
          value={query}
          spellCheck={false}
          aria-invalid={invalid !== null}
          onChange={(event) => setQuery(event.currentTarget.value)}
          className="font-mono max-lg:h-9"
        />
        <IconButton label="Close search" testId="explorer-search-close" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Search options">
        <div role="radiogroup" aria-label="Search in" className="flex gap-1">
          {(["name", "path", "content"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={preferences.mode === mode}
              data-testid={`explorer-search-mode-${mode}`}
              onClick={() => set({ mode })}
              className={toggleClass(preferences.mode === mode)}
            >
              {mode === "name" ? "Name" : mode === "path" ? "Path" : "Content"}
            </button>
          ))}
        </div>
        <button type="button" aria-pressed={preferences.caseSensitive} aria-label="Match case" title="Match case" data-testid="explorer-search-case" onClick={() => set({ caseSensitive: !preferences.caseSensitive })} className={toggleClass(preferences.caseSensitive)}>
          Aa
        </button>
        <button type="button" aria-pressed={preferences.regex} aria-label="Regular expression" title="Regular expression" data-testid="explorer-search-regex" onClick={() => set({ regex: !preferences.regex })} className={toggleClass(preferences.regex)}>
          .*
        </button>
        <label htmlFor={`${id}-ext`} className="sr-only">
          Only these extensions
        </label>
        <Input
          id={`${id}-ext`}
          data-testid="explorer-search-extensions"
          placeholder="ts, tsx"
          value={preferences.extensions}
          spellCheck={false}
          onChange={(event) => set({ extensions: event.currentTarget.value })}
          className="h-7 w-24 font-mono text-[11.5px] max-lg:h-9"
        />
      </div>
      {scope !== "" ? (
        <p data-testid="explorer-search-scope" className="text-muted-foreground flex items-center gap-1 text-[11.5px]">
          In <span className="text-foreground truncate font-mono">{scope}</span>
          <button type="button" onClick={onClearScope} className="underline underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            Search everywhere
          </button>
        </p>
      ) : null}
      <div aria-live="polite" className="min-h-0 flex-1 overflow-y-auto">
        {invalid !== null ? (
          <p role="alert" data-testid="explorer-search-invalid" className="text-destructive text-[12px]">
            {invalid}
          </p>
        ) : phase.kind === "searching" ? (
          <p data-testid="explorer-search-busy" className="text-muted-foreground flex items-center gap-1.5 text-[12px]">
            <Loader2 aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" /> Searching…
          </p>
        ) : phase.kind === "error" ? (
          <p role="alert" data-testid="explorer-search-error" className="text-destructive text-[12px]">
            Search failed: {phase.message}
          </p>
        ) : phase.kind === "done" ? (
          <SearchResults outcome={phase.outcome} content={preferences.mode === "content"} onOpen={onOpen} />
        ) : null}
      </div>
    </section>
  );
}

function SearchResults({ outcome, content, onOpen }: { outcome: SearchOutcome; content: boolean; onOpen: (path: string, line?: number) => void }): ReactNode {
  const groups = groupResults(outcome.results);
  return (
    <div data-testid="explorer-search-results" data-complete={outcome.complete ? "true" : "false"} className="space-y-1">
      <p className="text-muted-foreground text-[11.5px]" data-testid="explorer-search-summary">
        {outcome.results.length === 0 ? "No matches." : `${String(outcome.results.length)} ${outcome.results.length === 1 ? "match" : "matches"}${content ? ` in ${String(groups.length)} ${groups.length === 1 ? "file" : "files"}` : ""}.`}
      </p>
      {!outcome.complete ? (
        <p role="status" data-testid="explorer-search-incomplete" className="text-warning text-[11.5px]">
          Incomplete: the search stopped early{outcome.note === undefined ? "" : ` (${outcome.note})`}, so there may be more matches. Narrow the query or the folder.
        </p>
      ) : null}
      <ul className="space-y-0.5">
        {groups.map((group) => (
          <li key={group.path}>
            {content ? (
              <>
                <p className="flex items-center gap-1 truncate font-mono text-[12px] font-medium" title={group.path}>
                  <FileIcon path={group.path} kind="file" /> {group.path}
                </p>
                <ul>
                  {group.items.map((item, index) => (
                    <li key={`${String(item.line)}:${String(index)}`}>
                      <button
                        type="button"
                        data-testid="explorer-search-result"
                        data-path={item.path}
                        data-line={item.line}
                        onClick={() => onOpen(item.path, item.line)}
                        className="hover:bg-muted/60 flex w-full min-w-0 items-baseline gap-2 rounded px-2 py-0.5 text-left text-[12px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:min-h-11"
                      >
                        <span className="text-muted-foreground w-8 shrink-0 text-right font-mono tabular-nums">{item.line ?? ""}</span>
                        <span className="min-w-0 truncate font-mono">{item.preview ?? ""}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <button
                type="button"
                data-testid="explorer-search-result"
                data-path={group.path}
                onClick={() => onOpen(group.path)}
                className="hover:bg-muted/60 flex w-full min-w-0 items-center gap-1.5 rounded px-2 py-0.5 text-left font-mono text-[12px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:min-h-11"
              >
                <FileIcon path={group.path} kind="file" />
                <span className="truncate">{group.path}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
