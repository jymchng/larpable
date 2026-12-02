/**
 * Recent connector activity (PRD §19): what the agent called, where, for which conversation,
 * how long it took, whether it worked and whether it was approved.
 *
 * The audit events carry no payloads by construction (`AuditEvent` has no field for one), so
 * there is nothing sensitive to redact here — the view only joins ids to names.
 */

import { Check, Trash2, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { ApprovalStatus, AuditEvent } from "@/connectors/core/types";
import { ConnectorIcon } from "@/connectors/ui/connector-icon";
import { useConnectorService, useConnectorsSnapshot } from "@/connectors/ui/context";
import { ConfirmDialog } from "@/connectors/ui/dialog";
import { errorMessage, formatDuration } from "@/connectors/ui/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/components/badge";
import { Button } from "@/ui/components/button";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

const APPROVAL_LABEL: Record<ApprovalStatus, string> = {
  not_required: "Not required",
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
};

export interface ActivityLogProps {
  /** Turn a session id into something a person recognises (a project name). */
  sessionLabel?: (sessionId: string) => string;
}

export function ActivityLog({ sessionLabel = (id) => id }: ActivityLogProps): ReactNode {
  const service = useConnectorService();
  const snapshot = useConnectorsSnapshot();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connector = (id: string) => snapshot.connectors.find((candidate) => candidate.id === id);
  const toolTitle = (event: AuditEvent) => {
    const connection = snapshot.connections.find((candidate) => candidate.id === event.connectionId);
    return connection?.capabilities.find((capability) => capability.name === event.capability)?.title ?? event.capability;
  };

  const clear = async () => {
    setBusy(true);
    setError(null);
    try {
      await service.clearAudit();
      setConfirm(false);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  if (snapshot.audit.length === 0) {
    return (
      <div data-testid="activity-empty" className="bg-card/60 rounded-xl border border-dashed px-4 py-10 text-center">
        <p className="text-[13.5px] font-medium">No activity yet</p>
        <p className="text-muted-foreground mx-auto mt-1 max-w-[46ch] text-[12.5px]">
          Every time the agent uses a connector, the call is recorded here — never its credentials or the data it sent.
        </p>
      </div>
    );
  }

  return (
    <div data-testid="activity-log">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-muted-foreground text-[12px]">
          {snapshot.audit.length === 1 ? "1 recent call" : `${String(snapshot.audit.length)} recent calls`}, newest first.
        </p>
        <Button
          size="sm"
          variant="ghost"
          data-testid="activity-clear"
          className={TOUCH_TARGET_BLOCK}
          onClick={() => {
            setError(null);
            setConfirm(true);
          }}
        >
          <Trash2 aria-hidden="true" />
          Clear
        </Button>
      </div>

      {/* A table from `md` up; stacked rows on a phone, where seven columns do not fit. */}
      <div className="bg-card hidden overflow-x-auto rounded-xl border md:block">
        <table className="w-full text-left text-[12px]" data-testid="activity-table">
          <caption className="sr-only">Connector activity</caption>
          <thead className="text-muted-foreground border-b text-[11px]">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Time</th>
              <th scope="col" className="px-3 py-2 font-medium">Connector</th>
              <th scope="col" className="px-3 py-2 font-medium">Tool</th>
              <th scope="col" className="px-3 py-2 font-medium">Conversation</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Duration</th>
              <th scope="col" className="px-3 py-2 font-medium">Result</th>
              <th scope="col" className="px-3 py-2 font-medium">Approval</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {snapshot.audit.map((event) => {
              const owner = connector(event.connectorId);
              return (
                <tr key={event.id} data-testid="activity-row" data-ok={event.ok ? "true" : "false"}>
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                    <time dateTime={new Date(event.timestamp).toISOString()}>{new Date(event.timestamp).toLocaleString()}</time>
                  </td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center gap-1.5">
                      <ConnectorIcon id={event.connectorId} name={owner?.name ?? "?"} icon={owner?.icon} size="xs" />
                      {owner?.name ?? "Removed connector"}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <span className="block">{toolTitle(event)}</span>
                    <span className="text-muted-foreground font-mono text-[10.5px]">{event.capability}</span>
                  </td>
                  <td className="text-muted-foreground max-w-[10rem] truncate px-3 py-2">{sessionLabel(event.sessionId)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatDuration(event.durationMs)}</td>
                  <td className="px-3 py-2"><ResultBadge event={event} /></td>
                  <td className="px-3 py-2"><ApprovalBadge status={event.approval} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="space-y-1.5 md:hidden" aria-label="Connector activity">
        {snapshot.audit.map((event) => {
          const owner = connector(event.connectorId);
          return (
            <li key={event.id} data-testid="activity-item" className="bg-card rounded-xl border px-3 py-2">
              <div className="flex items-center gap-2">
                <ConnectorIcon id={event.connectorId} name={owner?.name ?? "?"} icon={owner?.icon} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium">
                    {owner?.name ?? "Removed connector"} · {toolTitle(event)}
                  </p>
                  <p className="text-muted-foreground truncate text-[11.5px] tabular-nums">
                    {new Date(event.timestamp).toLocaleString()} · {formatDuration(event.durationMs)} · {sessionLabel(event.sessionId)}
                  </p>
                </div>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                <ResultBadge event={event} />
                <ApprovalBadge status={event.approval} />
              </div>
            </li>
          );
        })}
      </ul>

      <ConfirmDialog
        open={confirm}
        title="Clear connector activity?"
        description="The recent activity list is emptied. Connections and their settings are not affected."
        confirmLabel="Clear activity"
        busy={busy}
        error={error}
        onConfirm={() => void clear()}
        onCancel={() => setConfirm(false)}
        testId="activity-clear-confirm"
      />
    </div>
  );
}

function ResultBadge({ event }: { event: AuditEvent }): ReactNode {
  return event.ok ? (
    <Badge variant="success" data-testid="activity-result">
      <Check aria-hidden="true" />
      Succeeded
    </Badge>
  ) : (
    <Badge variant="outline" data-testid="activity-result" className="border-destructive/40 text-destructive-text">
      <X aria-hidden="true" />
      Failed{event.errorCode !== undefined ? ` · ${humanCode(event.errorCode)}` : ""}
    </Badge>
  );
}

function ApprovalBadge({ status }: { status: ApprovalStatus }): ReactNode {
  return (
    <Badge
      variant={status === "approved" ? "secondary" : status === "rejected" ? "outline" : "muted"}
      data-testid="activity-approval"
      className={cn(status === "rejected" && "border-destructive/40 text-destructive-text")}
    >
      {status === "not_required" ? "No approval needed" : APPROVAL_LABEL[status]}
    </Badge>
  );
}

function humanCode(code: string): string {
  return code.toLowerCase().replace(/_/g, " ");
}
