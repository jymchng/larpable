/**
 * The connection actions both Connected Apps and the details view offer — test, refresh,
 * disconnect — with one place that turns their outcome into a sentence.
 *
 * Long-running state comes from the service (`snapshot.busy`), so a spinner survives a
 * re-render or a trip to another surface; the hook only remembers the last *answer* per
 * connection, for the line under the row.
 */

import { useCallback, useState } from "react";

import { useConnectorService } from "@/connectors/ui/context";
import { errorMessage } from "@/connectors/ui/format";

export interface ActionNotice {
  tone: "success" | "error";
  text: string;
}

export interface ConnectionActions {
  notices: Readonly<Record<string, ActionNotice>>;
  test: (connectionId: string) => Promise<void>;
  refresh: (connectionId: string) => Promise<void>;
  /** Rejects with the sentence so a confirm dialog can show it. */
  disconnect: (connectionId: string) => Promise<void>;
  clearNotice: (connectionId: string) => void;
}

export function useConnectionActions(): ConnectionActions {
  const service = useConnectorService();
  const [notices, setNotices] = useState<Record<string, ActionNotice>>({});
  const note = useCallback((id: string, notice: ActionNotice | null) => {
    setNotices((current) => {
      const next = { ...current };
      if (notice === null) delete next[id];
      else next[id] = notice;
      return next;
    });
  }, []);

  const test = useCallback(
    async (connectionId: string) => {
      note(connectionId, null);
      try {
        const result = await service.testConnection(connectionId);
        note(
          connectionId,
          result.status === "connected"
            ? { tone: "success", text: "The connection is working." }
            : { tone: "error", text: result.lastError ?? "The connection needs attention." },
        );
      } catch (caught) {
        note(connectionId, { tone: "error", text: errorMessage(caught) });
      }
    },
    [service, note],
  );

  const refresh = useCallback(
    async (connectionId: string) => {
      note(connectionId, null);
      try {
        const result = await service.refreshCapabilities(connectionId);
        const count = result.capabilities.length;
        note(connectionId, {
          tone: "success",
          text: `Tools refreshed: ${String(count)} ${count === 1 ? "tool" : "tools"} available.`,
        });
      } catch (caught) {
        note(connectionId, { tone: "error", text: errorMessage(caught) });
      }
    },
    [service, note],
  );

  const disconnect = useCallback(
    async (connectionId: string) => {
      note(connectionId, null);
      try {
        await service.disconnect(connectionId);
      } catch (caught) {
        throw new Error(errorMessage(caught));
      }
    },
    [service, note],
  );

  return { notices, test, refresh, disconnect, clearNotice: (id) => note(id, null) };
}
