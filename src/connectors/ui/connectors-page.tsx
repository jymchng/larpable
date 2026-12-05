/**
 * The Connectors surface: Directory | Connected apps | Activity, plus a connector's details.
 *
 * It is laid out like the app's other tool pages (Projects): a display title, one line of
 * explanation, then the content in a centred column that becomes a single column on a phone.
 * The three views are tabs because they are three views of one thing; a connector's details
 * replace the tab's content (with a back control) rather than opening a modal, because the
 * details are a place you manage things in, not a question.
 *
 * Every dialog the surface opens (add/edit, connect/reconnect) is owned here, so the
 * directory, the details and Connected Apps all trigger the *same* flow.
 */

import { AlertTriangle, Loader2 } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import type { ConnectorView } from "@/connectors/core/service";
import { ActivityLog } from "@/connectors/ui/activity-log";
import { AddConnectorDialog } from "@/connectors/ui/add-connector-dialog";
import { ConnectedApps } from "@/connectors/ui/connected-apps";
import { ConnectionDialog } from "@/connectors/ui/connection-dialog";
import { ConnectorDetails } from "@/connectors/ui/connector-details";
import { ConnectorDirectory } from "@/connectors/ui/connector-directory";
import { SkillsPanel } from "@/connectors/ui/skills-panel";
import { useConnectorsSnapshot } from "@/connectors/ui/context";
import { liveConnections } from "@/connectors/ui/format";
import { cn } from "@/lib/utils";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

export type ConnectorsTab = "directory" | "connected" | "skills" | "activity";

const TABS: readonly { kind: ConnectorsTab; label: string }[] = [
  { kind: "directory", label: "Directory" },
  { kind: "connected", label: "Connected apps" },
  { kind: "skills", label: "Skills" },
  { kind: "activity", label: "Activity" },
];

/** A navigation request from outside the page ("Open Connectors" in the chat). */
export interface ConnectorsIntent {
  connectorId?: string;
  connect?: boolean;
  /** Changes on every request, so asking twice for the same thing still lands. */
  nonce: number;
}

export interface ConnectorsPageProps {
  intent?: ConnectorsIntent | null;
  initialTab?: ConnectorsTab;
  sessionLabel?: (sessionId: string) => string;
  now?: () => number;
}

interface ConnectTarget {
  connector: ConnectorView;
  replaces: string | null;
}

