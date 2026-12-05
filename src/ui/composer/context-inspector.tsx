/**
 * The context inspector (PRD 06 §5.12): what this draft attaches, and what each item would
 * become if the turn started now — included, reference only, a folder listing, too large, not
 * text, missing, unavailable — with a way to remove each item and to import a local file into
 * the workspace.
 *
 * The statuses are a preview: context is resolved again when the turn actually starts
 * (`resolveSubmission`), so a queued message still sends the latest file. And the list is what
 * the user attached, not the model's whole context window — the inspector says so.
 */

import { Plug, Upload, X } from "lucide-react";
import { useEffect, useId, useState, type ReactNode, type RefObject } from "react";

import { collectContextItems, formatBytes, resolveSubmission, STATUS_LABELS, type MentionResolutionContext } from "@/composer/context";
import { KIND_LABEL, resolveConnectorMentions } from "@/composer/connector-mentions";
import type { ComposerAttachment, ComposerDraft, LocalFileStore, ResolvedContextItem } from "@/composer/types";
import type { WorkspaceService } from "@/workspace/types";
import { cn } from "@/lib/utils";
import { TOUCH_TARGET_ICON } from "@/ui/touch";
import { Popover } from "@/ui/components/popover";
import { Sheet } from "@/ui/components/sheet";
import { AttachmentIcon, LoadingLine } from "@/ui/composer/parts";

type Preview = { status: "loading" } | { status: "ready"; items: ResolvedContextItem[] } | { status: "error"; message: string };

const TONE: Record<ResolvedContextItem["status"], string> = {
  included: "bg-success/15 text-foreground",
  manifest: "bg-muted",
  reference: "bg-muted",
  "too-large": "bg-warning/20 text-foreground",
  binary: "bg-warning/20 text-foreground",
  missing: "bg-destructive/15 text-destructive-text",
  unavailable: "bg-muted",
};

export function ContextInspector({
  open,
  onClose,
  anchorRef,
  wide,
  draft,
  localFiles,
  service,
  mentionContext = null,
  onRemove,
  onRemoveMention = undefined,
  onImport,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  wide: boolean;
  draft: ComposerDraft;
  localFiles: LocalFileStore;
  service: WorkspaceService | null;
  /**
   * The connectors platform, so a mounted `@name` is previewed with its status. Null outside a
   * provider (the landing composer in a test, a static render): the section is then not shown.
   */
  mentionContext?: MentionResolutionContext | null;
  /** Remove an attachment, or a mention (its `source` is `"mention"`). */
  onRemove: (attachment: ComposerAttachment) => void;
  /** Remove a connector/skill mention from the prompt text; absent when it cannot be edited. */
  onRemoveMention?: (name: string) => void;
  /** Import a local file into the workspace; absent when there is no workspace to import into. */
  onImport?: (attachment: ComposerAttachment) => Promise<void>;
}): ReactNode {
  const id = `composer-context-${useId().replace(/:/g, "")}`;
  const body = open ? (
    <InspectorBody
      draft={draft}
      localFiles={localFiles}
      service={service}
      mentionContext={mentionContext}
      onRemove={onRemove}
      onRemoveMention={onRemoveMention}
      onImport={onImport}
    />
  ) : null;
  return wide ? (
    <Popover id={id} title="Context" open={open} onClose={onClose} anchorRef={anchorRef} className="top-auto right-auto bottom-full left-0 mt-0 mb-1 w-[min(26rem,calc(100vw-1rem))]">
      {body}
    </Popover>
  ) : (
    <Sheet title="Context" open={open} onClose={onClose} anchorRef={anchorRef}>
      {body}
    </Sheet>
  );
}

