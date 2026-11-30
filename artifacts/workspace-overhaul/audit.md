# Workspace overhaul — visual QA audit

SERVER  started `bun run dev` for http://127.0.0.1:5173
PASS  320x568-small-mobile: no horizontal overflow — scrollWidth=320 clientWidth=320
PASS  320x568-small-mobile: bottom nav visible with 4 items — displayed=true items=4
SHOT  artifacts/workspace-overhaul/320x568-small-mobile-workspace-agent.png
PASS  320x568-small-mobile: nav switches to the preview stage
PASS  320x568-small-mobile: the preview stage displays exactly the preview pane — panes={"agent":false,"preview":true,"inspector":false,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/320x568-small-mobile-workspace-preview.png
PASS  320x568-small-mobile: nav switches to the files stage
PASS  320x568-small-mobile: the files stage displays the inspector (file tree) — panes={"agent":false,"preview":false,"inspector":true,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/320x568-small-mobile-workspace-files.png
PASS  320x568-small-mobile: tools stage shows the launcher menu
SHOT  artifacts/workspace-overhaul/320x568-small-mobile-workspace-tools-menu.png
PASS  320x568-small-mobile: launcher opens the terminal stage
PASS  320x568-small-mobile: the terminal stage displays the agent pane (terminal region) — panes={"agent":true,"preview":false,"inspector":false,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/320x568-small-mobile-workspace-terminal.png
PASS  320x568-small-mobile: build view shows with a back bar
PASS  320x568-small-mobile: the build view displays the build panel, not the launcher — panes={"agent":false,"preview":false,"inspector":false,"bottom":true,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/320x568-small-mobile-workspace-tools-build.png
PASS  320x568-small-mobile: the hamburger opens the drawer
SHOT  artifacts/workspace-overhaul/320x568-small-mobile-workspace-drawer.png
PASS  320x568-small-mobile: drawer navigation closes the drawer and lands on the stage
SHOT  artifacts/workspace-overhaul/320x568-small-mobile-workspace-overflow-sheet.png
PASS  320x568-small-mobile: Escape dismisses the overflow sheet
SHOT  artifacts/workspace-overhaul/320x568-small-mobile-workspace-project-selector.png
PASS  375x812-standard-mobile: no horizontal overflow — scrollWidth=375 clientWidth=375
PASS  375x812-standard-mobile: bottom nav visible with 4 items — displayed=true items=4
SHOT  artifacts/workspace-overhaul/375x812-standard-mobile-workspace-agent.png
PASS  375x812-standard-mobile: nav switches to the preview stage
PASS  375x812-standard-mobile: the preview stage displays exactly the preview pane — panes={"agent":false,"preview":true,"inspector":false,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/375x812-standard-mobile-workspace-preview.png
PASS  375x812-standard-mobile: nav switches to the files stage
PASS  375x812-standard-mobile: the files stage displays the inspector (file tree) — panes={"agent":false,"preview":false,"inspector":true,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/375x812-standard-mobile-workspace-files.png
PASS  375x812-standard-mobile: tools stage shows the launcher menu
SHOT  artifacts/workspace-overhaul/375x812-standard-mobile-workspace-tools-menu.png
PASS  375x812-standard-mobile: launcher opens the terminal stage
PASS  375x812-standard-mobile: the terminal stage displays the agent pane (terminal region) — panes={"agent":true,"preview":false,"inspector":false,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/375x812-standard-mobile-workspace-terminal.png
PASS  375x812-standard-mobile: build view shows with a back bar
PASS  375x812-standard-mobile: the build view displays the build panel, not the launcher — panes={"agent":false,"preview":false,"inspector":false,"bottom":true,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/375x812-standard-mobile-workspace-tools-build.png
PASS  375x812-standard-mobile: the hamburger opens the drawer
SHOT  artifacts/workspace-overhaul/375x812-standard-mobile-workspace-drawer.png
PASS  375x812-standard-mobile: drawer navigation closes the drawer and lands on the stage
SHOT  artifacts/workspace-overhaul/375x812-standard-mobile-workspace-overflow-sheet.png
PASS  375x812-standard-mobile: Escape dismisses the overflow sheet
SHOT  artifacts/workspace-overhaul/375x812-standard-mobile-workspace-project-selector.png
PASS  430x932-large-mobile: no horizontal overflow — scrollWidth=430 clientWidth=430
PASS  430x932-large-mobile: bottom nav visible with 4 items — displayed=true items=4
SHOT  artifacts/workspace-overhaul/430x932-large-mobile-workspace-agent.png
PASS  430x932-large-mobile: nav switches to the preview stage
PASS  430x932-large-mobile: the preview stage displays exactly the preview pane — panes={"agent":false,"preview":true,"inspector":false,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/430x932-large-mobile-workspace-preview.png
PASS  430x932-large-mobile: nav switches to the files stage
PASS  430x932-large-mobile: the files stage displays the inspector (file tree) — panes={"agent":false,"preview":false,"inspector":true,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/430x932-large-mobile-workspace-files.png
PASS  430x932-large-mobile: tools stage shows the launcher menu
SHOT  artifacts/workspace-overhaul/430x932-large-mobile-workspace-tools-menu.png
PASS  430x932-large-mobile: launcher opens the terminal stage
PASS  430x932-large-mobile: the terminal stage displays the agent pane (terminal region) — panes={"agent":true,"preview":false,"inspector":false,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/430x932-large-mobile-workspace-terminal.png
PASS  430x932-large-mobile: build view shows with a back bar
PASS  430x932-large-mobile: the build view displays the build panel, not the launcher — panes={"agent":false,"preview":false,"inspector":false,"bottom":true,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/430x932-large-mobile-workspace-tools-build.png
PASS  430x932-large-mobile: the hamburger opens the drawer
SHOT  artifacts/workspace-overhaul/430x932-large-mobile-workspace-drawer.png
PASS  430x932-large-mobile: drawer navigation closes the drawer and lands on the stage
SHOT  artifacts/workspace-overhaul/430x932-large-mobile-workspace-overflow-sheet.png
PASS  430x932-large-mobile: Escape dismisses the overflow sheet
SHOT  artifacts/workspace-overhaul/430x932-large-mobile-workspace-project-selector.png
PASS  768x1024-small-tablet: no horizontal overflow — scrollWidth=768 clientWidth=768
PASS  768x1024-small-tablet: bottom nav visible with 4 items — displayed=true items=4
SHOT  artifacts/workspace-overhaul/768x1024-small-tablet-workspace-agent.png
PASS  768x1024-small-tablet: nav switches to the preview stage
PASS  768x1024-small-tablet: the preview stage displays exactly the preview pane — panes={"agent":false,"preview":true,"inspector":false,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/768x1024-small-tablet-workspace-preview.png
PASS  768x1024-small-tablet: nav switches to the files stage
PASS  768x1024-small-tablet: the files stage displays the inspector (file tree) — panes={"agent":false,"preview":false,"inspector":true,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/768x1024-small-tablet-workspace-files.png
PASS  768x1024-small-tablet: tools stage shows the launcher menu
SHOT  artifacts/workspace-overhaul/768x1024-small-tablet-workspace-tools-menu.png
PASS  768x1024-small-tablet: launcher opens the terminal stage
PASS  768x1024-small-tablet: the terminal stage displays the agent pane (terminal region) — panes={"agent":true,"preview":false,"inspector":false,"bottom":false,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/768x1024-small-tablet-workspace-terminal.png
PASS  768x1024-small-tablet: build view shows with a back bar
PASS  768x1024-small-tablet: the build view displays the build panel, not the launcher — panes={"agent":false,"preview":false,"inspector":false,"bottom":true,"tools-menu":false}
SHOT  artifacts/workspace-overhaul/768x1024-small-tablet-workspace-tools-build.png
PASS  768x1024-small-tablet: the hamburger opens the drawer
SHOT  artifacts/workspace-overhaul/768x1024-small-tablet-workspace-drawer.png
PASS  768x1024-small-tablet: drawer navigation closes the drawer and lands on the stage
SHOT  artifacts/workspace-overhaul/768x1024-small-tablet-workspace-overflow-sheet.png
PASS  768x1024-small-tablet: Escape dismisses the overflow sheet
SHOT  artifacts/workspace-overhaul/768x1024-small-tablet-workspace-project-selector.png
PASS  1024x768-large-tablet: no horizontal overflow — scrollWidth=1024 clientWidth=1024
PASS  1024x768-large-tablet: bottom nav absent on the desktop layout — displayed=false items=4
SHOT  artifacts/workspace-overhaul/1024x768-large-tablet-workspace-agent.png
SHOT  artifacts/workspace-overhaul/1024x768-large-tablet-workspace-agent-inspector.png
SHOT  artifacts/workspace-overhaul/1024x768-large-tablet-workspace-preview.png
PASS  1024x768-large-tablet: desktop shows the split layout without the bottom nav
PASS  1366x768-laptop: no horizontal overflow — scrollWidth=1366 clientWidth=1366
PASS  1366x768-laptop: bottom nav absent on the desktop layout — displayed=false items=4
SHOT  artifacts/workspace-overhaul/1366x768-laptop-workspace-agent.png
SHOT  artifacts/workspace-overhaul/1366x768-laptop-workspace-agent-inspector.png
SHOT  artifacts/workspace-overhaul/1366x768-laptop-workspace-preview.png
PASS  1366x768-laptop: desktop shows the split layout without the bottom nav
PASS  1440x900-desktop: no horizontal overflow — scrollWidth=1440 clientWidth=1440
PASS  1440x900-desktop: bottom nav absent on the desktop layout — displayed=false items=4
SHOT  artifacts/workspace-overhaul/1440x900-desktop-workspace-agent.png
SHOT  artifacts/workspace-overhaul/1440x900-desktop-workspace-agent-inspector.png
SHOT  artifacts/workspace-overhaul/1440x900-desktop-workspace-preview.png
PASS  1440x900-desktop: desktop shows the split layout without the bottom nav
PASS  1920x1080-large-desktop: no horizontal overflow — scrollWidth=1920 clientWidth=1920
PASS  1920x1080-large-desktop: bottom nav absent on the desktop layout — displayed=false items=4
SHOT  artifacts/workspace-overhaul/1920x1080-large-desktop-workspace-agent.png
SHOT  artifacts/workspace-overhaul/1920x1080-large-desktop-workspace-agent-inspector.png
SHOT  artifacts/workspace-overhaul/1920x1080-large-desktop-workspace-preview.png
PASS  1920x1080-large-desktop: desktop shows the split layout without the bottom nav

All audit lines passed.