export function ConnectorsPage({ intent = null, initialTab = "directory", sessionLabel, now }: ConnectorsPageProps): ReactNode {
  const snapshot = useConnectorsSnapshot();
  const [tab, setTab] = useState<ConnectorsTab>(initialTab);
  const [detail, setDetail] = useState<{ connectorId: string; connectionId: string | null } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState<ConnectorView | null>(null);
  const [connectTarget, setConnectTarget] = useState<ConnectTarget | null>(null);
  const tabRefs = useRef<Record<ConnectorsTab, HTMLButtonElement | null>>({ directory: null, connected: null, skills: null, activity: null });

  const connectorById = (id: string) => snapshot.connectors.find((connector) => connector.id === id);

  const openConnect = (connectorId: string, replaces?: string) => {
    const connector = connectorById(connectorId);
    if (connector === undefined) return;
    setConnectTarget({ connector, replaces: replaces ?? null });
  };

  // Reconnect from a card: the connection that needs it.
  const reconnectConnector = (connectorId: string) => {
    const needing = liveConnections(snapshot.connections, connectorId).find(
      (connection) => connection.status === "expired" || connection.status === "error",
    );
    openConnect(connectorId, needing?.id);
  };

  useEffect(() => {
    if (intent === null) return;
    if (intent.connectorId !== undefined) {
      setTab("directory");
      setDetail({ connectorId: intent.connectorId, connectionId: null });
      if (intent.connect === true) {
        const connector = snapshot.connectors.find((candidate) => candidate.id === intent.connectorId);
        if (connector !== undefined && connector.disabled !== true) setConnectTarget({ connector, replaces: null });
      }
    } else {
      setDetail(null);
    }
    // Only a new request re-runs this, not a new snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent?.nonce]);

  const selectTab = (kind: ConnectorsTab) => {
    setTab(kind);
    setDetail(null);
  };

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    let next = index;
    if (delta !== 0) next = (index + delta + TABS.length) % TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TABS.length - 1;
    else return;
    event.preventDefault();
    const kind = TABS[next]!.kind;
    selectTab(kind);
    tabRefs.current[kind]?.focus();
  };

  const liveCount = snapshot.connections.filter((connection) => connection.status !== "disconnected").length;
  const counts: Record<ConnectorsTab, number | null> = {
    directory: snapshot.connectors.length,
    connected: liveCount,
    skills: snapshot.skills.length,
    activity: null,
  };
  const attention = snapshot.connections.some((connection) => connection.status === "expired" || connection.status === "error");

  return (
    <div data-testid="connectors-page" aria-label="Connectors" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-4 pt-6 pb-[max(4rem,var(--safe-bottom))] lg:pt-8">
        <div className="mb-4">
          <h1 className="d-display text-foreground text-[1.55rem]">Connectors</h1>
          <p className="text-muted-foreground mt-0.5 max-w-[60ch] text-[12.5px]">
            Connect apps and MCP servers so the agent can search, read and act in them — only with the tools you allow.
          </p>
        </div>

        {snapshot.storageWarning !== null ? (
          <p
            role="status"
            data-testid="connectors-storage-warning"
            className="border-warning/30 bg-warning/10 mb-3 flex items-start gap-1.5 rounded-lg border px-3 py-2 text-[12.5px]"
          >
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            {snapshot.storageWarning}
          </p>
        ) : null}

        <div
          role="tablist"
          aria-label="Connector views"
          className="mb-4 flex gap-0.5 overflow-x-auto border-b [scrollbar-width:none]"
        >
          {TABS.map((item, index) => {
            const selected = tab === item.kind;
            const count = counts[item.kind];
            return (
              <button
                key={item.kind}
                ref={(element) => {
                  tabRefs.current[item.kind] = element;
                }}
                type="button"
                role="tab"
                id={`connectors-tab-${item.kind}`}
                data-testid={`connectors-tab-${item.kind}`}
                aria-selected={selected}
                aria-controls={`connectors-panel-${item.kind}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectTab(item.kind)}
                onKeyDown={(event) => onTabKey(event, index)}
                className={cn(
                  TOUCH_TARGET_BLOCK,
                  "-mb-px inline-flex min-h-9 shrink-0 items-center gap-1.5 border-b-2 px-3 text-[13px] font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none",
                  selected ? "border-primary text-foreground" : "text-muted-foreground hover:text-foreground border-transparent",
                )}
              >
                {item.label}
                {count !== null && count > 0 ? (
                  <span className="bg-muted text-muted-foreground rounded-full px-1.5 text-[10.5px] tabular-nums">{count}</span>
                ) : null}
                {item.kind === "connected" && attention ? (
                  <span className="bg-warning size-1.5 rounded-full" role="img" aria-label="Needs attention" />
                ) : null}
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          id={`connectors-panel-${tab}`}
          aria-labelledby={`connectors-tab-${tab}`}
          data-testid="connectors-panel"
          data-tab={tab}
        >
          {!snapshot.ready ? (
            <p role="status" data-testid="connectors-loading" className="text-muted-foreground flex items-center gap-1.5 py-8 text-[12.5px]">
              <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
              Loading connectors…
            </p>
          ) : detail !== null ? (
            <ConnectorDetails
              key={detail.connectorId}
              connectorId={detail.connectorId}
              initialConnectionId={detail.connectionId}
              onBack={() => setDetail(null)}
              onConnect={openConnect}
              onEdit={(connector) => setEditing(connector)}
              {...(now === undefined ? {} : { now })}
            />
          ) : tab === "directory" ? (
            <ConnectorDirectory
              connectors={snapshot.connectors}
              connections={snapshot.connections}
              busy={snapshot.busy}
              onAdd={() => setAddOpen(true)}
              onOpen={(connectorId) => setDetail({ connectorId, connectionId: null })}
              onConnect={(connectorId) => openConnect(connectorId)}
              onReconnect={reconnectConnector}
            />
          ) : tab === "connected" ? (
            <ConnectedApps
              onOpenDetails={(connectorId, connectionId) => setDetail({ connectorId, connectionId })}
              onReconnect={(connectorId, connectionId) => openConnect(connectorId, connectionId)}
              onBrowse={() => selectTab("directory")}
              {...(now === undefined ? {} : { now })}
            />
          ) : tab === "skills" ? (
            <SkillsPanel {...(now === undefined ? {} : { now })} />
          ) : (
            <ActivityLog {...(sessionLabel === undefined ? {} : { sessionLabel })} />
          )}
        </div>
      </div>

      <AddConnectorDialog
        open={addOpen || editing !== null}
        editing={editing}
        onClose={() => {
          setAddOpen(false);
          setEditing(null);
        }}
        onSaved={(connector) => {
          const wasAdding = editing === null;
          setAddOpen(false);
          setEditing(null);
          if (wasAdding) {
            setTab("directory");
            setDetail({ connectorId: connector.id, connectionId: null });
            // Straight on to connecting: the form's submit was not a gesture for OAuth, so the
            // connection dialog asks for one more click before any popup opens.
            setConnectTarget({ connector, replaces: null });
          }
        }}
      />

      {connectTarget !== null ? (
        <ConnectionDialog
          open
          connector={connectorById(connectTarget.connector.id) ?? connectTarget.connector}
          replaces={connectTarget.replaces}
          onClose={() => setConnectTarget(null)}
          onConnected={(connection) => {
            setDetail({ connectorId: connection.connectorId, connectionId: connection.id });
          }}
        />
      ) : null}
    </div>
  );
}
