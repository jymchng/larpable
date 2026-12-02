/**
 * The open file's facts (PRD 06 §6.11): name, path as a breadcrumb, type, size, modified time
 * *only when the filesystem reported one*, and the editor state (dirty, changed on disk, …).
 * Nothing is fabricated: an unknown time is simply not shown.
 */

import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { formatBytes } from "@/ui/explorer/paths";
import { typeLabelFor } from "@/ui/explorer/file-kind";
import { statusLabel, statusTone, type EditorDocument } from "@/ui/explorer/save-state";

const TONE: Record<ReturnType<typeof statusTone>, string> = {
  neutral: "text-muted-foreground",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive",
};

export function formatModified(epochMs: number, now: number = Date.now()): string {
  const date = new Date(epochMs);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return sameDay ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function MetadataBar({ doc }: { doc: EditorDocument }): ReactNode {
  const parts = doc.path.split("/").filter(Boolean);
  const modifiedAt = doc.version?.modifiedAt;
  return (
    <div data-testid="explorer-metadata" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-b px-2 py-1 text-[11.5px]">
      <nav aria-label="File path" data-testid="explorer-breadcrumbs" className="min-w-0 max-w-full overflow-x-auto [scrollbar-width:thin]">
        <ol className="flex w-max items-center gap-1 whitespace-nowrap">
          {parts.map((part, index) => (
            <li key={`${String(index)}-${part}`} className="flex items-center gap-1">
              {index > 0 ? <ChevronRight aria-hidden="true" className="text-muted-foreground size-3" /> : null}
              <span aria-current={index === parts.length - 1 ? "page" : undefined} className={cn("font-mono", index === parts.length - 1 ? "font-medium" : "text-muted-foreground")}>
                {part}
              </span>
            </li>
          ))}
        </ol>
      </nav>
      <dl className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-0.5">
        <div className="flex gap-1">
          <dt className="sr-only">Type</dt>
          <dd data-testid="explorer-meta-type">{typeLabelFor(doc.path)}</dd>
        </div>
        {doc.size !== null ? (
          <div className="flex gap-1">
            <dt className="sr-only">Size</dt>
            <dd data-testid="explorer-meta-size" className="tabular-nums">{formatBytes(doc.size)}</dd>
          </div>
        ) : null}
        {modifiedAt !== undefined ? (
          <div className="flex gap-1">
            <dt>Modified</dt>
            <dd data-testid="explorer-meta-modified">
              <time dateTime={new Date(modifiedAt).toISOString()}>{formatModified(modifiedAt)}</time>
            </dd>
          </div>
        ) : null}
        <div className="flex gap-1">
          <dt className="sr-only">Status</dt>
          <dd data-testid="explorer-meta-status" data-status={doc.status} className={TONE[statusTone(doc)]}>
            {statusLabel(doc)}
            {doc.readOnlyReason !== null && doc.kind === "text" ? ` · ${doc.readOnlyReason}` : ""}
          </dd>
        </div>
      </dl>
    </div>
  );
}
