/**
 * The composer's connector control (PRD §11.3, §16.1): a plug button showing how many
 * connectors this conversation can use, opening a list with one switch per connection.
 *
 * - A switch is `setSessionConnectionEnabled(sessionId, connectionId, on)`: it changes *this*
 *   conversation only, which is the per-session selection the PRD asks for.
 * - A connection that cannot be used (connector disabled, authentication expired, an error,
 *   still connecting) is listed greyed out with the reason, and its switch is disabled —
 *   "available" is never confused with "usable".
 * - Connectors that have no connection yet are listed too, with a way to connect them.
 *
 * A laptop gets an anchored popover; a phone gets a bottom sheet, the app's own pattern for
 * the same choice (`project-selector.tsx`). Outside a provider it renders nothing, so the
 * composer works unchanged wherever there is no connector service.
 */

import { Plug, Settings2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { isSessionConnectionEnabled, summarizePermissions } from "@/connectors/core/permissions";
import type { ConnectorsSnapshot } from "@/connectors/core/service";
import type { ConnectorConnection } from "@/connectors/core/types";
import { ConnectorIcon } from "@/connectors/ui/connector-icon";
import { useConnectorUi, useOptionalConnectorService, useOptionalConnectorsSnapshot } from "@/connectors/ui/context";
import { accountLabel, errorMessage, liveConnections, STATUS_LABEL } from "@/connectors/ui/format";
import { Switch } from "@/connectors/ui/switch";
import { cn } from "@/lib/utils";
import { Popover } from "@/ui/components/popover";
import { Sheet } from "@/ui/components/sheet";
import { useMediaQuery } from "@/ui/use-media-query";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

/** Why a connection cannot be switched on, or null when it can. */
export function unusableReason(snapshot: ConnectorsSnapshot, connection: ConnectorConnection): string | null {
  const connector = snapshot.connectors.find((candidate) => candidate.id === connection.connectorId);
  if (connector === undefined) return "Connector removed";
  if (connector.disabled === true) return "Connector disabled";
  if (connection.status !== "connected") return STATUS_LABEL[connection.status];
  return null;
}

/** The connections this session can use right now. */
export function activeConnectionCount(snapshot: ConnectorsSnapshot, sessionId: string): number {
  const session = snapshot.sessions[sessionId];
  return snapshot.connections.filter(
    (connection) =>
      connection.status !== "disconnected" &&
      unusableReason(snapshot, connection) === null &&
      isSessionConnectionEnabled(session, connection.id),
  ).length;
}

export interface ComposerConnectorsProps {
  /** Overrides the provider's session id. */
  sessionId?: string | null;
  className?: string;
}

export function ComposerConnectors({ sessionId: sessionProp, className }: ComposerConnectorsProps): ReactNode {
  const service = useOptionalConnectorService();
  const snapshot = useOptionalConnectorsSnapshot();
  const ui = useConnectorUi();
  const sessionId = sessionProp ?? ui.sessionId;
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement | null>(null);
  const wide = useMediaQuery("(min-width: 1024px)");

  if (service === null || snapshot === null || sessionId === null) return null;

  const active = activeConnectionCount(snapshot, sessionId);
  const label = active === 1 ? "1 connector active in this conversation" : `${String(active)} connectors active in this conversation`;
  const body = (
    <ConnectorSwitchList
      snapshot={snapshot}
      sessionId={sessionId}
      onManage={
        ui.openConnectors === null
          ? null
          : (connectorId?: string) => {
              setOpen(false);
              ui.openConnectors?.(connectorId === undefined ? undefined : { connectorId, connect: true });
            }
      }
      onToggle={(connectionId, enabled) => service.setSessionConnectionEnabled(sessionId, connectionId, enabled)}
    />
  );

  return (
    <div ref={anchor} className={cn("relative shrink-0", className)}>
      <button
        type="button"
        data-testid="composer-connectors"
        aria-label={`Connectors: ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={label}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          TOUCH_TARGET_BLOCK,
          "inline-flex h-8 items-center gap-1 rounded-full border px-2 text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:h-9",
          active > 0 ? "border-primary/40 bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted/60",
        )}
      >
        <Plug aria-hidden="true" className="size-3.5" />
        <span data-testid="composer-connectors-count" className="tabular-nums">
          {active}
        </span>
      </button>
      {wide ? (
        <Popover
          id="composer-connectors-popover"
          title="Connectors"
          open={open}
          onClose={() => setOpen(false)}
          anchorRef={anchor}
          className="top-auto right-auto bottom-full left-0 mt-0 mb-1"
        >
          {open ? body : null}
        </Popover>
      ) : (
        <Sheet title="Connectors" open={open} onClose={() => setOpen(false)} anchorRef={anchor}>
          {body}
        </Sheet>
      )}
    </div>
  );
}

function ConnectorSwitchList({
  snapshot,
  sessionId,
  onToggle,
  onManage,
}: {
  snapshot: ConnectorsSnapshot;
  sessionId: string;
  onToggle: (connectionId: string, enabled: boolean) => Promise<void>;
  onManage: ((connectorId?: string) => void) | null;
}): ReactNode {
  const [error, setError] = useState<string | null>(null);
  const session = snapshot.sessions[sessionId];
  const rows = snapshot.connectors.flatMap((connector) => {
    const connections = liveConnections(snapshot.connections, connector.id);
    if (connections.length === 0) return [{ connector, connection: null as ConnectorConnection | null }];
    return connections.map((connection) => ({ connector, connection }));
  });
  // Usable first, then the rest, each alphabetical.
  rows.sort((a, b) => {
    const usable = (row: (typeof rows)[number]) =>
      row.connection !== null && unusableReason(snapshot, row.connection) === null ? 0 : 1;
    return usable(a) - usable(b) || a.connector.name.localeCompare(b.connector.name);
  });

  const toggle = async (connectionId: string, enabled: boolean) => {
    setError(null);
    try {
      await onToggle(connectionId, enabled);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  return (
    <div data-testid="composer-connectors-list" className="space-y-1">
      <p className="text-muted-foreground px-1 text-[11.5px]">Choose what the agent may use in this conversation.</p>
      {rows.length === 0 ? (
        <p className="text-muted-foreground px-1 py-3 text-[12.5px]">
          No connectors yet. Add an MCP server in Connectors to let the agent use another service.
        </p>
      ) : (
        <ul className="divide-y">
          {rows.map(({ connector, connection }) => {
            if (connection === null) {
              return (
                <li
                  key={connector.id}
                  data-testid="composer-connector-row"
                  data-usable="false"
                  className="flex items-center gap-2 px-1 py-2 opacity-60"
                >
                  <ConnectorIcon id={connector.id} name={connector.name} icon={connector.icon} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium">{connector.name}</span>
                    <span className="text-muted-foreground block text-[11px]">
                      {connector.disabled === true ? "Connector disabled" : "Not connected"}
                    </span>
                  </span>
                  {onManage !== null && connector.disabled !== true ? (
                    <button
                      type="button"
                      onClick={() => onManage(connector.id)}
                      className="text-primary tap-target rounded px-1 text-[12px] font-medium outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      Connect
                    </button>
                  ) : null}
                </li>
              );
            }
            const reason = unusableReason(snapshot, connection);
            const sessionOn = isSessionConnectionEnabled(session, connection.id);
            const summary = summarizePermissions(connection.capabilities, snapshot.permissions[connection.id]);
            const name = connection.label !== undefined && connection.label.length > 0 ? `${connector.name} · ${connection.label}` : connector.name;
            return (
              <li
                key={connection.id}
                data-testid="composer-connector-row"
                data-connection={connection.id}
                data-usable={reason === null ? "true" : "false"}
                className={cn("flex items-center gap-2 px-1 py-2", reason !== null && "opacity-60")}
              >
                <ConnectorIcon id={connector.id} name={connector.name} icon={connector.icon} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-medium">{name}</span>
                  <span className="text-muted-foreground block truncate text-[11px]">
                    {reason ?? `${accountLabel({ account: connection.account })} · ${String(summary.enabled)} ${summary.enabled === 1 ? "tool" : "tools"}`}
                  </span>
                </span>
                <Switch
                  checked={reason === null && sessionOn}
                  disabled={reason !== null}
                  onCheckedChange={(next) => void toggle(connection.id, next)}
                  label={`Use ${name} in this conversation`}
                  testId="composer-connector-switch"
                />
              </li>
            );
          })}
        </ul>
      )}
      {error !== null ? (
        <p role="alert" className="text-destructive-text px-1 text-[12px]">
          {error}
        </p>
      ) : null}
      {onManage !== null ? (
        <button
          type="button"
          data-testid="composer-connectors-manage"
          onClick={() => onManage()}
          className={cn(
            TOUCH_TARGET_BLOCK,
            "text-muted-foreground hover:text-foreground hover:bg-muted/60 mt-1 flex min-h-8 w-full items-center gap-1.5 rounded-md border-t px-1 pt-1 text-left text-[12.5px] font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
          )}
        >
          <Settings2 aria-hidden="true" className="size-3.5" />
          Manage connectors
        </button>
      ) : null}
    </div>
  );
}
