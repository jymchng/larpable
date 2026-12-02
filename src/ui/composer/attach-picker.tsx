/**
 * The attach picker (PRD 06 §5.4): workspace files and folders through the workspace service
 * (browse a directory, or search by name/path — debounced, the previous request aborted, never
 * a full scan per keystroke), plus "From this device" for local files, which stay in memory.
 *
 * A laptop gets an anchored popover; a phone gets the bottom sheet (§12: "Attachment picker
 * uses a mobile-friendly sheet"), the same split the connectors control uses.
 */

import { ChevronRight, File as FileIcon, Folder, HardDrive, Plus, Search } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";

import type { WorkspaceEntryKind, WorkspaceService } from "@/workspace/types";
import { cn } from "@/lib/utils";
import { Popover } from "@/ui/components/popover";
import { Sheet } from "@/ui/components/sheet";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";
import { LoadingLine } from "@/ui/composer/parts";

export interface PickerEntry {
  path: string;
  kind: WorkspaceEntryKind;
  size?: number;
}

type Listing =
  | { status: "unavailable" }
  | { status: "loading" }
  | { status: "ready"; entries: PickerEntry[]; complete: boolean }
  | { status: "error"; message: string };

export const PICKER_DEBOUNCE_MS = 150;
const PICKER_MAX = 100;

/**
 * A breadcrumb is a link-sized word on a desktop and a fingertip target on a phone: 36 px of
 * ink and 44 px of hit area below `lg` (`TOUCH_TARGET_BLOCK`), never narrower than its height.
 */
const CRUMB = cn(
  TOUCH_TARGET_BLOCK,
  "inline-flex items-center rounded px-0.5 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 max-lg:min-w-9 max-lg:justify-center max-lg:px-2",
);

