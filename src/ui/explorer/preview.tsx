/**
 * File previews (PRD 06 §6.10, §10).
 *
 * - Images and SVG are shown through `<img src="blob:…">`. An SVG is never inserted as DOM: as an
 *   image it cannot run script or reach the app, whatever the file contains.
 * - Markdown goes through the app's own renderer (`markdown-view.tsx`), which builds React
 *   elements from parsed data and never injects HTML.
 * - JSON is pretty-printed text.
 * - HTML is source: it is never executed in the application origin (running the project is the
 *   isolated preview's job).
 * - Anything else that is not text gets an honest "cannot preview" state with its size and a
 *   download, never a wall of mojibake.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Download, FileQuestion } from "lucide-react";

import { Button } from "@/ui/components/button";
import { MarkdownView } from "@/ui/markdown-view";
import { formatBytes } from "@/ui/explorer/paths";
import { imageMimeFor } from "@/ui/explorer/file-kind";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

/** A blob URL for bytes or text, revoked when it changes or unmounts. */
export function useBlobUrl(content: Uint8Array | string | null, type: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (content === null || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      setUrl(null);
      return;
    }
    const part = typeof content === "string" ? content : (content.slice().buffer as ArrayBuffer);
    const next = URL.createObjectURL(new Blob([part], { type }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [content, type]);
  return url;
}

export function ImagePreview({ path, content }: { path: string; content: Uint8Array | string }): ReactNode {
  const url = useBlobUrl(content, imageMimeFor(path));
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <p data-testid="explorer-preview-image-error" className="text-muted-foreground p-3 text-[12px]">
        This image could not be decoded by the browser.
      </p>
    );
  }
  return (
    <div data-testid="explorer-preview-image" className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[repeating-conic-gradient(var(--muted)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-3">
      {url === null ? (
        <p className="text-muted-foreground text-[12px]">Preparing preview…</p>
      ) : (
        <img src={url} alt={`Preview of ${path}`} onError={() => setFailed(true)} className="max-h-full max-w-full object-contain" />
      )}
    </div>
  );
}

export function MarkdownPreview({ text }: { text: string }): ReactNode {
  return (
    <article data-testid="explorer-preview-markdown" className="min-h-0 flex-1 overflow-auto p-4 text-[13px]">
      <MarkdownView text={text} />
    </article>
  );
}

export function JsonPreview({ text }: { text: string }): ReactNode {
  const pretty = useMemo(() => {
    try {
      return { ok: true as const, text: JSON.stringify(JSON.parse(text) as unknown, null, 2) };
    } catch (error) {
      return { ok: false as const, text: error instanceof Error ? error.message : String(error) };
    }
  }, [text]);
  if (!pretty.ok) {
    return (
      <p role="alert" data-testid="explorer-preview-json-error" className="text-destructive p-3 text-[12px]">
        This is not valid JSON: {pretty.text}
      </p>
    );
  }
  return (
    <pre data-testid="explorer-preview-json" className="min-h-0 flex-1 overflow-auto p-3 font-mono text-[12px] leading-snug">
      {pretty.text}
    </pre>
  );
}

export interface UnsupportedPreviewProps {
  path: string;
  size: number | null;
  reason: string;
  onDownload: () => void;
}

export function UnsupportedPreview({ path, size, reason, onDownload }: UnsupportedPreviewProps): ReactNode {
  return (
    <div data-testid="explorer-preview-unsupported" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <FileQuestion aria-hidden="true" className="text-muted-foreground size-8" />
      <p className="text-[13px] font-medium">{reason}</p>
      <p className="text-muted-foreground text-[12px]">
        <span className="font-mono">{path}</span>
        {size === null ? null : <> · {formatBytes(size)}</>}
      </p>
      <Button variant="outline" className={TOUCH_TARGET_BLOCK} data-testid="explorer-preview-download" onClick={onDownload}>
        <Download aria-hidden="true" /> Download
      </Button>
    </div>
  );
}
