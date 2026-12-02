/**
 * The Explorer's dialogs (PRD 06 §6.4): name entry (new file, new folder, rename), move/copy
 * destination, and the unsaved-changes warning. No `window.prompt` or `window.confirm`: these
 * ride the shared modal layer through the connector UI's `Dialog`, so focus is trapped, Escape
 * dismisses, and focus returns to the control that opened them.
 *
 * Each dialog validates before it calls back and shows the service's refusal inline (a name
 * collision is a sentence under the field, not a toast the user has to correlate).
 */

import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { Button } from "@/ui/components/button";
import { Input } from "@/ui/components/input";
import { Dialog } from "@/connectors/ui/dialog";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";
import { validateName } from "@/ui/explorer/paths";
import { resolveDestination } from "@/ui/explorer/operations";
import type { WorkspaceEntryKind } from "@/workspace/types";

/** Resolve to an error sentence to keep the dialog open, or null when done. */
type Submit<T> = (value: T) => Promise<string | null>;

export interface NameDialogProps {
  open: boolean;
  title: string;
  description?: ReactNode;
  label: string;
  initial?: string;
  confirmLabel: string;
  onSubmit: Submit<string>;
  onClose: () => void;
  testId?: string;
}

export function NameDialog({ open, title, description, label, initial = "", confirmLabel, onSubmit, onClose, testId = "explorer-name-dialog" }: NameDialogProps): ReactNode {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    setValue(initial);
    setError(null);
    setBusy(false);
  }, [open, initial]);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const problem = validateName(value);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setBusy(true);
    const failure = await onSubmit(value.trim());
    setBusy(false);
    if (failure !== null) setError(failure);
  };

  return (
    <Dialog
      open={open}
      title={title}
      {...(description === undefined ? {} : { description })}
      onClose={onClose}
      size="sm"
      testId={testId}
      footer={
        <>
          <Button variant="ghost" className={TOUCH_TARGET_BLOCK} data-testid={`${testId}-cancel`} onClick={onClose}>
            Cancel
          </Button>
          <Button className={TOUCH_TARGET_BLOCK} data-testid={`${testId}-confirm`} disabled={busy} onClick={() => void submit()}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form onSubmit={(event) => void submit(event)} className="space-y-1.5 pt-1">
        <label htmlFor={`${id}-name`} className="text-[12.5px] font-medium">
          {label}
        </label>
        <Input
          id={`${id}-name`}
          data-autofocus=""
          data-testid={`${testId}-input`}
          value={value}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : `${id}-error`}
          onChange={(event) => {
            setValue(event.currentTarget.value);
            setError(null);
          }}
          onFocus={(event) => {
            // Select the stem, not the extension: renaming `App.tsx` usually keeps `.tsx`.
            const dot = event.currentTarget.value.lastIndexOf(".");
            event.currentTarget.setSelectionRange(0, dot > 0 ? dot : event.currentTarget.value.length);
          }}
          className="font-mono max-lg:h-9"
        />
        {error !== null ? (
          <p id={`${id}-error`} role="alert" data-testid={`${testId}-error`} className="text-destructive text-[12px]">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

export interface MoveDialogProps {
  open: boolean;
  mode: "move" | "copy";
  source: string;
  kind: WorkspaceEntryKind;
  /** Known folders, for the suggestion list. */
  directories: readonly string[];
  initialDirectory: string;
  onSubmit: Submit<string>;
  onClose: () => void;
}

export function MoveDialog({ open, mode, source, kind, directories, initialDirectory, onSubmit, onClose }: MoveDialogProps): ReactNode {
  const sourceName = source.slice(source.lastIndexOf("/") + 1);
  const [directory, setDirectory] = useState(initialDirectory);
  const [name, setName] = useState(sourceName);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const testId = "explorer-move-dialog";

  useEffect(() => {
    if (!open) return;
    setDirectory(initialDirectory);
    setName(sourceName);
    setError(null);
    setBusy(false);
  }, [open, initialDirectory, sourceName]);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const resolved = resolveDestination(source, directory, name, kind);
    if ("error" in resolved) {
      setError(resolved.error);
      return;
    }
    setBusy(true);
    const failure = await onSubmit(resolved.path);
    setBusy(false);
    if (failure !== null) setError(failure);
  };

  const verb = mode === "move" ? "Move" : "Copy";
  const suggestions = directories.filter((candidate) => kind !== "directory" || !(candidate === source || candidate.startsWith(`${source}/`)));

  return (
    <Dialog
      open={open}
      title={`${verb} ${sourceName}`}
      description={<span className="font-mono">{source}</span>}
      onClose={onClose}
      size="md"
      testId={testId}
      footer={
        <>
          <Button variant="ghost" className={TOUCH_TARGET_BLOCK} data-testid={`${testId}-cancel`} onClick={onClose}>
            Cancel
          </Button>
          <Button className={TOUCH_TARGET_BLOCK} data-testid={`${testId}-confirm`} disabled={busy} onClick={() => void submit()}>
            {verb}
          </Button>
        </>
      }
    >
      <form onSubmit={(event) => void submit(event)} className="space-y-2 pt-1">
        <div className="space-y-1">
          <label htmlFor={`${id}-dir`} className="text-[12.5px] font-medium">
            Destination folder <span className="text-muted-foreground font-normal">(empty for the workspace root)</span>
          </label>
          <Input
            id={`${id}-dir`}
            data-autofocus=""
            data-testid={`${testId}-directory`}
            value={directory}
            list={`${id}-dirs`}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setDirectory(event.currentTarget.value);
              setError(null);
            }}
            className="font-mono max-lg:h-9"
          />
          <datalist id={`${id}-dirs`}>
            {suggestions.map((candidate) => (
              <option key={candidate} value={candidate} />
            ))}
          </datalist>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-name`} className="text-[12.5px] font-medium">
            Name
          </label>
          <Input
            id={`${id}-name`}
            data-testid={`${testId}-name`}
            value={name}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setName(event.currentTarget.value);
              setError(null);
            }}
            className="font-mono max-lg:h-9"
          />
        </div>
        {suggestions.length > 0 ? (
          <div className="space-y-1">
            <p className="text-muted-foreground text-[11.5px]">Known folders</p>
            <ul className="max-h-36 space-y-px overflow-y-auto rounded-md border p-1" aria-label="Known folders">
              {suggestions.slice(0, 200).map((candidate) => (
                <li key={candidate || "(root)"}>
                  <button
                    type="button"
                    data-testid="explorer-move-suggestion"
                    data-path={candidate}
                    onClick={() => {
                      setDirectory(candidate);
                      setError(null);
                    }}
                    className="hover:bg-accent w-full truncate rounded px-2 py-1 text-left font-mono text-[12px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:min-h-11"
                  >
                    {candidate === "" ? "/ (workspace root)" : candidate}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {error !== null ? (
          <p role="alert" data-testid={`${testId}-error`} className="text-destructive text-[12px]">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

export interface UnsavedDialogProps {
  open: boolean;
  /** The dirty files among those being closed. */
  paths: readonly string[];
  /** Offered only when there is exactly one file and it can be saved. */
  onSave?: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}

export function UnsavedDialog({ open, paths, onSave, onDiscard, onCancel }: UnsavedDialogProps): ReactNode {
  const testId = "explorer-unsaved-dialog";
  const single = paths.length === 1;
  return (
    <Dialog
      open={open}
      role="alertdialog"
      title={single ? "Discard unsaved changes?" : `Discard unsaved changes in ${String(paths.length)} files?`}
      description={
        single
          ? `"${paths[0] ?? ""}" has edits that are not saved to the workspace. Closing the tab discards them.`
          : "These files have edits that are not saved to the workspace. Closing their tabs discards them."
      }
      onClose={onCancel}
      size="sm"
      testId={testId}
      footer={
        <>
          <Button variant="ghost" data-autofocus="" className={TOUCH_TARGET_BLOCK} data-testid={`${testId}-cancel`} onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" className={TOUCH_TARGET_BLOCK} data-testid={`${testId}-discard`} onClick={onDiscard}>
            Discard changes
          </Button>
          {onSave !== undefined ? (
            <Button className={TOUCH_TARGET_BLOCK} data-testid={`${testId}-save`} onClick={onSave}>
              Save and close
            </Button>
          ) : null}
        </>
      }
    >
      {!single ? (
        <ul className="space-y-0.5 pt-1">
          {paths.map((path) => (
            <li key={path} className="truncate font-mono text-[12px]">
              {path}
            </li>
          ))}
        </ul>
      ) : undefined}
    </Dialog>
  );
}