function InspectorBody({
  draft,
  localFiles,
  service,
  mentionContext,
  onRemove,
  onRemoveMention,
  onImport,
}: {
  draft: ComposerDraft;
  localFiles: LocalFileStore;
  service: WorkspaceService | null;
  mentionContext: MentionResolutionContext | null;
  onRemove: (attachment: ComposerAttachment) => void;
  onRemoveMention?: (name: string) => void;
  onImport?: (attachment: ComposerAttachment) => Promise<void>;
}): ReactNode {
  // The connectors and skills named with `@` (user request: `@` offers Connectors and files).
  // They are not attachments — a mention adds no file — so they are their own section, and the
  // reason an unusable one is unusable is shown here rather than only in the prompt.
  const connectorMentions =
    mentionContext === null
      ? []
      : resolveConnectorMentions(draft.text, mentionContext.catalog, mentionContext.snapshot, mentionContext.sessionId);

  // The mentions go in too: `@Lauren Framework` is a connector, not a file called "Lauren", so it
  // must not appear (or preview) as a missing workspace path.
  const items = collectContextItems({
    text: draft.text,
    attachments: draft.attachments,
    mode: draft.mode,
    mentions: connectorMentions.map((mention) => ({ key: mention.entry.key, kind: mention.entry.kind, name: mention.name })),
  });
  const [preview, setPreview] = useState<Preview>({ status: "loading" });
  const [importing, setImporting] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const signature = JSON.stringify(items.map((item) => [item.id, item.kind, item.path]));

  useEffect(() => {
    const controller = new AbortController();
    setPreview({ status: "loading" });
    resolveSubmission(
      service,
      { text: draft.text, attachments: draft.attachments, mode: draft.mode, localFiles },
      undefined,
      controller.signal,
      mentionContext ?? undefined,
    ).then(
      (resolved) => {
        if (!controller.signal.aborted) setPreview({ status: "ready", items: resolved.items });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setPreview({ status: "error", message: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => controller.abort();
    // Re-check when the set of items changes, not on every keystroke of the prompt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, service, localFiles, draft.text, mentionContext]);

  const statusFor = (attachment: ComposerAttachment): ResolvedContextItem | undefined =>
    preview.status === "ready" ? preview.items.find((item) => item.attachment.id === attachment.id) : undefined;

  const groups: { title: string; items: ComposerAttachment[] }[] = [
    { title: "Files", items: items.filter((item) => item.kind === "workspace-file" && item.source !== "mention") },
    { title: "Folders", items: items.filter((item) => item.kind === "workspace-directory" && item.source !== "mention") },
    { title: "Mentions", items: items.filter((item) => item.source === "mention") },
    { title: "Local files", items: items.filter((item) => item.kind === "local-file") },
  ];


  return (
    <div data-testid="composer-context-inspector" className="space-y-2">
      {items.length === 0 && connectorMentions.length === 0 ? (
        <p className="text-muted-foreground px-1 py-2 text-[12.5px]">Nothing attached. Use Attach, type @ to mention a connector, skill or file, or drop files here.</p>
      ) : null}
      {connectorMentions.length > 0 ? (
        <section aria-label="Connectors and skills">
          <h3 className="text-role-meta px-1">Connectors and skills</h3>
          <ul className="mt-0.5 space-y-0.5">
            {connectorMentions.map((mention) => (
              <li
                key={mention.entry.key}
                data-testid="composer-context-mention"
                data-mention={mention.entry.key}
                data-usable={mention.status.usable ? "true" : "false"}
                className="flex items-start gap-1.5 rounded-md px-1 py-1 text-[12.5px]"
              >
                <Plug aria-hidden="true" className="text-muted-foreground mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-medium">{mention.name}</span>
                    <span
                      data-testid="composer-context-mention-status"
                      className={cn(
                        "shrink-0 rounded px-1 font-mono text-[10px] uppercase",
                        mention.status.usable ? "bg-success/15 text-foreground" : "bg-warning/20 text-foreground",
                      )}
                    >
                      {KIND_LABEL[mention.entry.kind]}
                    </span>
                  </span>
                  <span data-testid="composer-context-mention-detail" className="text-muted-foreground block text-[11.5px] leading-snug max-lg:text-xs">
                    {mention.status.usable
                      ? mention.entry.kind === "skill"
                        ? "Switched on, so it applies to this turn."
                        : `Usable in this conversation, with ${String(mention.status.tools ?? 0)} ${mention.status.tools === 1 ? "tool" : "tools"}.`
                      : `Not usable right now: ${mention.status.reason ?? "unavailable"}.`}
                  </span>
                </span>
                {onRemoveMention === undefined ? null : (
                  <button
                    type="button"
                    data-testid="composer-context-mention-remove"
                    data-inline="true"
                    aria-label={`Remove the mention of ${mention.name}`}
                    title="Remove the mention from the prompt"
                    onClick={() => onRemoveMention(mention.name)}
                    className="text-muted-foreground hover:text-foreground shrink-0 rounded p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {groups
        .filter((group) => group.items.length > 0)
        .map((group) => (
          <section key={group.title} aria-label={group.title}>
            <h3 className="text-role-meta px-1">{group.title}</h3>
            <ul className="mt-0.5 space-y-0.5">
              {group.items.map((attachment) => {
                const resolved = statusFor(attachment);
                const local = attachment.kind === "local-file";
                const size = local ? (localFiles.get(attachment.id)?.byteLength ?? attachment.size) : attachment.size;
                return (
                  <li
                    key={attachment.id}
                    data-testid="composer-context-item"
                    data-status={resolved?.status ?? "pending"}
                    data-path={attachment.path}
                    className="flex items-start gap-1.5 rounded-md px-1 py-1 text-[12.5px]"
                  >
                    <AttachmentIcon attachment={attachment} className="text-muted-foreground mt-0.5" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{local ? attachment.name : attachment.path}</span>
                        {size !== undefined ? <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">{formatBytes(size)}</span> : null}
                        {resolved !== undefined ? (
                          <span data-testid="composer-context-status" className={cn("shrink-0 rounded px-1 font-mono text-[10px] uppercase", TONE[resolved.status])}>
                            {STATUS_LABELS[resolved.status]}
                          </span>
                        ) : null}
                      </span>
                      {resolved !== undefined ? (
                        <span data-testid="composer-context-detail" className="text-muted-foreground block text-[11.5px] leading-snug max-lg:text-xs">
                          {resolved.detail}
                        </span>
                      ) : null}
                      {local && onImport !== undefined ? (
                        <button
                          type="button"
                          data-testid="composer-context-import"
                          disabled={importing !== null}
                          onClick={() => {
                            setImporting(attachment.id);
                            setImportError(null);
                            onImport(attachment)
                              .catch((error: unknown) => setImportError(error instanceof Error ? error.message : String(error)))
                              .finally(() => setImporting(null));
                          }}
                          className="text-primary mt-0.5 inline-flex items-center gap-1 rounded text-[11.5px] font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                        >
                          <Upload aria-hidden="true" className="size-3" />
                          {importing === attachment.id ? "Importing…" : "Import into the workspace"}
                        </button>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      data-testid="composer-context-remove"
                      data-inline="true"
                      aria-label={`Remove ${attachment.path ?? attachment.name}`}
                      title={attachment.source === "mention" ? "Remove the mention from the prompt" : "Remove from context"}
                      onClick={() => onRemove(attachment)}
                      className={cn(TOUCH_TARGET_ICON, "text-muted-foreground hover:text-foreground hover:bg-muted inline-flex size-6 shrink-0 items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/50")}
                    >
                      <X aria-hidden="true" className="size-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      {preview.status === "loading" && items.length > 0 ? (
        <p role="status" className="text-muted-foreground flex items-center gap-1.5 px-1 text-[11.5px]">
          <LoadingLine>Checking what can be included…</LoadingLine>
        </p>
      ) : null}
      {preview.status === "error" ? (
        <p role="alert" className="text-destructive-text px-1 text-[11.5px]">
          Could not check the context: {preview.message}
        </p>
      ) : null}
      {importError !== null ? (
        <p role="alert" className="text-destructive-text px-1 text-[11.5px]">
          Could not import: {importError}
        </p>
      ) : null}
      <p data-testid="composer-context-note" className="text-muted-foreground border-t px-1 pt-1.5 text-[11px] leading-snug max-lg:text-xs">
        These are the items you attached, checked again when the message is sent. This is not the model's full context
        window: the conversation, the project's instructions and the files the agent reads with its tools also count.
      </p>
    </div>
  );
}
