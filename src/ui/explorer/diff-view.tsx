/**
 * A read-only line diff (PRD 06 §6.7 Compare, §6.12 previous observed version). Text is rendered
 * as text nodes only; nothing from a file reaches the DOM as markup.
 */

import { useMemo, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { diffLines, diffStats, withContext } from "@/ui/explorer/line-diff";

export interface DiffViewProps {
  oldText: string;
  newText: string;
  oldLabel: string;
  newLabel: string;
  testId?: string;
}

export function DiffView({ oldText, newText, oldLabel, newLabel, testId = "explorer-diff" }: DiffViewProps): ReactNode {
  const lines = useMemo(() => diffLines(oldText, newText), [oldText, newText]);
  if (lines === null) {
    return (
      <p data-testid={`${testId}-too-large`} className="text-muted-foreground p-2 text-[12px]">
        These versions are too large to compare here. Download the file to compare it with another tool.
      </p>
    );
  }
  const stats = diffStats(lines);
  const view = withContext(lines);
  return (
    <figure data-testid={testId} className="min-w-0 overflow-hidden rounded-md border">
      <figcaption className="bg-muted/40 flex flex-wrap items-center gap-x-3 gap-y-0.5 border-b px-2 py-1 text-[11.5px]">
        <span>
          <span className="text-destructive font-mono">−</span> {oldLabel}
        </span>
        <span>
          <span className="text-success font-mono">+</span> {newLabel}
        </span>
        <span className="text-muted-foreground ml-auto font-mono tabular-nums">
          +{String(stats.added)} −{String(stats.removed)}
        </span>
      </figcaption>
      {stats.added === 0 && stats.removed === 0 ? (
        <p data-testid={`${testId}-identical`} className="text-muted-foreground p-2 text-[12px]">
          The two versions are identical.
        </p>
      ) : (
        <pre className="max-h-[50dvh] overflow-auto py-1 font-mono text-[11.5px] leading-snug">
          {view.map((line, index) =>
            line.type === "gap" ? (
              <div key={index} className="text-muted-foreground bg-muted/30 px-2 py-0.5 italic">
                {String(line.count)} unchanged {line.count === 1 ? "line" : "lines"}
              </div>
            ) : (
              <div
                key={index}
                data-diff={line.type}
                className={cn(
                  "flex gap-2 px-2 whitespace-pre-wrap",
                  line.type === "added" && "bg-success/12",
                  line.type === "removed" && "bg-destructive/12",
                )}
              >
                <span aria-hidden="true" className="text-muted-foreground w-4 shrink-0 select-none">
                  {line.type === "added" ? "+" : line.type === "removed" ? "−" : " "}
                </span>
                <span className="sr-only">{line.type === "added" ? "Added: " : line.type === "removed" ? "Removed: " : ""}</span>
                <span className="min-w-0 break-all">{line.text}</span>
              </div>
            ),
          )}
        </pre>
      )}
    </figure>
  );
}
