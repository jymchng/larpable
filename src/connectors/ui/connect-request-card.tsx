/**
 * "The agent needs X connected" (PRD §16.2): the direct action to open its connection flow,
 * rendered in the conversation where the agent asked.
 *
 * Connect opens the connection dialog right here — the user should not have to leave the chat
 * to grant access — and "Open Connectors" goes to the connector's details for anything more.
 */

import { Plug } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { ConnectRequest } from "@/connectors/core/types";
import { ConnectionDialog } from "@/connectors/ui/connection-dialog";
import { ConnectorIcon } from "@/connectors/ui/connector-icon";
import { useConnectorService, useConnectorsSnapshot, useConnectorUi } from "@/connectors/ui/context";
import { liveConnections } from "@/connectors/ui/format";
import { Button } from "@/ui/components/button";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

export function ConnectRequestCard({ request }: { request: ConnectRequest }): ReactNode {
  const service = useConnectorService();
  const snapshot = useConnectorsSnapshot();
  const { openConnectors } = useConnectorUi();
  const [connecting, setConnecting] = useState(false);
  const connector = snapshot.connectors.find((candidate) => candidate.id === request.connectorId);
  const reconnect = liveConnections(snapshot.connections, request.connectorId).find(
    (connection) => connection.status === "expired" || connection.status === "error",
  );
  const canConnect = connector !== undefined && connector.disabled !== true;

  return (
    <div
      role="group"
      aria-label={`Connect ${request.connectorName}`}
      data-testid="connect-request-card"
      data-request={request.id}
      className="bg-card rounded-xl border p-3 shadow-sm"
    >
      <div className="flex items-start gap-2.5">
        <ConnectorIcon id={request.connectorId} name={request.connectorName} icon={connector?.icon} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold">
            {reconnect !== undefined ? `Reconnect ${request.connectorName}` : `Connect ${request.connectorName}`}
          </p>
          <p data-testid="connect-request-reason" className="text-muted-foreground mt-0.5 text-[12.5px] break-words">
            {request.reason}
          </p>
          {connector?.disabled === true ? (
            <p className="text-muted-foreground mt-0.5 text-[12px]">This connector is disabled. Enable it in Connectors first.</p>
          ) : null}
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap justify-end gap-2">
        <Button
          variant="ghost"
          data-testid="connect-request-dismiss"
          className={TOUCH_TARGET_BLOCK}
          onClick={() => service.dismissConnectRequest(request.id)}
        >
          Dismiss
        </Button>
        {openConnectors !== null ? (
          <Button
            variant="outline"
            data-testid="connect-request-open"
            className={TOUCH_TARGET_BLOCK}
            onClick={() => openConnectors(connector === undefined ? {} : { connectorId: request.connectorId })}
          >
            Open Connectors
          </Button>
        ) : null}
        {canConnect ? (
          <Button data-testid="connect-request-connect" className={TOUCH_TARGET_BLOCK} onClick={() => setConnecting(true)}>
            <Plug aria-hidden="true" />
            {reconnect !== undefined ? "Reconnect" : "Connect"}
          </Button>
        ) : null}
      </div>
      {connector !== undefined ? (
        <ConnectionDialog
          open={connecting}
          connector={connector}
          replaces={reconnect?.id ?? null}
          onClose={() => setConnecting(false)}
          onConnected={() => service.dismissConnectRequest(request.id)}
        />
      ) : null}
    </div>
  );
}
