/**
 * Connected apps (PRD §5.2): every authenticated connection, with its health, how it
 * authenticated, when it was last used, its tools and permission summary, and the actions —
 * details, manage permissions, reconnect, test, refresh, disconnect.
 *
 * Disconnect asks first: it deletes the credential and the agent loses the tools at once.
 */

import { Loader2, Plug, RefreshCw, Settings2, Stethoscope, Unplug } from "lucide-react";
import { useState, type ReactNode } from "react";

import { summarizePermissions } from "@/connectors/core/permissions";
import type { ConnectorConnection } from "@/connectors/core/types";
import { ConnectorIcon } from "@/connectors/ui/connector-icon";
import { useConnectorsSnapshot } from "@/connectors/ui/context";
import { ConfirmDialog } from "@/connectors/ui/dialog";
import {
  accountLabel,
  AUTH_LABEL,
  relativeTimeShort,
  STATUS_LABEL,
  STATUS_TONE,
} from "@/connectors/ui/format";
import { useConnectionActions } from "@/connectors/ui/use-connection-actions";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/components/button";
import { StatusDot } from "@/ui/components/status-dot";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

export interface ConnectedAppsProps {
  onOpenDetails: (connectorId: string, connectionId: string) => void;
  onReconnect: (connectorId: string, connectionId: string) => void;
  onBrowse: () => void;
  now?: () => number;
}

/** "5 of 7 tools enabled · 2 need approval". */
export function permissionSummaryText(summary: { enabled: number; total: number; needApproval: number }): string {
  if (summary.total === 0) return "No tools";
  const base = `${String(summary.enabled)} of ${String(summary.total)} tools enabled`;
  return summary.needApproval > 0 ? `${base} · ${String(summary.needApproval)} need approval` : base;
}

