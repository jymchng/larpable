/**
 * The approval card (PRD §11.4, §16.4): rendered inside the conversation when the agent wants
 * to run a consequential operation, and the agent waits until the user answers.
 *
 * It shows everything the PRD lists — application, account, operation, target, the important
 * parameters, the expected consequence — and offers exactly two answers. The card is an
 * inline `alertdialog` (it interrupts the run and asks a question) but not a modal one: it does
 * not steal focus from the prompt box, it announces itself through its role, and Tab reaches
 * Reject before Approve so the safe answer is the first one a keyboard meets.
 *
 * Only this UI can resolve an approval (`service.resolveApproval`); nothing the agent produces
 * reaches that method.
 */

import { ShieldAlert } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import type { ApprovalRequest } from "@/connectors/core/types";
import { ConnectorIcon } from "@/connectors/ui/connector-icon";
import { useConnectorService, useConnectorsSnapshot } from "@/connectors/ui/context";
import { PERMISSION_LABEL } from "@/connectors/ui/format";
import { Badge } from "@/ui/components/badge";
import { Button } from "@/ui/components/button";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

export function ApprovalCard({ approval }: { approval: ApprovalRequest }): ReactNode {
  const service = useConnectorService();
  const snapshot = useConnectorsSnapshot();
  const icon = snapshot.connectors.find((connector) => connector.id === approval.connectorId)?.icon;
  const ids = useId();
  const [answered, setAnswered] = useState(false);

  const answer = (decision: "approved" | "rejected") => {
    if (answered) return;
    setAnswered(true);
    service.resolveApproval(approval.id, decision);
  };

  return (
    <div
      role="alertdialog"
      aria-modal="false"
      aria-labelledby={`${ids}-title`}
      aria-describedby={`${ids}-consequence`}
      data-testid="approval-card"
      data-approval={approval.id}
      className="border-warning/40 bg-card rounded-xl border p-3 shadow-sm"
    >
      <div className="flex items-start gap-2.5">
        <ConnectorIcon id={approval.connectorId} name={approval.connectorName} icon={icon} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="text-warning-text flex items-center gap-1 text-[11px] font-semibold tracking-[0.08em] uppercase">
            <ShieldAlert aria-hidden="true" className="size-3.5" />
            Approval needed
          </p>
          <h3 id={`${ids}-title`} className="mt-0.5 text-[13.5px] font-semibold break-words">
            {approval.connectorName} wants to {lowerFirst(approval.operation)}
          </h3>
        </div>
      </div>

      <dl className="mt-2 grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-[12.5px]">
        <dt className="text-muted-foreground">Application</dt>
        <dd data-testid="approval-application">{approval.connectorName}</dd>
        <dt className="text-muted-foreground">Account</dt>
        <dd data-testid="approval-account" className="break-words">{approval.accountLabel}</dd>
        <dt className="text-muted-foreground">Operation</dt>
        <dd data-testid="approval-operation" className="flex flex-wrap items-center gap-1">
          {approval.operation}
          <Badge variant="outline">{PERMISSION_LABEL[approval.permission]}</Badge>
        </dd>
        {approval.target !== undefined && approval.target.length > 0 ? (
          <>
            <dt className="text-muted-foreground">Target</dt>
            <dd data-testid="approval-target" className="break-words">{approval.target}</dd>
          </>
        ) : null}
      </dl>

      {approval.parameters.length > 0 ? (
        <div className="mt-2">
          <p className="text-muted-foreground text-[11.5px] font-medium">Parameters</p>
          <dl data-testid="approval-parameters" className="bg-muted/40 mt-1 max-h-40 overflow-y-auto rounded-md px-2 py-1.5 font-mono text-[11.5px]">
            {approval.parameters.map((parameter) => (
              <div key={parameter.name} className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-2 py-0.5">
                <dt className="text-muted-foreground truncate">{parameter.name}</dt>
                <dd className="break-words whitespace-pre-wrap">{parameter.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      <p id={`${ids}-consequence`} data-testid="approval-consequence" className="mt-2 text-[12.5px]">
        {approval.consequence}
      </p>

      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          data-testid="approval-reject"
          className={TOUCH_TARGET_BLOCK}
          disabled={answered}
          onClick={() => answer("rejected")}
        >
          Reject
        </Button>
        <Button data-testid="approval-approve" className={TOUCH_TARGET_BLOCK} disabled={answered} onClick={() => answer("approved")}>
          Approve
        </Button>
      </div>
    </div>
  );
}

function lowerFirst(text: string): string {
  return text.length === 0 ? text : text[0]!.toLowerCase() + text.slice(1);
}
