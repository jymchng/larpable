# Route, screen and workflow inventory

## Navigation model
Client-side state navigation; no URL router. URL query deep links include `surface`, `section`, and `pane`. Five surfaces: Home/Landing, Projects, Workspace, Settings, System Status. Templates is a Landing-page section, not a separate route. Phone primary surface switcher includes Home, Projects, Workspace, Settings; status is reached through actions/menu.

## Screen inventory (source-derived)
- **Home / Landing:** prompt textarea and create action, suggestion chips, template gallery/category filters, recent projects, readiness notice/System Status action, discovery/story sections.
- **Projects:** project search, grid/list toggle, open, rename, delete with confirmation, new project.
- **Workspace:** chat composer/transcript/activity, terminal, preview browser/chrome/device controls, file explorer/file viewer, change explorer, build output; desktop split presets/inspector; mobile stages Agent/Preview/Files/Terminal/Tools.
- **Tools stage:** menu, inspector, build subviews.
- **Settings:** General/theme/layout, AI provider/model/key configuration, Preview port/build directory/mode, Advanced.
- **System Status:** support/environment facts, boot/retry/shutdown/self-test, diagnostics and handset guidance.
- **Other overlays:** command palette (Ctrl/Cmd+K), workspace drawer/sheet, project selector, tooltips/popovers, toasts, project deletion confirmation, preview dialogs as applicable.
- **Orphan preview URL:** separate informational/error page when service-worker-controlled session is absent.

## Workflows
Create from prompt or template; open/switch/rename/delete project; search/filter projects; change template category; send/stop agent; switch stages; use terminal; build/reload/attach preview; inspect files and changes; change theme/layout/provider/preview settings; boot/shutdown/self-test; command palette navigation/actions. Local persistence is browser-scoped; there is no user account/role or authenticated route.

## Runtime exercise limits
Local Vite server started and loaded Home. Snapshot confirmed visible controls, prompt/suggestions/template categories and recent-project empty state; full-page Home screenshot captured. The dev service was terminated by a 30-second tool lifecycle limit before other routes could be opened. No project creation/deletion, credential entry, Linux boot, build, or preview session was exercised; no authenticated state exists. Remaining surface inventories above are source-derived, not represented as hands-on verification.
