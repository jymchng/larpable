/**
 * The Console panel (PRD 07 P6 click-through).
 *
 * Renders what `console-panel-model.ts` decides. The only behaviour here is the click: a row that resolved
 * to a workspace file opens it in the Explorer at the mapped line; every other row is inert and says why on
 * hover, because a clickable-looking row that does nothing is worse than a plain one.
 */

import { useMemo, type ReactNode } from "react";

import type { ConsoleEntry } from "@/preview/capture";
import {
  describeConsoleSummary,
  describeRowLocation,
  rowAction,
  toConsoleRows,
  type ConsoleRow,
} from "@/ui/console-panel-model";
import type { OriginalPosition } from "@/preview/source-map";

export interface ConsolePanelProps {
  entries: readonly ConsoleEntry[];
  /** Resolve a generated location, from the map cache. Null when this build has no usable map. */
  resolve: (generated: string) => OriginalPosition | null;
  /** Open a workspace file at a line. The caller owns where that lands (the Explorer). */
  onOpen: (path: string, line?: number) => void;
}

const LEVEL_STYLE: Record<ConsoleRow["level"], string> = {
  // Tone alone is not the signal: the level word is printed too, so this survives a colour-blind reader
  // and a screenshot without colour.
  error: "text-destructive",
  warn: "text-amber-600 dark:text-amber-400",
  info: "text-muted-foreground",
  log: "text-foreground",
  debug: "text-muted-foreground",
};

export function ConsolePanel({ entries, resolve, onOpen }: ConsolePanelProps): ReactNode {
  const rows = useMemo(() => toConsoleRows(entries, resolve), [entries, resolve]);
  const summary = describeConsoleSummary(rows);

  return (
    <div data-testid="console-panel" className="flex min-h-0 flex-col">
      <p data-testid="console-summary" className="px-3 py-1.5 text-[11px] text-muted-foreground">
        {summary}
      </p>
      {rows.length === 0 ? null : (
        <ol className="min-h-0 flex-1 overflow-auto px-1 pb-2" data-testid="console-rows">
          {rows.map((row) => {
            const where = describeRowLocation(row);
            const action = rowAction(row);
            const openable = action.kind === "open";
            return (
              <li key={row.index} data-testid="console-row" data-level={row.level}>
                <button
                  type="button"
                  // Inert rows are still focusable text, but they do not pretend to navigate: no pointer
                  // cursor, no hover colour, and the reason is in the title.
                  disabled={!openable}
                  title={openable ? `Open ${action.path}:${String(action.line)}` : action.reason}
                  onClick={() => {
                    if (action.kind === "open") onOpen(action.path, action.line);
                  }}
                  className={`block w-full rounded px-2 py-1 text-left font-mono text-[11.5px] leading-snug ${
                    openable ? "hover:bg-muted/60" : "cursor-default"
                  }`}
                >
                  <span className={`mr-1.5 font-semibold uppercase ${LEVEL_STYLE[row.level]}`}>{row.level}</span>
                  <span className="text-foreground">{row.text}</span>
                  {where === null ? null : (
                    <span data-testid="console-row-location" className="ml-1.5 text-muted-foreground">
                      {where}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
