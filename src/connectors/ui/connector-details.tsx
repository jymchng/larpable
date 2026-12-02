/**
 * One connector, in full (PRD §5.3, §14.3): overview, the connection's health, its tools with
 * their switches, and every management action — test, refresh, reconnect, disconnect, rename,
 * disable, delete.
 *
 * A connector may have several connections (two accounts on one server). The details view
 * shows one at a time, chosen from a picker, because capabilities and permissions belong to
 * a connection, not to the connector.
 */

import {
  ArrowLeft,
  ExternalLink,
  Loader2,
  Pencil,
  Plug,
  Plus,
  Power,
  RefreshCw,
  Stethoscope,
  Trash2,
  Unplug,
} from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { isCapabilityEnabled, summarizePermissions } from "@/connectors/core/permissions";
import type { ConnectorView } from "@/connectors/core/service";
import type { ConnectorConnection } from "@/connectors/core/types";
import { CapabilityRow } from "@/connectors/ui/connection-dialog";
import { ConnectorIcon } from "@/connectors/ui/connector-icon";
import { useConnectorService, useConnectorsSnapshot } from "@/connectors/ui/context";
import { ConfirmDialog } from "@/connectors/ui/dialog";
import {
  accountLabel,
  AUTH_LABEL,
  CARD_STATE_LABEL,
  cardStateFor,
  errorMessage,
  expiryLabel,
  formatDate,
  liveConnections,
  relativeTimeShort,
  STATUS_LABEL,
  STATUS_TONE,
  validateWebsite,
} from "@/connectors/ui/format";
import { useConnectionActions } from "@/connectors/ui/use-connection-actions";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/components/badge";
import { Button } from "@/ui/components/button";
import { Input } from "@/ui/components/input";
import { StatusDot } from "@/ui/components/status-dot";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

export interface ConnectorDetailsProps {
  connectorId: string;
  onBack: () => void;
  /** Open the connection flow; `replaces` when reconnecting. */
  onConnect: (connectorId: string, replaces?: string) => void;
  onEdit: (connector: ConnectorView) => void;
  /** Preselect this connection. */
  initialConnectionId?: string | null;
  now?: () => number;
}

