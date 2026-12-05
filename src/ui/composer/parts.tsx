/**
 * The Composer's smaller pieces: attachment chips, the suggestion list shared by `@` mentions
 * and the `/` command menu, the queue, and the mode selector. Each is presentational; state
 * and keyboard ownership live in `composer.tsx`.
 */

import {
  Bot,
  ChevronDown,
  ChevronUp,
  File,
  Folder,
  HardDrive,
  ListChecks,
  Loader2,
  MessageCircleQuestion,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { COMPOSER_MODES, type ComposerAttachment, type ComposerMode, type QueuedMessage, type QueuedStatus } from "@/composer/types";
import { cn } from "@/lib/utils";
import { IconButton } from "@/ui/components/icon-button";
import { Popover } from "@/ui/components/popover";
import { TOUCH_TARGET_BLOCK, TOUCH_TARGET_ICON } from "@/ui/touch";
import { parentLabel, typeLabel } from "@/ui/composer/attachments";

/* ------------------------------------------------------------------ chips */

export function AttachmentIcon({ attachment, className }: { attachment: ComposerAttachment; className?: string }): ReactNode {
  const Icon = attachment.kind === "workspace-directory" ? Folder : attachment.kind === "local-file" ? HardDrive : File;
  return <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", className)} />;
}

export function AttachmentChips({
  attachments,
  onRemove,
  onOpen,
}: {
  attachments: readonly ComposerAttachment[];
  onRemove: (id: string) => void;
  /** Open a workspace item in the Explorer; null when there is nowhere to open it. */
  onOpen: ((attachment: ComposerAttachment) => void) | null;
}): ReactNode {
  if (attachments.length === 0) return null;
  return (
    <ul
      data-testid="composer-attachments"
      aria-label="Attached context"
      // Phones scroll the chips sideways; wider screens wrap them.
      className="flex flex-nowrap gap-1 overflow-x-auto px-1 pt-1 pb-0.5 sm:flex-wrap sm:overflow-visible"
    >
      {attachments.map((attachment) => {
        const parent = parentLabel(attachment);
        const local = attachment.kind === "local-file";
        const openable = onOpen !== null && !local;
        const body = (
          <>
            <AttachmentIcon attachment={attachment} className={local ? "text-warning" : "text-muted-foreground"} />
            <span className="max-w-[12rem] truncate font-medium">{attachment.name}</span>
            {parent !== null ? <span className="text-muted-foreground max-w-[10rem] truncate">{parent}</span> : null}
            <span className="text-muted-foreground font-mono text-[10px] tracking-wide uppercase max-lg:text-[11px]">{typeLabel(attachment)}</span>
          </>
        );
        return (
          <li
            key={attachment.id}
            data-testid="composer-attachment"
            data-kind={attachment.kind}
            data-path={attachment.path}
            className={cn(
              "bg-muted/40 flex shrink-0 items-center gap-1 rounded-md border py-0.5 pr-0.5 pl-1.5 text-[12px]",
              local && "border-dashed",
            )}
          >
            {openable ? (
              <button
                type="button"
                data-testid="composer-attachment-open"
                onClick={() => onOpen(attachment)}
                title={`Open ${attachment.path ?? attachment.name} in the Explorer`}
                className="flex min-w-0 items-center gap-1 rounded outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                {body}
              </button>
            ) : (
              <span
                className="flex min-w-0 items-center gap-1"
                title={local ? `${attachment.name} — a local file kept in memory, not in the workspace` : (attachment.path ?? attachment.name)}
              >
                {body}
              </span>
            )}
            <button
              type="button"
              data-testid="composer-attachment-remove"
              data-inline="true"
              aria-label={`Remove ${attachment.name}`}
              title={`Remove ${attachment.name}`}
              onClick={() => onRemove(attachment.id)}
              className={cn(TOUCH_TARGET_ICON, "text-muted-foreground hover:text-foreground hover:bg-muted inline-flex size-6 items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/50")}
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* -------------------------------------------------------- suggestion list */

export interface SuggestionItem {
  key: string;
  primary: string;
  secondary?: string;
  icon?: ReactNode;
  /** A trailing hint (e.g. "Recent", "Folder ›"). */
  badge?: string;
}

/**
 * A listbox driven from the textarea (`aria-activedescendant`), so focus never leaves the
 * box: arrow keys move the active option, Enter or Tab picks it, Escape dismisses.
 */
export function SuggestionList({
  id,
  testId,
  label,
  items,
  active,
  onPick,
  onHover,
  status,
}: {
  id: string;
  testId: string;
  label: string;
  items: readonly SuggestionItem[];
  active: number;
  onPick: (index: number) => void;
  onHover: (index: number) => void;
  /** A line shown instead of (or after) the options: loading, unavailable, no matches. */
  status?: ReactNode;
}): ReactNode {
  return (
    <div
      data-testid={testId}
      className="bg-popover text-popover-foreground absolute right-0 bottom-full left-0 z-40 mb-1 max-h-64 overflow-y-auto rounded-lg border p-1 shadow-xl"
    >
      <p className="text-role-meta px-1.5 pt-0.5 pb-1">{label}</p>
      <ul id={id} role="listbox" aria-label={label}>
        {items.map((item, index) => (
          <li
            key={item.key}
            id={`${id}-option-${String(index)}`}
            role="option"
            aria-selected={index === active}
            data-active={index === active ? "true" : "false"}
          >
            <button
              type="button"
              tabIndex={-1}
              // Keep focus (and the caret) in the textarea.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => onHover(index)}
              onClick={() => onPick(index)}
              className={cn(
                TOUCH_TARGET_BLOCK,
                // A full 44 px row below `lg` (a list of options is one target per row, not a
                // dense toolbar), and 14 px text there so the description is readable.
                "flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left text-[12.5px] outline-none max-lg:min-h-11 max-lg:text-sm",
                index === active ? "bg-muted" : "hover:bg-muted/60",
              )}
            >
              {item.icon ?? null}
              {/* Two lines, not one: a command's description is what tells `/fix` from `/edit`,
                  and a single truncated line cut it off at every width. */}
              <span className="line-clamp-2 min-w-0 flex-1 break-words">
                <span className="font-medium">{item.primary}</span>
                {item.secondary !== undefined ? <span className="text-muted-foreground"> — {item.secondary}</span> : null}
              </span>
              {item.badge !== undefined ? <span className="text-muted-foreground shrink-0 text-[10.5px] max-lg:text-xs">{item.badge}</span> : null}
            </button>
          </li>
        ))}
      </ul>
      {status !== undefined && status !== null ? (
        <p role="status" className="text-muted-foreground flex items-center gap-1.5 px-1.5 py-1 text-[12px]">
          {status}
        </p>
      ) : null}
    </div>
  );
}

export function LoadingLine({ children }: { children: ReactNode }): ReactNode {
  return (
    <>
      <Loader2 aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />
      {children}
    </>
  );
}

/* ------------------------------------------------------------------ queue */

const STATUS_TEXT: Record<QueuedStatus, string> = {
  queued: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function QueueList({
  queue,
  onEdit,
  onRemove,
  onMove,
  onClear,
}: {
  queue: readonly QueuedMessage[];
  onEdit?: (id: string, text: string) => void;
  onRemove?: (id: string) => void;
  onMove?: (id: string, delta: -1 | 1) => void;
  onClear?: () => void;
}): ReactNode {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  if (queue.length === 0) return null;
  const pending = queue.filter((item) => item.status === "queued");
  const save = () => {
    if (editing === null) return;
    const text = editing.text.trim();
    if (text.length > 0) onEdit?.(editing.id, text);
    setEditing(null);
  };
  return (
    <section data-testid="composer-queue" aria-label="Queued messages" className="mb-1 rounded-lg border px-1.5 py-1">
      {/* No "Queue · N waiting" heading: the list is its own explanation, and the count repeated what
          the rows already show. The section keeps `aria-label="Queued messages"`, so the region is still
          announced to a screen reader without a visible line above it. The clear button is the only
          thing left in the row, so it is right-aligned rather than left where `justify-between` put it. */}
      {onClear !== undefined && pending.length > 0 ? (
        <div className="flex items-center justify-end gap-2">
          <IconButton
            testId="composer-queue-clear"
            label="Clear queue"
            hint="Clear queue (remove every waiting message)"
            // Grey at rest, red on hover like the app's other trash controls; 36 px of ink (44 px hit
            // area) on any coarse pointer, a tablet above `lg` included.
            className="hover:bg-destructive/10 hover:text-destructive pointer-coarse:size-9"
            onClick={onClear}
          >
            <Trash2 aria-hidden="true" />
          </IconButton>
        </div>
      ) : null}
      <ol className="mt-0.5 space-y-1">
        {queue.map((item, index) => {
          const editable = item.status === "queued";
          const isEditing = editing?.id === item.id;
          const attachments = item.submission.attachments.length;
          return (
            <li
              key={item.id}
              data-testid="composer-queue-item"
              data-status={item.status}
              className="bg-muted/30 flex items-start gap-1.5 rounded-md px-1.5 py-1 text-[12.5px]"
            >
              <span
                data-testid="composer-queue-status"
                className={cn(
                  "mt-0.5 shrink-0 rounded px-1 font-mono text-[10px] uppercase",
                  item.status === "failed" ? "bg-destructive/15 text-destructive-text" : item.status === "running" ? "bg-primary/15" : "bg-muted",
                )}
              >
                {STATUS_TEXT[item.status]}
              </span>
              {isEditing ? (
                <div className="min-w-0 flex-1">
                  <label className="sr-only" htmlFor={`queue-edit-${item.id}`}>
                    Edit queued message
                  </label>
                  <textarea
                    id={`queue-edit-${item.id}`}
                    data-testid="composer-queue-edit"
                    autoFocus
                    value={editing.text}
                    onChange={(event) => setEditing({ id: item.id, text: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        setEditing(null);
                      } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault();
                        save();
                      }
                    }}
                    rows={2}
                    className="border-input bg-background w-full resize-y rounded border px-1 py-0.5 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:text-[12.5px]"
                  />
                  <div className="mt-0.5 flex gap-1">
                    <button type="button" data-testid="composer-queue-save" onClick={save} className="text-primary rounded px-1 text-[12px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                      Save
                    </button>
                    <button type="button" data-testid="composer-queue-cancel" onClick={() => setEditing(null)} className="text-muted-foreground rounded px-1 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <span data-testid="composer-queue-text" className="min-w-0 flex-1 break-words whitespace-pre-wrap line-clamp-3">
                  {item.submission.mode !== "agent" ? (
                    <span className="text-muted-foreground mr-1 font-mono text-[10px] uppercase">{item.submission.mode}</span>
                  ) : null}
                  {item.submission.text}
                  {attachments > 0 ? (
                    <span className="text-muted-foreground"> · {String(attachments)} attached</span>
                  ) : null}
                </span>
              )}
              {editable && !isEditing ? (
                <span className="flex shrink-0 items-center">
                  {onMove !== undefined ? (
                    <>
                      <IconButton testId="composer-queue-up" label="Move up" hint="Send this earlier" disabled={index === 0} onClick={() => onMove(item.id, -1)}>
                        <ChevronUp aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        testId="composer-queue-down"
                        label="Move down"
                        hint="Send this later"
                        disabled={index === queue.length - 1}
                        onClick={() => onMove(item.id, 1)}
                      >
                        <ChevronDown aria-hidden="true" />
                      </IconButton>
                    </>
                  ) : null}
                  {onEdit !== undefined ? (
                    <IconButton testId="composer-queue-edit-button" label="Edit" hint="Edit this queued message" onClick={() => setEditing({ id: item.id, text: item.submission.text })}>
                      <Pencil aria-hidden="true" />
                    </IconButton>
                  ) : null}
                  {onRemove !== undefined ? (
                    <IconButton testId="composer-queue-remove" label="Remove from queue" onClick={() => onRemove(item.id)}>
                      <Trash2 aria-hidden="true" />
                    </IconButton>
                  ) : null}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/* ----------------------------------------------------------- mode selector */

export const MODE_ICONS: Record<ComposerMode, typeof Bot> = {
  agent: Bot,
  plan: ListChecks,
  ask: MessageCircleQuestion,
};

export function ModeSelector({ mode, onChange }: { mode: ComposerMode; onChange: (mode: ComposerMode) => void }): ReactNode {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement | null>(null);
  const id = `composer-mode-${useId().replace(/:/g, "")}`;
  const current = COMPOSER_MODES.find((entry) => entry.mode === mode) ?? COMPOSER_MODES[0]!;
  const Icon = MODE_ICONS[current.mode];
  return (
    <div ref={anchor} className="relative shrink-0">
      <button
        type="button"
        data-testid="composer-mode"
        data-mode={mode}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        // Icon only (user request): the mode's name lives in the accessible name and tooltip.
        aria-label={`Mode: ${current.label}`}
        title={`Mode: ${current.label}. ${current.description}`}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          TOUCH_TARGET_BLOCK,
          "inline-flex h-8 items-center gap-0.5 rounded-full border px-1.5 text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:h-9",
          mode === "agent" ? "text-muted-foreground hover:bg-muted/60" : "border-primary/40 bg-primary/10 text-foreground",
        )}
      >
        <Icon aria-hidden="true" className="size-3.5" />
        <ChevronDown aria-hidden="true" className="size-3" />
      </button>
      <Popover
        id={id}
        title="Mode"
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchor}
        className="top-auto right-auto bottom-full left-0 mt-0 mb-1"
      >
        {open ? (
          <div role="radiogroup" aria-label="Mode" className="space-y-0.5">
            {COMPOSER_MODES.map((entry) => {
              const OptionIcon = MODE_ICONS[entry.mode];
              return (
                <button
                  key={entry.mode}
                  type="button"
                  role="radio"
                  aria-checked={entry.mode === mode}
                  data-testid={`composer-mode-option-${entry.mode}`}
                  onClick={() => {
                    onChange(entry.mode);
                    setOpen(false);
                  }}
                  className={cn(
                    TOUCH_TARGET_BLOCK,
                    "flex w-full items-start gap-2 rounded-md px-1.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                    entry.mode === mode ? "bg-muted" : "hover:bg-muted/60",
                  )}
                >
                  <OptionIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12.5px] font-medium max-lg:text-sm">{entry.label}</span>
                    <span className="text-muted-foreground block text-[11.5px] leading-snug break-words whitespace-normal max-lg:text-xs">{entry.description}</span>
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
      </Popover>
    </div>
  );
}