function usePickerListing(service: WorkspaceService | null, open: boolean, directory: string, query: string): Listing {
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  useEffect(() => {
    if (!open) return;
    if (service === null || !service.available()) {
      setListing({ status: "unavailable" });
      return;
    }
    const controller = new AbortController();
    setListing({ status: "loading" });
    const term = query.trim();
    const timer = setTimeout(
      () => {
        const run = async (): Promise<Listing> => {
          if (term.length === 0) {
            const entries = await service.list(directory, { signal: controller.signal });
            return {
              status: "ready",
              complete: entries.length <= PICKER_MAX,
              entries: entries.slice(0, PICKER_MAX).map((entry) => ({ path: entry.path, kind: entry.kind, size: entry.size })),
            };
          }
          const outcome = await service.search(term, {
            mode: term.includes("/") ? "path" : "name",
            maxResults: PICKER_MAX,
            signal: controller.signal,
            ...(directory === "" ? {} : { directory }),
          });
          return { status: "ready", complete: outcome.complete, entries: outcome.results.map((result) => ({ path: result.path, kind: "file" as const })) };
        };
        run().then(
          (result) => {
            if (!controller.signal.aborted) setListing(result);
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            const code = (error as { code?: string } | null)?.code;
            setListing(code === "UNAVAILABLE" ? { status: "unavailable" } : { status: "error", message: error instanceof Error ? error.message : String(error) });
          },
        );
      },
      term.length === 0 ? 0 : PICKER_DEBOUNCE_MS,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [service, open, directory, query]);
  return listing;
}

export function AttachPicker({
  open,
  onClose,
  anchorRef,
  wide,
  service,
  attachedPaths,
  onAddWorkspace,
  onAddLocal,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  wide: boolean;
  service: WorkspaceService | null;
  attachedPaths: ReadonlySet<string>;
  onAddWorkspace: (entries: PickerEntry[]) => void;
  onAddLocal: (files: File[]) => void;
}): ReactNode {
  const id = `composer-attach-${useId().replace(/:/g, "")}`;
  const body = open ? (
    <PickerBody service={service} attachedPaths={attachedPaths} onAddWorkspace={onAddWorkspace} onAddLocal={onAddLocal} />
  ) : null;
  return wide ? (
    <Popover id={id} title="Attach context" open={open} onClose={onClose} anchorRef={anchorRef} className="top-auto right-auto bottom-full left-0 mt-0 mb-1 w-[min(24rem,calc(100vw-1rem))]">
      {body}
    </Popover>
  ) : (
    <Sheet title="Attach context" open={open} onClose={onClose} anchorRef={anchorRef}>
      {body}
    </Sheet>
  );
}

function PickerBody({
  service,
  attachedPaths,
  onAddWorkspace,
  onAddLocal,
}: {
  service: WorkspaceService | null;
  attachedPaths: ReadonlySet<string>;
  onAddWorkspace: (entries: PickerEntry[]) => void;
  onAddLocal: (files: File[]) => void;
}): ReactNode {
  const [directory, setDirectory] = useState("");
  const [query, setQuery] = useState("");
  const listing = usePickerListing(service, true, directory, query);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const searchId = useId();
  const crumbs = directory === "" ? [] : directory.split("/");

  return (
    <div data-testid="composer-attach-picker" className="space-y-1.5">
      <div className="flex items-center gap-1.5 rounded-md border px-1.5">
        <Search aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
        <label htmlFor={searchId} className="sr-only">
          Search workspace files
        </label>
        <input
          id={searchId}
          data-testid="composer-attach-search"
          type="search"
          value={query}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search files by name or path"
          onChange={(event) => setQuery(event.target.value)}
          // 16 px below `lg` and on any coarse pointer (iOS zooms into smaller fields), and a
          // 44 px row to aim at; the desktop keeps its 32 px, 12.5 px field.
          className="h-8 min-w-0 flex-1 bg-transparent text-[12.5px] outline-none max-lg:h-11 max-lg:text-base pointer-coarse:text-base"
        />
      </div>
      {query.trim().length === 0 ? (
        <nav aria-label="Folder" className="text-muted-foreground flex flex-wrap items-center gap-0.5 text-[11.5px] max-lg:text-[13px]">
          <button type="button" data-testid="composer-attach-crumb" onClick={() => setDirectory("")} className={CRUMB}>
            Workspace
          </button>
          {crumbs.map((part, index) => (
            <span key={`${part}-${String(index)}`} className="flex items-center gap-0.5">
              <ChevronRight aria-hidden="true" className="size-3" />
              <button
                type="button"
                data-testid="composer-attach-crumb"
                onClick={() => setDirectory(crumbs.slice(0, index + 1).join("/"))}
                className={CRUMB}
              >
                {part}
              </button>
            </span>
          ))}
        </nav>
      ) : null}
      <div className="max-h-[min(45dvh,16rem)] overflow-y-auto">
        {listing.status === "unavailable" ? (
          <p data-testid="composer-attach-unavailable" className="text-muted-foreground px-1 py-2 text-[12.5px]">
            Workspace files are not available yet. Start the machine or open a project to attach them; you can still attach a file from this device.
          </p>
        ) : listing.status === "loading" ? (
          <p role="status" className="text-muted-foreground flex items-center gap-1.5 px-1 py-2 text-[12.5px]">
            <LoadingLine>Loading files…</LoadingLine>
          </p>
        ) : listing.status === "error" ? (
          <p role="alert" className="text-destructive-text px-1 py-2 text-[12.5px]">
            Could not list files: {listing.message}
          </p>
        ) : listing.entries.length === 0 ? (
          <p className="text-muted-foreground px-1 py-2 text-[12.5px]">{query.trim().length > 0 ? "No matching files." : "This folder is empty."}</p>
        ) : (
          <ul data-testid="composer-attach-results" className="space-y-0.5">
            {listing.entries.map((entry) => {
              const attached = attachedPaths.has(entry.path);
              const directoryEntry = entry.kind === "directory";
              return (
                <li key={entry.path} data-testid="composer-attach-row" data-path={entry.path} data-kind={entry.kind} className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid={directoryEntry ? "composer-attach-open-folder" : "composer-attach-add"}
                    disabled={!directoryEntry && attached}
                    onClick={() => {
                      if (directoryEntry) {
                        setDirectory(entry.path);
                        setQuery("");
                      } else onAddWorkspace([entry]);
                    }}
                    title={directoryEntry ? `Open ${entry.path}` : attached ? "Already attached" : `Attach ${entry.path}`}
                    className={cn(
                      TOUCH_TARGET_BLOCK,
                      "hover:bg-muted/60 flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50",
                    )}
                  >
                    {directoryEntry ? <Folder aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" /> : <FileIcon aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />}
                    <span className="min-w-0 flex-1 truncate">{query.trim().length > 0 || directory === "" ? entry.path : entry.path.slice(directory.length + 1)}</span>
                    {directoryEntry ? <ChevronRight aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" /> : attached ? <span className="text-muted-foreground text-[11px]">Attached</span> : null}
                  </button>
                  {directoryEntry ? (
                    <button
                      type="button"
                      data-testid="composer-attach-add-folder"
                      disabled={attached}
                      aria-label={`Attach folder ${entry.path}`}
                      title={attached ? "Already attached" : `Attach the folder ${entry.path}`}
                      onClick={() => onAddWorkspace([entry])}
                      className="text-muted-foreground hover:text-foreground hover:bg-muted/60 tap-target inline-flex size-8 shrink-0 items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                    >
                      <Plus aria-hidden="true" className="size-4" />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {listing.status === "ready" && !listing.complete ? (
          <p className="text-muted-foreground px-1 py-1 text-[11.5px]">Showing the first {String(listing.entries.length)} results. Refine the search to see more.</p>
        ) : null}
      </div>
      <div className="border-t pt-1.5">
        <input
          ref={fileInput}
          data-testid="composer-local-file-input"
          type="file"
          multiple
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            if (files.length > 0) onAddLocal(files);
          }}
        />
        <button
          type="button"
          data-testid="composer-attach-local"
          onClick={() => fileInput.current?.click()}
          className={cn(
            TOUCH_TARGET_BLOCK,
            "hover:bg-muted/60 flex min-h-8 w-full items-center gap-1.5 rounded-md px-1 text-left text-[12.5px] font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
          )}
        >
          <HardDrive aria-hidden="true" className="size-3.5" />
          From this device…
        </button>
        <p className="text-muted-foreground px-1 text-[11px] max-lg:text-xs">Local files stay in this tab's memory. They are not added to the project unless you import them.</p>
      </div>
    </div>
  );
}
