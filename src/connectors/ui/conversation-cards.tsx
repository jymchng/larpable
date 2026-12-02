/**
 * The connector cards a conversation shows: pending approvals and the agent's connect
 * requests for *this* session, oldest first, as transcript items.
 *
 * Renders nothing without a connector service (a chat pane rendered on its own, in a test).
 */

import type { ReactNode } from "react";

import { ApprovalCard } from "@/connectors/ui/approval-card";
import { ConnectRequestCard } from "@/connectors/ui/connect-request-card";
import { useOptionalConnectorsSnapshot } from "@/connectors/ui/context";

export function ConversationConnectorCards({ sessionId }: { sessionId: string | null }): ReactNode {
  const snapshot = useOptionalConnectorsSnapshot();
  if (snapshot === null || sessionId === null) return null;
  const approvals = snapshot.approvals.filter((approval) => approval.sessionId === sessionId);
  const requests = snapshot.connectRequests.filter((request) => request.sessionId === sessionId);
  if (approvals.length === 0 && requests.length === 0) return null;
  return (
    <>
      {requests.map((request) => (
        <li key={`request-${request.id}`} data-testid="chat-connect-request" className="px-0.5 py-0.5">
          <ConnectRequestCard request={request} />
        </li>
      ))}
      {approvals.map((approval) => (
        <li key={`approval-${approval.id}`} data-testid="chat-approval" className="px-0.5 py-0.5">
          <ApprovalCard approval={approval} />
        </li>
      ))}
    </>
  );
}