export function ConnectorDetails({
  connectorId,
  onBack,
  onConnect,
  onEdit,
  initialConnectionId = null,
  now = Date.now,
}: ConnectorDetailsProps): ReactNode {
  const service = useConnectorService();
  const snapshot = useConnectorsSnapshot();
  const connector = snapshot.connectors.find((candidate) => candidate.id === connectorId);
  const connections = liveConnections(snapshot.connections, connectorId);
  const [selectedId, setSelectedId] = useState<string | null>(initialConnectionId);
  const selected = connections.find((connection) => connection.id === selectedId) ?? connections[0] ?? null;
  const [confirm, setConfirm] = useState<"delete" | "disconnect" | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const actions = useConnectionActions();
  const pickerId = useId();

  useEffect(() => {
    if (initialConnectionId !== null) setSelectedId(initialConnectionId);
  }, [initialConnectionId]);

  if (connector === undefined) {
    return (
      <div data-testid="connector-details-missing" className="py-10 text-center">
        <p className="text-[13px]">This connector no longer exists.</p>
        <Button variant="ghost" className={cn("mt-2", TOUCH_TARGET_BLOCK)} onClick={onBack}>
          Back to connectors
        </Button>
      </div>
    );
  }

  const state = cardStateFor(connector, snapshot.connections, snapshot.busy);
  const disabled = connector.disabled === true;

  const runConfirm = async () => {
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      if (confirm === "delete") {
        await service.deleteConnector(connector.id);
        setConfirm(null);
        onBack();
        return;
      }
      if (confirm === "disconnect" && selected !== null) {
        await actions.disconnect(selected.id);
        setConfirm(null);
      }
    } catch (caught) {
      setConfirmError(caught instanceof Error && confirm === "disconnect" ? caught.message : errorMessage(caught));
    } finally {
      setConfirmBusy(false);
    }
  };

  const toggleDisabled = async () => {
    setProblem(null);
    try {
      await service.updateConnector(connector.id, { disabled: !disabled });
    } catch (caught) {
      setProblem(errorMessage(caught));
    }
  };

  return (
    <div data-testid="connector-details" data-connector={connector.id}>
      <button
        type="button"
        data-testid="connector-details-back"
        onClick={onBack}
        className={cn(
          TOUCH_TARGET_BLOCK,
          "text-muted-foreground hover:text-foreground mb-3 inline-flex min-h-7 items-center gap-1 rounded-md text-[12.5px] font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        )}
      >
        <ArrowLeft aria-hidden="true" className="size-3.5" />
        All connectors
      </button>

      <header className="mb-5 flex flex-wrap items-start gap-3">
        <ConnectorIcon id={connector.id} name={connector.name} icon={connector.icon} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="d-display text-foreground text-[1.35rem] leading-tight break-words">{connector.name}</h2>
          <p className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px]">
            <span>{connector.category}</span>
            <span aria-hidden="true">·</span>
            <Badge
              variant={state === "connected" ? "success" : state === "available" || state === "disabled" ? "muted" : "warning"}
              data-testid="connector-details-state"
            >
              {state === "available" ? "Not connected" : CARD_STATE_LABEL[state]}
            </Badge>
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-1.5 sm:w-auto">
          {connections.length === 0 ? (
            <Button
              data-testid="connector-details-connect"
              className={TOUCH_TARGET_BLOCK}
              disabled={disabled}
              onClick={() => onConnect(connector.id)}
            >
              <Plug aria-hidden="true" />
              Connect
            </Button>
          ) : null}
          <Button variant="outline" data-testid="connector-details-edit" className={TOUCH_TARGET_BLOCK} onClick={() => onEdit(connector)}>
            <Pencil aria-hidden="true" />
            Edit
          </Button>
          <Button
            variant="outline"
            data-testid="connector-details-toggle"
            aria-pressed={disabled}
            className={TOUCH_TARGET_BLOCK}
            onClick={() => void toggleDisabled()}
          >
            <Power aria-hidden="true" />
            {disabled ? "Enable" : "Disable"}
          </Button>
          <Button
            variant="outline"
            data-testid="connector-details-delete"
            className={cn(TOUCH_TARGET_BLOCK, "text-destructive-text border-destructive/30 hover:bg-destructive/10")}
            onClick={() => {
              setConfirmError(null);
              setConfirm("delete");
            }}
          >
            <Trash2 aria-hidden="true" />
            Delete
          </Button>
        </div>
      </header>

      {problem !== null ? (
        <p role="alert" className="text-destructive-text mb-3 text-[12.5px]">
          {problem}
        </p>
      ) : null}
      {disabled ? (
        <p data-testid="connector-details-disabled" className="bg-muted/50 text-muted-foreground mb-4 rounded-lg px-3 py-2 text-[12.5px]">
          This connector is disabled. Its settings are kept, but the agent can't use any of its tools until you enable it.
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <Section title="Overview" testId="connector-overview">
          <dl className="space-y-2 text-[12.5px]">
            <Row label="Description">{connector.description.trim().length > 0 ? connector.description : "—"}</Row>
            <Row label="Publisher">{connector.publisher || "—"}</Row>
            <Row label="Website">
              {connector.website !== undefined && connector.website.length > 0 && validateWebsite(connector.website) === null ? (
                <a
                  href={connector.website}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-primary inline-flex items-center gap-0.5 break-all hover:underline"
                >
                  {connector.website}
                  <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
                </a>
              ) : (
                (connector.website ?? "") || "—"
              )}
            </Row>
            <Row label="Server URL">
              <span className="font-mono text-[11.5px] break-all">{connector.serverUrl ?? "—"}</span>
            </Row>
            <Row label="Authentication">{AUTH_LABEL[connector.authentication.type]}</Row>
            <Row label="Status">{state === "available" ? "Not connected" : CARD_STATE_LABEL[state]}</Row>
            <Row label="Added">{formatDate(connector.addedAt)}</Row>
          </dl>
        </Section>

        <div className="space-y-4">
          <Section
            title="Connection"
            testId="connector-connection"
            action={
              connections.length > 0 && !disabled ? (
                <Button size="sm" variant="ghost" className={TOUCH_TARGET_BLOCK} onClick={() => onConnect(connector.id)}>
                  <Plus aria-hidden="true" />
                  Add account
                </Button>
              ) : null
            }
          >
            {selected === null ? (
              <p className="text-muted-foreground text-[12.5px]">
                Not connected. Connect to choose which tools the agent may use.
              </p>
            ) : (
              <>
                {connections.length > 1 ? (
                  <div className="mb-3">
                    <label htmlFor={pickerId} className="mb-1 block text-[12px] font-medium">
                      Account
                    </label>
                    <select
                      id={pickerId}
                      data-testid="connector-details-account"
                      value={selected.id}
                      onChange={(event) => setSelectedId(event.target.value)}
                      className="border-input bg-background h-8 w-full rounded-md border px-2 text-[12.5px] max-lg:h-11 max-lg:text-base pointer-coarse:text-base"
                    >
                      {connections.map((connection) => (
                        <option key={connection.id} value={connection.id}>
                          {accountLabel(connection)}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <ConnectionPanel
                  key={selected.id}
                  connection={selected}
                  busy={snapshot.busy[selected.id]}
                  notice={actions.notices[selected.id]}
                  now={now()}
                  onTest={() => void actions.test(selected.id)}
                  onRefresh={() => void actions.refresh(selected.id)}
                  onReconnect={() => onConnect(connector.id, selected.id)}
                  onDisconnect={() => {
                    setConfirmError(null);
                    setConfirm("disconnect");
                  }}
                  onRename={(label) => service.renameConnection(selected.id, label)}
                />
              </>
            )}
          </Section>

          {selected !== null ? (
            <CapabilitiesSection connection={selected} disabled={disabled} />
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={confirm === "delete"}
        title={`Delete ${connector.name}?`}
        description={
          <>
            This disconnects every account, permanently destroys their stored credentials (revoking them where the
            service allows it) and removes its tools from the agent. This can't be undone.
          </>
        }
        confirmLabel="Delete connector"
        busy={confirmBusy}
        error={confirmError}
        onConfirm={() => void runConfirm()}
        onCancel={() => setConfirm(null)}
        testId="connector-delete-confirm"
      />
      <ConfirmDialog
        open={confirm === "disconnect" && selected !== null}
        title={`Disconnect ${connector.name}?`}
        description={
          <>
            {selected !== null ? `${accountLabel(selected)}: ` : ""}the stored credential is deleted and the agent
            loses these tools in every conversation. You can connect again later.
          </>
        }
        confirmLabel="Disconnect"
        busy={confirmBusy}
        error={confirmError}
        onConfirm={() => void runConfirm()}
        onCancel={() => setConfirm(null)}
        testId="connector-disconnect-confirm"
      />
    </div>
  );
}

function ConnectionPanel({
  connection,
  busy,
  notice,
  now,
  onTest,
  onRefresh,
  onReconnect,
  onDisconnect,
  onRename,
}: {
  connection: ConnectorConnection;
  busy: string | undefined;
  notice: { tone: "success" | "error"; text: string } | undefined;
  now: number;
  onTest: () => void;
  onRefresh: () => void;
  onReconnect: () => void;
  onDisconnect: () => void;
  onRename: (label: string) => Promise<void>;
}): ReactNode {
  const [renaming, setRenaming] = useState(false);
  const [label, setLabel] = useState(connection.label ?? "");
  const [renameError, setRenameError] = useState<string | null>(null);
  const inputId = useId();
  const expiry = expiryLabel(connection.authentication.expiresAt, now);
  const needsReconnect = connection.status === "expired" || connection.status === "error";

  const saveRename = async () => {
    setRenameError(null);
    try {
      await onRename(label.trim());
      setRenaming(false);
    } catch (caught) {
      setRenameError(errorMessage(caught));
    }
  };

  return (
    <div data-testid="connection-panel" data-connection={connection.id}>
      <dl className="space-y-2 text-[12.5px]">
        <Row label="Account">
          <span data-testid="connection-panel-account">
            {connection.account.name}
            {connection.account.email !== undefined && connection.account.email !== connection.account.name
              ? ` (${connection.account.email})`
              : ""}
          </span>
        </Row>
        <Row label="Name">
          {renaming ? (
            <form
              className="flex flex-wrap items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                void saveRename();
              }}
            >
              <label htmlFor={inputId} className="sr-only">
                Connection name
              </label>
              <Input
                id={inputId}
                data-testid="connection-rename-input"
                autoFocus
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                className="h-7 max-w-[14rem] max-lg:h-9 max-lg:text-base"
              />
              <Button size="sm" type="submit" data-testid="connection-rename-save" className={TOUCH_TARGET_BLOCK}>
                Save
              </Button>
              <Button size="sm" variant="ghost" className={TOUCH_TARGET_BLOCK} onClick={() => setRenaming(false)}>
                Cancel
              </Button>
              {renameError !== null ? (
                <span role="alert" className="text-destructive-text w-full text-[11.5px]">
                  {renameError}
                </span>
              ) : null}
            </form>
          ) : (
            <span className="inline-flex items-center gap-1">
              {connection.label !== undefined && connection.label.length > 0 ? connection.label : <span className="text-muted-foreground">—</span>}
              <button
                type="button"
                data-testid="connection-rename"
                aria-label="Rename connection"
                onClick={() => {
                  setLabel(connection.label ?? "");
                  setRenaming(true);
                }}
                className="text-muted-foreground hover:text-foreground tap-target inline-flex size-6 items-center justify-center rounded outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <Pencil aria-hidden="true" className="size-3" />
              </button>
            </span>
          )}
        </Row>
        <Row label="Health">
          <span className="inline-flex flex-wrap items-center gap-1.5" data-testid="connection-panel-status">
            <StatusDot tone={STATUS_TONE[connection.status]} label={STATUS_LABEL[connection.status]} />
            {STATUS_LABEL[connection.status]}
            {expiry !== null ? <span className="text-muted-foreground">· {expiry}</span> : null}
          </span>
          {connection.lastError !== undefined && connection.status !== "connected" ? (
            <span className="text-destructive-text mt-0.5 block text-[12px]" data-testid="connection-panel-error">
              {connection.lastError}
            </span>
          ) : null}
        </Row>
        <Row label="Authentication">{AUTH_LABEL[connection.authentication.type]}</Row>
        {connection.authentication.scopes !== undefined && connection.authentication.scopes.length > 0 ? (
          <Row label="Authorized scopes">
            <span className="flex flex-wrap gap-1">
              {connection.authentication.scopes.map((scope) => (
                <code key={scope} className="bg-muted rounded px-1 text-[11px]">
                  {scope}
                </code>
              ))}
            </span>
          </Row>
        ) : null}
        <Row label="Connected">{formatDate(connection.connectedAt)}</Row>
        <Row label="Last used">{relativeTimeShort(connection.lastUsedAt, now)}</Row>
        <Row label="Last checked">{relativeTimeShort(connection.lastCheckedAt, now)}</Row>
      </dl>

      <div className="mt-3 flex flex-wrap gap-1.5">
        <Button size="sm" variant="outline" data-testid="connection-test" className={TOUCH_TARGET_BLOCK} disabled={busy !== undefined} onClick={onTest}>
          {busy === "testing" ? <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <Stethoscope aria-hidden="true" />}
          {busy === "testing" ? "Testing…" : "Test connection"}
        </Button>
        <Button size="sm" variant="outline" data-testid="connection-refresh" className={TOUCH_TARGET_BLOCK} disabled={busy !== undefined} onClick={onRefresh}>
          <RefreshCw aria-hidden="true" className={busy === "refreshing" ? "animate-spin motion-reduce:animate-none" : undefined} />
          {busy === "refreshing" ? "Refreshing…" : "Refresh tools"}
        </Button>
        <Button
          size="sm"
          variant={needsReconnect ? "default" : "outline"}
          data-testid="connection-reconnect"
          className={TOUCH_TARGET_BLOCK}
          disabled={busy !== undefined}
          onClick={onReconnect}
        >
          <Plug aria-hidden="true" />
          Reconnect
        </Button>
        <Button
          size="sm"
          variant="outline"
          data-testid="connection-disconnect"
          className={cn(TOUCH_TARGET_BLOCK, "text-destructive-text border-destructive/30 hover:bg-destructive/10")}
          disabled={busy !== undefined}
          onClick={onDisconnect}
        >
          <Unplug aria-hidden="true" />
          {busy === "disconnecting" ? "Disconnecting…" : "Disconnect"}
        </Button>
      </div>
      {notice !== undefined ? (
        <p
          role={notice.tone === "error" ? "alert" : "status"}
          data-testid="connection-notice"
          className={cn("mt-2 text-[12px]", notice.tone === "error" ? "text-destructive-text" : "text-success-text")}
        >
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}

function CapabilitiesSection({ connection, disabled }: { connection: ConnectorConnection; disabled: boolean }): ReactNode {
  const service = useConnectorService();
  const snapshot = useConnectorsSnapshot();
  const permissions = snapshot.permissions[connection.id];
  const [error, setError] = useState<string | null>(null);
  const summary = summarizePermissions(connection.capabilities, permissions);

  const toggle = async (capability: string, enabled: boolean) => {
    setError(null);
    try {
      await service.setCapabilityEnabled(connection.id, capability, enabled);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  return (
    <Section
      title="Capabilities"
      testId="connector-capabilities"
      subtitle={
        connection.capabilities.length === 0
          ? "No tools discovered."
          : `${String(summary.enabled)} of ${String(summary.total)} tools enabled${
              summary.needApproval > 0 ? ` · ${String(summary.needApproval)} need approval` : ""
            }`
      }
    >
      {error !== null ? (
        <p role="alert" className="text-destructive-text mb-2 text-[12px]">
          {error}
        </p>
      ) : null}
      {connection.capabilities.length > 0 ? (
        <ul className="-mx-3 divide-y border-y sm:mx-0 sm:rounded-lg sm:border" aria-label="Tools">
          {connection.capabilities.map((capability) => (
            <CapabilityRow
              key={capability.name}
              capability={capability}
              checked={isCapabilityEnabled(permissions, capability)}
              disabled={disabled}
              onChange={(enabled) => void toggle(capability.name, enabled)}
            />
          ))}
        </ul>
      ) : null}
      {connection.capabilitiesRefreshedAt !== undefined ? (
        <p className="text-muted-foreground mt-2 text-[11px]">Tools last refreshed {formatDate(connection.capabilitiesRefreshedAt)}.</p>
      ) : null}
    </Section>
  );
}

function Section({
  title,
  subtitle,
  action,
  testId,
  children,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  testId: string;
  children: ReactNode;
}): ReactNode {
  return (
    <section data-testid={testId} aria-label={title} className="bg-card rounded-xl border p-3 shadow-xs sm:p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div>
          <h3 className="text-role-meta">{title}</h3>
          {subtitle !== undefined ? <p className="text-muted-foreground text-[12px]">{subtitle}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}
