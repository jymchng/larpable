# Viewport observations

## Direct observation
One browser-rendered Landing page was loaded and snapshotted. The viewport dimensions were not exposed by the browser tool, so it cannot be claimed as any requested target size. It exposed both desktop sidebar navigation and a compact bottom surface switcher in the accessibility snapshot, suggesting the session viewport/tool emulation may not correspond to production phone CSS. A full-page Home screenshot was saved by Playwright as `.agenthicc/browser-artifacts/d8cc0b3ba18d41b692f4512c0ad5e076/addc07c5b9de4f58b3de4ff74b1ee541.png`.

## Requested size matrix — not physically verified in this interrogation
320x568, 375x812, 430x932, 768x1024, 1024x768, 1280x800, 1440x900, 1920x1080; portrait/landscape rotation and virtual keyboard. Browser tooling offered no viewport override in the available calls, and local server stopped at tool lifecycle limit. No claim is made that these sizes were rendered.

## Source-derived responsive model
Below 1024 CSS px the workspace uses focused stages and CSS visibility rather than unmounting panes; desktop has multi-pane layout. Global CSS provides safe-area variables, short-landscape preview overflow behavior, reduced motion, and touch target utility. Other surfaces are not yet empirically inspected at the target dimensions in this run.
