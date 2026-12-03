/**
 * The Ports panel (PRD 07 §4.5) and the new-port notice (§11.1 step 6).
 *
 * The panel lists what discovery found in the workspace — port, command, status — and offers
 * the §4.5 actions:
 *
 * - **Open in Browser**: the Larpable preview, through the port gateway.
 * - **Open in New Tab**: the same gateway route (`/__preview__/port-<n>/`) as a real browser tab.
 *   `public/preview-sw.js` answers a *top-level navigation* to a port route exactly as it answers
 *   the frame's: `portRouteOf` matches any request URL in its scope, the tab is remembered as a
 *   port client (`resultingClientId`, so its root-absolute subresources are routed too), and the
 *   request is forwarded to whichever Larpable tab owns the kernel. So the URL is genuinely served
 *   on this origin while a Larpable tab with the machine is open; when none is, the worker answers
 *   with its own "No Larpable tab is serving the workspace's ports" page rather than the app.
 *   It is opened with `noopener,noreferrer`, so the guest page gets no handle on this window.
 *   Disabled, with the reason as its hint, while the gateway is not installed. The tab shares this
 *   app's origin exactly as the preview frame does (`preview/sandbox.ts` states that cost); it
 *   gains no storage access the frame lacks, and a separate preview origin remains the real fix.
 * - **Copy URL**: `http://localhost:<port>/`, the address the user would type.
 * - **Inspect process**: an inline detail under the row — pid, command, status, protocol,
 *   detected and last-checked times — and from there **Stop process**: only when discovery knows
 *   a valid pid, and only after an explicit confirmation step. The kill is `stopPortProcess`
 *   (`src/ports/stop.ts`), which re-checks that the pid still owns the port before signalling.
 *
 * Only HTTP ports get the two Opens: a database is listed (and can be inspected and stopped),
 * never offered as a page ("do not expose arbitrary TCP services as HTTP previews").
 *
 * It lives in a popover off the preview's device row, because that is where the browser is:
 * the row that sizes the frame also chooses what it shows. On a phone the Tools stage has a
 * Ports row that switches to the Preview stage and opens it (the `openPorts` intent).
 */

