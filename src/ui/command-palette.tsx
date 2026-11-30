/**
 * The command palette (UI PRD §16.1).
 *
 * Power users get one place that names every application action worth a shortcut, and the
 * PRD's rule for it is blunt: "Commands must invoke actual application actions. Do not
 * advertise unavailable commands." So the list is the caller's array — App builds it from
 * the callbacks that exist — and a command can mark itself `available: false`, which
 * removes it from the list rather than rendering a grey row.
 *
 * The interaction is a standard combobox dialog: type to filter, arrows to move, Enter to
 * run, Escape to close, and the filter resets every time the palette opens so the next
 * invocation starts clean.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface CommandDef {
  id: string;
  label: string;
  /** The section the command sorts under, e.g. "Navigate", "Workspace". */
  group: string;
  /** The shortcut as the user would type it, shown in the row. No shortcut, no text. */
  shortcut?: string;
  /** Extra words the filter matches, never shown. */
  keywords?: string;
  /** False removes the command from the palette entirely (never advertise unavailable). */
  available?: boolean;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  commands: readonly CommandDef[];
}

export function CommandPalette({ open, onClose, commands }: CommandPaletteProps): ReactNode {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);

  // Fresh start on every open: the last search was about the last task.
  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const runnable = commands.filter((command) => command.available !== false);
    if (needle.length === 0) return runnable;
    return runnable.filter((command) =>
      `${command.label} ${command.group} ${command.keywords ?? ""}`.toLowerCase().includes(needle),
    );
  }, [commands, query]);

  // Keep the active row inside the filtered list as the query narrows it.
  useEffect(() => {
    setActive((current) => (current >= filtered.length ? Math.max(0, filtered.length - 1) : current));
  }, [filtered.length]);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  if (!open) return null;

  const runCommand = (index: number): void => {
    const command = filtered[index];
    if (command === undefined) return;
    onClose();
    command.run();
  };

  const grouped: { group: string; commands: { command: CommandDef; index: number }[] }[] = [];
  filtered.forEach((command, index) => {
    const bucket = grouped.find((entry) => entry.group === command.group);
    if (bucket === undefined) grouped.push({ group: command.group, commands: [{ command, index }] });
    else bucket.commands.push({ command, index });
  });

  return (
    <div
      data-testid="command-palette-overlay"
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/40 px-4 pt-[12vh]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        data-testid="command-palette"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((current) => Math.min(current + 1, filtered.length - 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((current) => Math.max(0, current - 1));
          } else if (event.key === "Enter") {
            event.preventDefault();
            runCommand(active);
          }
        }}
        className="bg-popover text-popover-foreground w-full max-w-lg overflow-hidden rounded-xl border shadow-lg"
      >
        <input
          ref={input}
          data-testid="command-palette-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Type a command…"
          aria-label="Search commands"
          role="combobox"
          aria-expanded="true"
          aria-controls="command-palette-list"
          aria-activedescendant={filtered[active] !== undefined ? `command-option-${filtered[active]!.id}` : undefined}
          autoComplete="off"
          spellCheck={false}
          className="text-foreground placeholder:text-muted-foreground w-full border-b px-3 py-2.5 text-[13px] outline-none"
        />
        <ul
          id="command-palette-list"
          role="listbox"
          aria-label="Commands"
          data-testid="command-palette-list"
          className="max-h-[46vh] overflow-y-auto p-1"
        >
          {grouped.map((bucket) => (
            <li key={bucket.group} role="presentation">
              <div className="text-muted-foreground px-2 pb-0.5 pt-1.5 text-[10px] font-semibold tracking-[0.1em] uppercase">
                {bucket.group}
              </div>
              <ul role="presentation">
                {bucket.commands.map(({ command, index }) => (
                  <li key={command.id} role="presentation">
                    <button
                      type="button"
                      id={`command-option-${command.id}`}
                      role="option"
                      aria-selected={index === active}
                      data-testid={`command-${command.id}`}
                      onMouseMove={() => setActive(index)}
                      onClick={() => runCommand(index)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none",
                        index === active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{command.label}</span>
                      {command.shortcut !== undefined ? (
                        <kbd className="text-muted-foreground shrink-0 font-mono text-[10.5px]">
                          {command.shortcut}
                        </kbd>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
          {filtered.length === 0 ? (
            <li
              role="presentation"
              data-testid="command-palette-empty"
              className="text-muted-foreground px-2 py-3 text-[12.5px]"
            >
              No command matches “{query}”.
            </li>
          ) : null}
        </ul>
      </div>
    </div>
  );
}
