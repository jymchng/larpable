# Navigation proposal

## Current pattern
State-driven surfaces (Home, Projects, Workspace, Settings, Status) and stage-based Workspace are established. On narrow screens, Home/Projects/Workspace/Settings are primary navigation; status has contextual entry points. Workspace stages intentionally offer focused panes while keeping panes mounted.

## Recommendation (MF-002, MF-003; MF-001 touch validation)
Retain current hierarchy. First validate at 320/375/430 and 768/1024 widths that the bottom surface switcher and stage switcher remain visible, correctly labeled and reachable with one hand; test status actions and overlay menus. Do not add a new bottom navigation destination without evidence that status is undiscoverable; it already has contextual navigation. Make `PaneStage` mappings exhaustive to prevent missing stage metadata.

- **Problem:** Reachability at requested sizes is unverified; stage typechecking does not enumerate Files/Terminal.
- **Solution/behavior:** Verify current navigation model; fix incomplete typed mapping. Only if route testing reproduces obscured/missing controls, adjust spacing/labels while retaining destinations and state.
- **Benefit:** Predictable mobile navigation with no disruption to ongoing agent/terminal activity.
- **Affected:** `AppShell`, `WorkspaceNav`, `StageSwitcher`, `AppSidebar`, `WorkspaceDrawer`; Home/Projects/Workspace/Settings/Status.
- **Desktop:** Preserve sidebar and stage/pane behavior.
- **Mobile/tablet:** Keep persistent four-item surface switcher and five stage choices; adapt label density only when measured widths demand it.
- **Accessibility:** Active/pressed state, accessible labels, logical focus order and keyboard operation.
- **Complexity:** Low for typing; medium for any empirically required layout change.
- **Acceptance:** All destinations reachable and named at 320px width and 768/1024 transition; no label clipping/overlap; switching never unmounts active work; active state exposed accessibly.