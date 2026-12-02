/**
 * The Ports panel (PRD 07 §4.5) and the new-port notice (§11.1 step 6).
 *
 * The panel lists what discovery found in the workspace — port, command, status — and offers
 * the two actions Phase 1 can honour: **Open in Browser** (the Larpable preview, through the
 * port gateway) and **Copy URL** (`http://localhost:<port>/`, the address the user would type).
 * Only HTTP ports get Open: a database is listed so the user can see it, never offered as a page
 * ("do not expose arbitrary TCP services as HTTP previews").
 *
 * It lives in a popover off the preview's device row, because that is where the browser is:
 * the row that sizes the frame also chooses what it shows. On a phone the Tools stage has a
 * Ports row that switches to the Preview stage and opens it (the `openPorts` intent).
 */

import { Copy, ExternalLink, Network, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import type { WorkspacePort } from "@/ports/registry";
import { Popover } from "@/ui/components/popover";
import { IconButton } from "@/ui/components/icon-button";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";
import { useWorkspaceIntents } from "@/workspace/intents";
import { cn } from "@/lib/utils";

/** The address a port is copied as: what the user would type, never the gateway's route. */
export function localUrlFor(port: number, path = "/"): string {
  return `http://localhost:${String(port)}${path.startsWith("/") ? path : `/${path}`}`;
}

/** The status word a row shows. */
export function portStatusLabel(port: WorkspacePort): string {
  switch (port.status) {
    case "starting":
      return "Starting";
    case "ready":
      return port.protocol === "http" ? "Ready" : "Listening";
    case "unavailable":
      return "Unavailable";
  }
}

/** Only a ready HTTP port is a page. */
export function canOpenPort(port: WorkspacePort): boolean {
  return port.status === "ready" && port.protocol === "http";
}

/**
 * The port a new-port notice should announce, from a batch of lifecycle events: a port that
 * just *became* a ready HTTP service (opened, restarted, or a probe that just answered).
 */
export function newlyReadyHttpPort(
  events: readonly { type: string; port: WorkspacePort; previous?: WorkspacePort }[],
): WorkspacePort | null {
  for (const event of events) {
    if (event.type === "port.closed") continue;
    if (!canOpenPort(event.port)) continue;
    const before = event.previous;
    if (event.type === "port.opened" || event.type === "port.changed" || before === undefined || !canOpenPort(before)) {
      return event.port;
    }
  }
  return null;
}

export interface PortsListProps {
  ports: readonly WorkspacePort[];
  onOpen: (port: number) => void;
  onCopy: (port: number) => void;
  /** Why there is no list at all (no machine), instead of "no ports". */
  unavailableReason?: string | null;
}

export function PortsList({ ports, onOpen, onCopy, unavailableReason }: PortsListProps): ReactNode {
  if (unavailableReason !== undefined && unavailableReason !== null) {
    return (
      <p data-testid="ports-unavailable" className="text-muted-foreground px-1 py-1 text-[12px]">
        {unavailableReason}
      </p>
    );
  }
  if (ports.length === 0) {
    return (
      <div data-testid="ports-empty" className="px-1 py-1">
        <p className="text-[12.5px] font-medium">No ports yet</p>
        <p className="text-muted-foreground mt-0.5 text-[11.5px]">
          Start a server in the terminal — for example{" "}
          <code className="bg-muted/60 rounded px-1 font-mono text-[11px]">bun run dev -- --port 3000</code> — and it
          appears here within a few seconds.
        </p>
      </div>
    );
  }
  return (
    <ul data-testid="ports-list" aria-label="Workspace ports" className="flex flex-col gap-0.5">
      {ports.map((port) => {
        const openable = canOpenPort(port);
        return (
          <li
            key={port.id}
            data-testid="port-row"
            data-port={String(port.port)}
            data-status={port.status}
            data-protocol={port.protocol}
            className="flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-accent/40"
          >
            <span className="w-12 shrink-0 font-mono text-[12.5px] font-medium tabular-nums">{port.port}</span>
            <span className="min-w-0 flex-1">
              <span
                className="text-muted-foreground block truncate font-mono text-[11px]"
                title={port.command ?? "Command unknown"}
              >
                {port.command ?? "—"}
              </span>
              <span
                data-testid="port-status"
                className={cn(
                  "block text-[11px]",
                  port.status === "ready" && "text-success",
                  port.status === "starting" && "text-warning",
                  port.status === "unavailable" && "text-muted-foreground",
                )}
              >
                {portStatusLabel(port)}
                {port.protocol !== "unknown" ? ` · ${port.protocol.toUpperCase()}` : ""}
              </span>
            </span>
            <IconButton
              testId="port-open"
              label={`Open localhost:${String(port.port)} in the browser`}
              hint={openable ? "Open in Browser" : "Only a ready HTTP server can be opened"}
              tone="run"
              disabled={!openable}
              onClick={() => onOpen(port.port)}
            >
              <ExternalLink aria-hidden="true" />
            </IconButton>
            <IconButton
              testId="port-copy"
              label={`Copy ${localUrlFor(port.port)}`}
              hint="Copy URL"
              tone="muted"
              onClick={() => onCopy(port.port)}
            >
              <Copy aria-hidden="true" />
            </IconButton>
          </li>
        );
      })}
    </ul>
  );
}

export interface PortsMenuProps extends PortsListProps {
  /** Rendered beside the trigger's icon: the count of open HTTP ports. */
  className?: string;
}

/** The device-row trigger and its popover. Opens itself on the `openPorts` intent. */
export function PortsMenu({ ports, onOpen, onCopy, unavailableReason, className }: PortsMenuProps): ReactNode {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  const intents = useWorkspaceIntents();
  useEffect(() => {
    if (intents === null) return undefined;
    return intents.subscribe((intent) => {
      if (intent.type === "openPorts") setOpen(true);
    });
  }, [intents]);
  const ready = ports.filter(canOpenPort).length;

  return (
    <div ref={anchor} className={cn("relative", className)}>
      <IconButton
        testId="preview-ports"
        label={ready > 0 ? `Ports, ${String(ready)} ready` : "Ports"}
        hint="Servers listening in this workspace"
        tone="nav"
        aria-expanded={open}
        aria-controls="preview-ports-popover"
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        <Network aria-hidden="true" />
      </IconButton>
      {ready > 0 ? (
        <span
          aria-hidden="true"
          data-testid="preview-ports-count"
          className="bg-primary text-primary-foreground pointer-events-none absolute -top-0.5 -right-0.5 min-w-3.5 rounded-full px-0.5 text-center text-[9px] leading-3.5 font-semibold"
        >
          {ready}
        </span>
      ) : null}
      {/* Hung from the trigger's *left* edge: the trigger is the first control of the device row,
          so the popover's default right alignment put most of it off-screen on a phone. */}
      <Popover
        id="preview-ports-popover"
        title="Ports"
        open={open}
        onClose={close}
        anchorRef={anchor}
        className="right-auto left-0"
      >
        <PortsList
          ports={ports}
          unavailableReason={unavailableReason}
          onCopy={onCopy}
          onOpen={(port) => {
            setOpen(false);
            onOpen(port);
          }}
        />
      </Popover>
    </div>
  );
}

export interface PortNoticeProps {
  port: number;
  onOpen: () => void;
  onDismiss: () => void;
}

/** "Port 3000 is ready — Open": one row above the frame, gone on Open or ×. */
export function PortNotice({ port, onOpen, onDismiss }: PortNoticeProps): ReactNode {
  return (
    <div
      data-testid="port-notice"
      data-port={String(port)}
      role="status"
      className="bg-primary/5 flex items-center gap-1.5 border-b px-2 py-0.5 text-[12.5px]"
    >
      <Network aria-hidden="true" className="text-primary size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        Port <span className="font-mono font-medium">{port}</span> is ready
      </span>
      <button
        type="button"
        data-testid="port-notice-open"
        onClick={onOpen}
        className={cn(
          TOUCH_TARGET_BLOCK,
          "text-primary rounded-full px-2 py-0.5 text-[12.5px] font-medium outline-none hover:bg-primary/10 focus-visible:ring-[3px] focus-visible:ring-ring/50",
        )}
      >
        Open
      </button>
      <IconButton testId="port-notice-dismiss" label="Dismiss" tone="muted" onClick={onDismiss}>
        <X aria-hidden="true" />
      </IconButton>
    </div>
  );
}
