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

import { PanelRightClose } from "lucide-react";
import type { ReactNode } from "react";

import { IconButton } from "@/ui/components/icon-button";
import type { InspectorTabKind } from "@/ui/preferences";
import { cn } from "@/lib/utils";

export const INSPECTOR_TABS: readonly { kind: InspectorTabKind; label: string }[] = [
  { kind: "files", label: "Files" },
  { kind: "changes", label: "Changes" },
];

export interface InspectorPanelProps {
  tab: InspectorTabKind;
  onTabChange: (tab: InspectorTabKind) => void;
  /** One body per tab. The inspector renders the active one and no other. */
  bodies: Record<InspectorTabKind, ReactNode>;
  onClose?: () => void;
  className?: string;
}

export function InspectorPanel({ tab, onTabChange, bodies, onClose, className }: InspectorPanelProps): ReactNode {
  const active = INSPECTOR_TABS.find((entry) => entry.kind === tab) ?? INSPECTOR_TABS[0]!;
  const panelId = `inspector-panel-${active.kind}`;

  return (
    <div
      data-testid="inspector-panel"
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      <div className="flex items-center gap-0.5 border-b px-1 py-1">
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
                  "min-h-7 rounded-md px-2 text-[11.5px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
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
        {onClose !== undefined ? (
          <IconButton
            testId="inspector-close"
            label="Close the inspector"
            hint="Hide the files and changes column"
            tone="muted"
            onClick={onClose}
          >
            <PanelRightClose aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>

      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={`inspector-tab-${active.kind}`}
        data-testid={`inspector-body-${active.kind}`}
        tabIndex={0}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto p-1.5"
      >
        {bodies[active.kind]}
      </div>
    </div>
  );
}
