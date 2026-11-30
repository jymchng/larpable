/**
 * The three workspace layout presets (UI PRD §6.3).
 *
 * A preset is a *fact about the layout*, not a mode with its own logic: each one names the
 * split between the chat and preview columns, whether the inspector column is open, which
 * inspector tab suits it and whether the bottom panel is expanded. `AppShell` applies a
 * preset by writing those fields into the preferences — one writer, one shape, and a
 * preset switch is nothing more than four preference values, which is what makes it
 * reversible and persistable for free.
 */

import type { InspectorTabKind, WorkspacePresetKind } from "@/ui/preferences";

export interface WorkspacePresetDef {
  kind: WorkspacePresetKind;
  name: string;
  description: string;
  /** The chat column's share of the workspace, in percent. */
  chatBasis: number;
  inspectorOpen: boolean;
  inspectorTab: InspectorTabKind;
  bottomPanelOpen: boolean;
}

export const WORKSPACE_PRESETS: readonly WorkspacePresetDef[] = [
  {
    kind: "preview",
    name: "Preview focus",
    description: "A wide preview with a narrow chat. The inspector and the bottom panel stay out of the way.",
    chatBasis: 34,
    inspectorOpen: false,
    inspectorTab: "files",
    bottomPanelOpen: false,
  },
  {
    kind: "balanced",
    name: "Balanced",
    description: "Chat and preview side by side. The inspector is one click away, the bottom panel closed.",
    chatBasis: 50,
    inspectorOpen: false,
    inspectorTab: "files",
    bottomPanelOpen: false,
  },
  {
    kind: "developer",
    name: "Developer",
    description: "Files and changes on the right, build output and diagnostics underneath.",
    chatBasis: 40,
    inspectorOpen: true,
    inspectorTab: "files",
    bottomPanelOpen: true,
  },
];

/** A preset by kind, or null — preferences are validated, but callers still ask. */
export function presetByKind(kind: WorkspacePresetKind): WorkspacePresetDef | null {
  return WORKSPACE_PRESETS.find((preset) => preset.kind === kind) ?? null;
}

/** The preset names, in order, for menus and the command palette. */
export function presetLabel(kind: WorkspacePresetKind): string {
  return presetByKind(kind)?.name ?? kind;
}