import { AppWindow, CircleStop, Copy, Info, Network, SquareArrowOutUpRight, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { portRouteUrl } from "@/gateway/port-route";
import type { WorkspacePort } from "@/ports/registry";
import { parseStoppablePid } from "@/ports/stop";
import { Button } from "@/ui/components/button";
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

/** The absolute gateway URL a port opens at in a new tab (`https://app/__preview__/port-3000/`). */
export function newTabUrlFor(port: number, origin: string): string {
  return new URL(portRouteUrl(port, "/"), origin).href;
}

/**
 * Open a port's gateway route in a real browser tab. `noopener,noreferrer`: the guest page gets
 * neither `window.opener` nor a `Referer` into the app. Must run inside the click's user
 * activation (no `await` before it), or the browser treats it as a pop-up and blocks it.
 */
export function openPortInNewTab(
  port: number,
  open: (url: string, target: string, features: string) => unknown = (url, target, features) =>
    window.open(url, target, features),
  origin: string = window.location.origin,
): string {
  const url = newTabUrlFor(port, origin);
  open(url, "_blank", "noopener,noreferrer");
  return url;
}

/** A timestamp for the Inspect detail: local clock time, with the ISO instant as its machine value. */
export function formatPortTime(ms: number | undefined): { label: string; iso: string } | null {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  return { label: date.toLocaleTimeString(), iso: date.toISOString() };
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
  /** Open in New Tab. Without it the action is not offered. */
  onOpenInNewTab?: (port: number) => void;
  /** Why no port can open in a new tab right now (the gateway is not running), or null. */
  newTabUnavailableReason?: string | null;
  /**
   * Stop the process that owns a port: SIGTERM to the `pid` the user confirmed. Resolves when the
   * attempt is over; announcing the outcome is the caller's. Without it Stop is not offered.
   */
  onStop?: (port: number, pid: string) => Promise<unknown> | void;
  /** Why there is no list at all (no machine), instead of "no ports". */
  unavailableReason?: string | null;
}

/** A confirmation is for one port *and* one pid: if the owner changes meanwhile, it lapses. */
interface PendingStop {
  id: string;
  pid: string;
}

const NOT_A_PAGE = "Only a ready HTTP server can be opened";

export function PortsList({
  ports,
  onOpen,
  onCopy,
  onOpenInNewTab,
  newTabUnavailableReason,
  onStop,
  unavailableReason,
}: PortsListProps): ReactNode {
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<PendingStop | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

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

  const confirmStop = (port: WorkspacePort, pid: string) => {
    if (onStop === undefined) return;
    setStopping(port.id);
    void Promise.resolve()
      .then(() => onStop(port.port, pid))
      .catch(() => undefined)
      .finally(() => {
        if (!mounted.current) return;
        setStopping((current) => (current === port.id ? null : current));
        setConfirming((current) => (current?.id === port.id ? null : current));
      });
  };

  return (
    <ul data-testid="ports-list" aria-label="Workspace ports" className="flex flex-col gap-0.5">
      {ports.map((port) => {
        const openable = canOpenPort(port);
        const address = `localhost:${String(port.port)}`;
        const newTabReason = !openable
          ? NOT_A_PAGE
          : newTabUnavailableReason !== undefined && newTabUnavailableReason !== null
            ? newTabUnavailableReason
            : null;
        const expanded = inspecting === port.id;
        const detailId = `port-detail-${String(port.port)}`;
        const pid = parseStoppablePid(port.processId) === null ? null : (port.processId ?? null);
        const pendingStop = confirming !== null && confirming.id === port.id && confirming.pid === pid;
        const isStopping = stopping === port.id;
        const detected = formatPortTime(port.detectedAt);
        const checked = formatPortTime(port.lastCheckedAt);
        const protocolLabel = port.protocol === "unknown" ? "not HTTP" : port.protocol.toUpperCase();
        return (
          <li
            key={port.id}
            data-testid="port-row"
            data-port={String(port.port)}
            data-status={port.status}
            data-protocol={port.protocol}
            className="flex min-w-0 flex-col"
          >
            <div className="flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-accent/40">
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
                label={`Open ${address} in the browser`}
                hint={openable ? "Open in Browser" : NOT_A_PAGE}
                tone="run"
                disabled={!openable}
                onClick={() => onOpen(port.port)}
              >
                <AppWindow aria-hidden="true" />
              </IconButton>
              {onOpenInNewTab !== undefined ? (
                <IconButton
                  testId="port-open-tab"
                  label={`Open ${address} in a new tab`}
                  hint={newTabReason ?? "Open in New Tab"}
                  tone="nav"
                  disabled={newTabReason !== null}
                  onClick={() => onOpenInNewTab(port.port)}
                >
                  <SquareArrowOutUpRight aria-hidden="true" />
                </IconButton>
              ) : null}
              <IconButton
                testId="port-copy"
                label={`Copy ${localUrlFor(port.port)}`}
                hint="Copy URL"
                tone="muted"
                onClick={() => onCopy(port.port)}
              >
                <Copy aria-hidden="true" />
              </IconButton>
              <IconButton
                testId="port-inspect"
                label={`Inspect the process on port ${String(port.port)}`}
                hint="Inspect process"
                tone="nav"
                aria-expanded={expanded}
                aria-controls={detailId}
                className={cn(expanded && "bg-accent")}
                onClick={() => {
                  setInspecting(expanded ? null : port.id);
                  setConfirming(null);
                }}
              >
                <Info aria-hidden="true" />
              </IconButton>
            </div>
            {expanded ? (
              <div
                id={detailId}
                data-testid="port-detail"
                className="bg-muted/40 mx-1 mb-1 rounded-md px-2 py-1.5 text-[11.5px]"
              >
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5">
                  <dt className="text-muted-foreground">PID</dt>
                  <dd data-testid="port-detail-pid" className="font-mono tabular-nums">
                    {port.processId ?? "Unknown"}
                  </dd>
                  <dt className="text-muted-foreground">Command</dt>
                  <dd data-testid="port-detail-command" className="font-mono break-all">
                    {port.command ?? "Unknown"}
                  </dd>
                  <dt className="text-muted-foreground">Status</dt>
                  <dd data-testid="port-detail-status">
                    {portStatusLabel(port)} · {protocolLabel}
                  </dd>
                  <dt className="text-muted-foreground">Detected</dt>
                  <dd data-testid="port-detail-detected">
                    {detected === null ? "—" : <time dateTime={detected.iso}>{detected.label}</time>}
                  </dd>
                  <dt className="text-muted-foreground">Last checked</dt>
                  <dd data-testid="port-detail-checked">
                    {checked === null ? "—" : <time dateTime={checked.iso}>{checked.label}</time>}
                  </dd>
                </dl>
                {onStop === undefined ? null : pid === null ? (
                  <p data-testid="port-stop-unknown" className="text-muted-foreground mt-1.5">
                    The owning process is not known, so it cannot be stopped from here.
                  </p>
                ) : pendingStop ? (
                  <div
                    data-testid="port-stop-confirm"
                    role="group"
                    aria-label={`Confirm stopping process ${pid}`}
                    className="mt-1.5 flex flex-wrap items-center gap-1.5"
                  >
                    <span className="min-w-0 flex-1">
                      Send SIGTERM to process <span className="font-mono">{pid}</span>? Port {port.port} stops
                      serving.
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      data-testid="port-stop-confirm-yes"
                      disabled={isStopping}
                      onClick={() => confirmStop(port, pid)}
                    >
                      {isStopping ? "Stopping…" : "Stop"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="port-stop-cancel"
                      disabled={isStopping}
                      onClick={() => setConfirming(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="port-stop"
                    className="text-destructive hover:text-destructive mt-1.5"
                    onClick={() => setConfirming({ id: port.id, pid })}
                  >
                    <CircleStop aria-hidden="true" />
                    Stop process
                  </Button>
                )}
              </div>
            ) : null}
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
export function PortsMenu({ ports, onOpen, className, ...actions }: PortsMenuProps): ReactNode {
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
          {...actions}
          ports={ports}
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
