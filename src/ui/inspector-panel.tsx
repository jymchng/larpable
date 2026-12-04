/**
 * The workspace inspector: Files and Changes.
 *
 * The inspector is the workspace's right column. It is a shell — a header row of tabs and
 * the active body — because the *bodies* belong to the components that own their facts:
 * the file explorer owns the filesystem listing, the change explorer owns the observed
 * changes. Passing those bodies in keeps this file free of facts it cannot verify.
 *
 * The Environment and Diagnostics tabs are gone: machine health has one canonical
 * destination (System Status, opened from the workspace header's status chip), and every
 * copy of the status facts beyond that one was duplication the IA remediation exists to
 * delete. The tab count dropping from four to two is the point, not a regression — the
 * remaining tabs are the two that inspect the *project*.
 *
 * Tabs are real tabs (`role="tablist"`, `aria-selected`, `aria-controls`), because §21
 * asks for accessible tabs and the two-button pressed pattern the phone uses is about
 * *switching visible panes*, not about a selected view inside one pane. The selected tab
 * persists through the preferences, within and across sessions (§9.1).
 */

import type { ReactNode } from "react";
import type { InspectorTabKind } from "@/ui/preferences";
import { cn } from "@/lib/utils";

export const INSPECTOR_TABS: readonly { kind: InspectorTabKind; label: string }[] = [
  { kind: "files", label: "Files" },
  { kind: "changes", label: "Changes" },
  // PRD 07 P6: the page's console, and the one place an error can be clicked through to the file that
  // produced it. It is an inspector tab rather than a preview overlay because drawing inside the frame
  // would mean injecting UI into the page the agent is building.
  { kind: "console", label: "Console" },
  // PRD 09 §14: the subagents the foreground agent delegated. Its own tab rather than a section of Changes,
  // because it answers a different question — "what is working right now" rather than "what changed".
  { kind: "agents", label: "Agents" },
];

export interface InspectorPanelProps {
  tab: InspectorTabKind;
  onTabChange: (tab: InspectorTabKind) => void;
  /** One body per tab. The inspector renders the active one and no other. */
  bodies: Record<InspectorTabKind, ReactNode>;
  className?: string;
}

export function InspectorPanel({ tab, onTabChange, bodies, className }: InspectorPanelProps): ReactNode {
  const active = INSPECTOR_TABS.find((entry) => entry.kind === tab) ?? INSPECTOR_TABS[0]!;
  const panelId = `inspector-panel-${active.kind}`;

  return (
    <div
      data-testid="inspector-panel"
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      {/*
        Below `lg` the Files view drops this row: the Explorer carries its own Files / Changes
        tabs, and two identical tab bars stacked on a phone cost ~45 px and a "which one?"
        moment. The transcript Changes view (Tools → Changes) still shows it, with thumb-sized
        tabs, so a phone can always get back to Files from there.
      */}
      <div
        data-testid="inspector-tabbar"
        className={cn("flex items-center gap-0.5 border-b px-1 py-1", active.kind === "files" && "max-lg:hidden")}
      >
        <div role="tablist" aria-label="Inspector views" className="flex min-w-0 flex-1 items-center gap-0.5">
          {INSPECTOR_TABS.map((entry) => {
            const selected = entry.kind === tab;
            return (
              <button
                key={entry.kind}
                type="button"
                role="tab"
                id={`inspector-tab-${entry.kind}`}
                aria-selected={selected}
                aria-controls={`inspector-panel-${entry.kind}`}
                data-testid={`inspector-tab-${entry.kind}`}
                onClick={() => onTabChange(entry.kind)}
                className={cn(
                  "min-h-7 rounded-md px-2 text-[11.5px] font-medium max-lg:min-h-11 max-lg:px-3 max-lg:text-[13px] outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  selected
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {entry.label}
              </button>
            );
          })}
        </div>
      </div>

      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={`inspector-tab-${active.kind}`}
        data-testid={`inspector-body-${active.kind}`}
        tabIndex={0}
        className={cn(
          "flex min-h-0 flex-1 flex-col",
          // The Explorer scrolls its tree and editor itself (PRD 06 §6).
          active.kind === "files" ? "overflow-hidden p-0" : "overflow-y-auto p-1.5",
        )}
      >
        {/* Every body stays mounted and only the active one is shown: switching tabs must not
            throw away the Explorer's open tabs and unsaved edits. */}
        {Object.entries(bodies).map(([kind, body]) => (
          <div key={kind} className={cn("min-h-0 flex-1 flex-col", kind === active.kind ? "flex" : "hidden")}>
            {body}
          </div>
        ))}
      </div>
    </div>
  );
}
