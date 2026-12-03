/**
 * Application-level workspace intents (PRD 06 §7.4): how the Composer, the Explorer, the chat's
 * tool activity and the command palette ask each other for things *without* importing each
 * other's component state. One bus per app, created in App.tsx and provided by context.
 *
 * - `openFile` — show this file in the Explorer (optionally at a line).
 * - `revealDirectory` — show the Explorer at this directory.
 * - `attach` — add these workspace paths to the Composer's context.
 * - `focusComposer` — move focus to the Composer (e.g. after "Ask AI").
 * - `openPreview` — show the preview (a phone switches to its Preview stage), e.g. after a port
 *   was opened from the Ports panel or a terminal link (PRD 07).
 * - `openPorts` — show the preview and open its Ports panel.
 * - `insertInTerminal` — put these workspace paths at the active terminal prompt (PRD 08 §8).
 */

import { createContext, useContext } from "react";

export type WorkspaceIntent =
  | { type: "openFile"; path: string; line?: number }
  | { type: "revealDirectory"; path: string }
  | { type: "attach"; items: readonly { path: string; kind: "file" | "directory" }[] }
  | { type: "focusComposer" }
  | { type: "openPreview" }
  | { type: "openPorts" }
  | { type: "insertInTerminal"; paths: readonly string[] };

export interface WorkspaceIntents {
  dispatch(intent: WorkspaceIntent): void;
  subscribe(listener: (intent: WorkspaceIntent) => void): () => void;
}

export function createWorkspaceIntents(): WorkspaceIntents {
  const listeners = new Set<(intent: WorkspaceIntent) => void>();
  return {
    dispatch(intent) {
      for (const listener of [...listeners]) listener(intent);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Null outside a provider: components render without the integration instead of crashing. */
export const WorkspaceIntentsContext = createContext<WorkspaceIntents | null>(null);

export function useWorkspaceIntents(): WorkspaceIntents | null {
  return useContext(WorkspaceIntentsContext);
}

/** The drag payload type for Explorer → Composer drags (§7.3). JSON: `{ path, kind }[]`. */
export const WORKSPACE_DRAG_MIME = "application/x-larpable-workspace-paths";
