/**
 * One connector in the directory (PRD §5.1): icon, name, description, category, status, and
 * the one action its state allows.
 *
 * The card distinguishes *the connector* (a server the user added) from *a connection* (an
 * authenticated account on it) — "Do not confuse an available connector with an authenticated
 * connection" — so an added-but-unconnected server says "Connect", never "Connected".
 */

import { AlertTriangle, Check, ChevronRight, Loader2, Plug, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";

import type { ConnectorView } from "@/connectors/core/service";
import { ConnectorIcon } from "@/connectors/ui/connector-icon";
import { CARD_STATE_LABEL, type ConnectorCardState } from "@/connectors/ui/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/components/badge";
import { Button } from "@/ui/components/button";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

export interface ConnectorCardProps {
  connector: ConnectorView;
  state: ConnectorCardState;
  /** How many live connections it has (shown when more than one). */
  connectionCount: number;
  onOpen: (connectorId: string) => void;
  onConnect: (connectorId: string) => void;
  /** Reconnect the connection that needs it. */
  onReconnect: (connectorId: string) => void;
}

export function ConnectorCard({
  connector,
  state,
  connectionCount,
  onOpen,
  onConnect,
  onReconnect,
}: ConnectorCardProps): ReactNode {
  const titleId = `connector-card-${connector.id}-title`;
  return (
    <li
      data-testid="connector-card"
      data-connector={connector.id}
      data-state={state}
      aria-labelledby={titleId}
      className={cn(
        "bg-card group relative flex flex-col gap-2 rounded-xl border p-3 shadow-xs transition-colors",
        "hover:border-foreground/15 focus-within:border-foreground/20",
        state === "disabled" && "opacity-70",
      )}
    >
      <div className="flex items-start gap-2.5">
        <ConnectorIcon id={connector.id} name={connector.name} icon={connector.icon} size="md" />
        <div className="min-w-0 flex-1">
          {/* The whole title is the "learn more" action: it opens the details view. */}
          <button
            type="button"
            id={titleId}
            data-testid="connector-card-open"
            onClick={() => onOpen(connector.id)}
            className="flex max-w-full items-center gap-0.5 rounded text-left text-[13.5px] font-semibold outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span className="truncate">{connector.name}</span>
            <ChevronRight aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
          </button>
          <p className="text-muted-foreground truncate text-[11px]">{connector.category}</p>
        </div>
      </div>

      <p className="text-muted-foreground line-clamp-2 min-h-[2.5em] text-[12px] leading-snug">
        {connector.description.trim().length > 0 ? connector.description : "No description."}
      </p>

      <div className="mt-auto flex items-center justify-between gap-2">
        <span className="text-muted-foreground truncate text-[11px]">
          {connectionCount > 1 ? `${String(connectionCount)} accounts` : connector.serverUrl !== undefined ? hostOf(connector.serverUrl) : ""}
        </span>
        <CardAction
          connector={connector}
          state={state}
          onOpen={onOpen}
          onConnect={onConnect}
          onReconnect={onReconnect}
        />
      </div>
    </li>
  );
}

function CardAction({
  connector,
  state,
  onOpen,
  onConnect,
  onReconnect,
}: Pick<ConnectorCardProps, "connector" | "state" | "onOpen" | "onConnect" | "onReconnect">): ReactNode {
  const label = CARD_STATE_LABEL[state];
  switch (state) {
    case "available":
      return (
        <Button
          size="sm"
          variant="secondary"
          data-testid="connector-card-action"
          aria-label={`Connect ${connector.name}`}
          className={TOUCH_TARGET_BLOCK}
          onClick={() => onConnect(connector.id)}
        >
          <Plug aria-hidden="true" />
          {label}
        </Button>
      );
    case "connected":
      return (
        <Badge variant="success" data-testid="connector-card-status">
          <Check aria-hidden="true" />
          {label}
        </Badge>
      );
    case "connecting":
      return (
        <Button size="sm" variant="ghost" disabled data-testid="connector-card-action" className={TOUCH_TARGET_BLOCK}>
          <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
          {label}
        </Button>
      );
    case "auth_required":
      return (
        <Button
          size="sm"
          variant="outline"
          data-testid="connector-card-action"
          aria-label={`Reconnect ${connector.name}`}
          className={cn(TOUCH_TARGET_BLOCK, "border-warning/40")}
          onClick={() => onReconnect(connector.id)}
        >
          <RefreshCw aria-hidden="true" />
          {label}
        </Button>
      );
    case "error":
      return (
        <Button
          size="sm"
          variant="outline"
          data-testid="connector-card-action"
          aria-label={`${connector.name}: attention required. Open details`}
          className={cn(TOUCH_TARGET_BLOCK, "border-destructive/40 text-destructive-text")}
          onClick={() => onOpen(connector.id)}
        >
          <AlertTriangle aria-hidden="true" />
          {label}
        </Button>
      );
    case "disabled":
      return (
        <Badge variant="muted" data-testid="connector-card-status">
          {label}
        </Badge>
      );
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