export function ConnectedApps({ onOpenDetails, onReconnect, onBrowse, now = Date.now }: ConnectedAppsProps): ReactNode {
  const snapshot = useConnectorsSnapshot();
  const actions = useConnectionActions();
  const [confirming, setConfirming] = useState<ConnectorConnection | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const connections = snapshot.connections.filter((connection) => connection.status !== "disconnected");
  const connectorFor = (id: string) => snapshot.connectors.find((connector) => connector.id === id);

  if (connections.length === 0) {
    return (
      <div data-testid="connected-apps-empty" className="bg-card/60 rounded-xl border border-dashed px-4 py-10 text-center">
        <p className="text-[13.5px] font-medium">No connected apps yet</p>
        <p className="text-muted-foreground mx-auto mt-1 max-w-[46ch] text-[12.5px]">
          When you connect a connector, its account shows up here with its health and the tools the agent may use.
        </p>
        <Button variant="secondary" size="sm" className={cn("mt-3", TOUCH_TARGET_BLOCK)} onClick={onBrowse}>
          Browse connectors
        </Button>
      </div>
    );
  }

  const disconnect = async () => {
    if (confirming === null) return;
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      await actions.disconnect(confirming.id);
      setConfirming(null);
    } catch (caught) {
      setConfirmError(caught instanceof Error ? caught.message : "Something went wrong. Try again.");
    } finally {
      setConfirmBusy(false);
    }
  };

  const ordered = [...connections].sort((a, b) => (b.lastUsedAt ?? b.connectedAt) - (a.lastUsedAt ?? a.connectedAt));
  const confirmingConnector = confirming === null ? undefined : connectorFor(confirming.connectorId);

  return (
    <div data-testid="connected-apps">
      <ul className="space-y-2" aria-label="Connected apps">
        {ordered.map((connection) => {
          const connector = connectorFor(connection.connectorId);
          const name = connector?.name ?? "Removed connector";
          const summary = summarizePermissions(connection.capabilities, snapshot.permissions[connection.id]);
          const busy = snapshot.busy[connection.id];
          const notice = actions.notices[connection.id];
          const needsReconnect = connection.status === "expired" || connection.status === "error";
          return (
            <li
              key={connection.id}
              data-testid="connected-app"
              data-connection={connection.id}
              data-status={connection.status}
              className="bg-card rounded-xl border p-3 shadow-xs"
            >
              <div className="flex flex-wrap items-start gap-3">
                <ConnectorIcon id={connection.connectorId} name={name} icon={connector?.icon} size="md" />
                <div className="min-w-0 flex-[1_1_12rem]">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <button
                      type="button"
                      data-testid="connected-app-open"
                      onClick={() => onOpenDetails(connection.connectorId, connection.id)}
                      className="truncate rounded text-left text-[13.5px] font-semibold outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      {name}
                    </button>
                    <span className="inline-flex items-center gap-1 text-[11.5px]" data-testid="connected-app-status">
                      <StatusDot tone={STATUS_TONE[connection.status]} label={STATUS_LABEL[connection.status]} />
                      {STATUS_LABEL[connection.status]}
                    </span>
                    {connector?.disabled === true ? (
                      <span className="text-muted-foreground text-[11.5px]">· Connector disabled</span>
                    ) : null}
                  </div>
                  <p className="text-muted-foreground truncate text-[12px]" data-testid="connected-app-account">
                    {accountLabel(connection)}
                  </p>
                  <p className="text-muted-foreground mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[11.5px]">
                    <span>{AUTH_LABEL[connection.authentication.type]}</span>
                    <span aria-hidden="true">·</span>
                    <span>Last used {relativeTimeShort(connection.lastUsedAt, now())}</span>
                    <span aria-hidden="true">·</span>
                    <span data-testid="connected-app-summary">{permissionSummaryText(summary)}</span>
                  </p>
                  {connection.lastError !== undefined && connection.status !== "connected" ? (
                    <p className="text-destructive-text mt-1 text-[12px]">{connection.lastError}</p>
                  ) : null}
                </div>
                <div className="flex w-full flex-wrap gap-1 sm:w-auto sm:justify-end">
                  {needsReconnect ? (
                    <Button
                      size="sm"
                      data-testid="connected-app-reconnect"
                      className={TOUCH_TARGET_BLOCK}
                      disabled={busy !== undefined}
                      onClick={() => onReconnect(connection.connectorId, connection.id)}
                    >
                      <Plug aria-hidden="true" />
                      Reconnect
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="connected-app-permissions"
                    className={TOUCH_TARGET_BLOCK}
                    onClick={() => onOpenDetails(connection.connectorId, connection.id)}
                  >
                    <Settings2 aria-hidden="true" />
                    Manage
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="connected-app-test"
                    aria-label={`Test the ${name} connection`}
                    className={TOUCH_TARGET_BLOCK}
                    disabled={busy !== undefined}
                    onClick={() => void actions.test(connection.id)}
                  >
                    {busy === "testing" ? <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <Stethoscope aria-hidden="true" />}
                    Test
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="connected-app-refresh"
                    aria-label={`Refresh the ${name} tools`}
                    className={TOUCH_TARGET_BLOCK}
                    disabled={busy !== undefined}
                    onClick={() => void actions.refresh(connection.id)}
                  >
                    <RefreshCw aria-hidden="true" className={busy === "refreshing" ? "animate-spin motion-reduce:animate-none" : undefined} />
                    Refresh
                  </Button>
                  {!needsReconnect ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="connected-app-reconnect"
                      aria-label={`Reconnect ${name}`}
                      className={TOUCH_TARGET_BLOCK}
                      disabled={busy !== undefined}
                      onClick={() => onReconnect(connection.connectorId, connection.id)}
                    >
                      <Plug aria-hidden="true" />
                      Reconnect
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="connected-app-disconnect"
                    aria-label={`Disconnect ${name}`}
                    className={cn(TOUCH_TARGET_BLOCK, "text-destructive-text hover:bg-destructive/10")}
                    disabled={busy !== undefined}
                    onClick={() => {
                      setConfirmError(null);
                      setConfirming(connection);
                    }}
                  >
                    <Unplug aria-hidden="true" />
                    Disconnect
                  </Button>
                </div>
              </div>
              {notice !== undefined ? (
                <p
                  role={notice.tone === "error" ? "alert" : "status"}
                  data-testid="connected-app-notice"
                  className={cn("mt-2 text-[12px]", notice.tone === "error" ? "text-destructive-text" : "text-success-text")}
                >
                  {notice.text}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>

      <ConfirmDialog
        open={confirming !== null}
        title={`Disconnect ${confirmingConnector?.name ?? "this app"}?`}
        description={
          confirming === null
            ? ""
            : `${accountLabel(confirming)}: the stored credential is deleted and the agent loses these tools in every conversation. You can connect again later.`
        }
        confirmLabel="Disconnect"
        busy={confirmBusy}
        error={confirmError}
        onConfirm={() => void disconnect()}
        onCancel={() => setConfirming(null)}
        testId="connected-app-disconnect-confirm"
      />
    </div>
  );
}
