# Larpable — First-Class Browser & Workspace Port Forwarding

**Project:** Larpable  
**Component:** Browser & Port Forwarding  
**Runtime:** Unkernel  
**Architecture:** Workspace-aware browser, reverse proxy, event-driven  
**Status:** Implementation specification

## 1. Vision

Build a first-class browser inside Larpable that can access, render, inspect, and interact with websites and applications running inside the user's Unkernel workspace.

The browser must behave like a normal browser from the user's perspective, while transparently routing requests to services running inside Unkernel.

The primary use case is frontend development.

For example:

```bash
bun run dev -- --port 3000
```

The application starts inside the Unkernel Linux environment and listens on port `3000`.

The user opens the Larpable browser and enters:

```text
http://localhost:3000
```

Larpable must automatically resolve this address to port `3000` in the active Unkernel workspace and display the actual application.

The user must not need to:
- Configure a public tunnel.
- Expose the development server to the internet.
- Change the application's bind address.
- Manually configure a proxy.
- Install additional packages.
- Copy a generated URL into another browser.

**The browser's `localhost` refers to the active Unkernel workspace, not the user's physical machine.**

## 2. Core Principles

1. Unkernel is the source of truth for workspace execution and networking.
2. Browser navigation to `localhost:<port>` resolves to the corresponding Unkernel port.
3. Port forwarding must be transparent to the user.
4. Applications must work as though accessed through a normal browser.
5. HTTP, HTTPS where supported, WebSockets, SSE, and HMR must work.
6. The human and agent must be able to work with the same browser session.
7. Every forwarded port must be scoped to its workspace.
8. Browser access must not require public exposure of workspace services.
9. Do not introduce a second execution environment.
10. Do not require applications to modify their configuration to support Larpable.

## 3. Architecture

```text
                         LARPABLE
                            |
                 +----------+----------+
                 |                     |
              COMPOSER               BROWSER
                                       |
                              localhost:3000
                                       |
                              URL RESOLUTION
                                       |
                              BROWSER SESSION
                                       |
                              PORT GATEWAY
                                       |
                              AUTHORIZATION
                                       |
                             WORKSPACE ROUTER
                                       |
                              UNKERNEL ADAPTER
                                       |
                               vm.connect(3000)
                                       |
                              GUEST LOOPBACK
                                       |
                               127.0.0.1:3000
                                       |
                              BUN DEV SERVER
                                       |
                              ACTUAL WEB APP
```

The implementation must distinguish three responsibilities:

**Browser UI**
- Address bar.
- Tabs.
- Navigation.
- Rendering.
- User interaction.
- Inspection interface.

**Port Gateway**
- Workspace-scoped routing.
- HTTP proxying.
- WebSocket proxying.
- Streaming responses.
- Authentication.
- Request lifecycle management.

**Unkernel Adapter**
- Resolves the active workspace.
- Establishes guest-local TCP connections.
- Streams data between the gateway and Unkernel.
- Reports connection failures and runtime state.

The gateway must not depend on a development server being publicly accessible.

## 4. Workspace Port Forwarding

This is the most important component of the product.

### 4.1 Localhost Resolution

When the user enters a URL containing a local hostname, Larpable must resolve it against the active workspace.

Examples:

```text
http://localhost:3000
http://127.0.0.1:3000
http://localhost:5173
http://127.0.0.1:8000/api
http://localhost:8080/dashboard?tab=users
```

All supported local addresses must resolve to the corresponding port inside Unkernel.

Preserve:
- Scheme.
- Port.
- Path.
- Query parameters.
- URL fragments.
- Request method.
- Request headers where appropriate.
- Request body.

Fragments remain browser-side and must not be sent to the gateway.

### 4.2 Port Discovery

Automatically discover listening ports in the active Unkernel workspace.

The implementation should investigate the most reliable available mechanism:
- Unkernel networking or process events.
- Linux listening socket inspection.
- Existing workspace process manager.
- Terminal output detection as a supplementary signal.

Port discovery must not depend exclusively on parsing terminal output.

Support applications started through:
- Larpable Terminal.
- Agent shell tools.
- Background processes.
- Other authorized workspace processes.

### 4.3 Port Lifecycle

Each discovered port should expose:

```typescript
interface WorkspacePort {
  id: string;
  workspaceId: string;
  port: number;
  protocol: "http" | "https" | "unknown";
  status: "starting" | "ready" | "unavailable";
  processId?: string;
  command?: string;
  detectedAt: number;
  lastCheckedAt?: number;
  previewUrl?: string;
}
```

Requirements:

- Detect newly listening ports.
- Detect stopped services.
- Detect restarted services.
- Detect port reuse by another process.
- Detect runtime disconnection.
- Remove stale port records.
- Reconcile state after workspace reconnection.

Do not assume a port remains available merely because it was previously discovered.

### 4.4 Port Binding

The gateway must be able to access applications listening on guest loopback.

Applications binding to:

```text
127.0.0.1
localhost
0.0.0.0
```

should be supported where the underlying Unkernel networking implementation permits.

Do not require users to change their development server from loopback to `0.0.0.0`.

### 4.5 Port Access

Provide a dedicated Ports panel.

Example:

```text
PORTS

3000   bun run dev       Ready
5173   vite              Ready
8000   uvicorn           Ready
5432   postgres          Ready
```

For HTTP services, provide:
- Open in Browser.
- Copy URL.
- Open in New Tab.
- Inspect process.
- Stop associated process where authorized.

Do not expose arbitrary TCP services as HTTP previews.

## 5. Port Gateway

Implement a secure gateway that routes browser requests to the appropriate Unkernel workspace and guest port.

### 5.1 Routing

Each forwarded port must have an unambiguous workspace-scoped route.

Conceptually:

```text
https://<port>-<workspace>.preview.<larpable-domain>/
```

The exact domain and routing format are implementation decisions.

Requirements:

- Unique workspace identity.
- Unique port identity.
- Authenticated access.
- Correct upstream resolution.
- No cross-workspace routing.
- Support multiple concurrent workspaces.
- Support multiple forwarded ports per workspace.

### 5.2 HTTP Proxying

The gateway must proxy ordinary HTTP traffic.

Support:
- GET.
- POST.
- PUT.
- PATCH.
- DELETE.
- OPTIONS.
- HEAD.
- Request bodies.
- Streaming responses.
- Redirects.
- Query strings.
- Relevant request headers.
- Correct status codes.
- Content types.
- Cookies.

Do not buffer entire responses unnecessarily.

### 5.3 WebSocket Proxying

WebSocket support is mandatory.

Support:
- HTTP Upgrade.
- Bidirectional streaming.
- Connection lifecycle.
- Ping/pong.
- Close frames.
- Backpressure.
- Reconnection where appropriate.

This is required for development servers using:
- Vite HMR.
- Bun development server hot reload.
- Next.js Fast Refresh.
- WebSocket-based application features.

A page that loads successfully but cannot establish its HMR WebSocket connection is not considered working.

### 5.4 Server-Sent Events

Support long-lived SSE connections.

Requirements:
- Incremental delivery.
- Correct content type.
- No response buffering.
- Connection cancellation.
- Proper disconnect handling.

### 5.5 Header Handling

Preserve relevant headers while correctly handling proxy-specific headers.

Pay particular attention to:
- `Host`.
- `Origin`.
- `Cookie`.
- `Set-Cookie`.
- `Location`.
- `Content-Type`.
- `Cache-Control`.
- `Accept-Encoding`.
- WebSocket upgrade headers.
- Forwarded headers.

Avoid blindly forwarding hop-by-hop headers.

Do not expose internal gateway credentials to the application.

### 5.6 Redirects and Absolute URLs

Applications may return absolute URLs pointing to:

```text
http://localhost:3000
```

The browser must not accidentally navigate to the user's physical device.

The implementation must define a consistent policy for:
- Relative redirects.
- Absolute localhost redirects.
- Absolute asset URLs.
- WebSocket URLs.
- OAuth callbacks.
- Canonical URLs.

Prefer preserving application semantics through a stable workspace preview origin. Where URL rewriting is necessary, it must be explicit, safe, and thoroughly tested.

Do not perform unsafe blanket string replacements on HTML or JavaScript responses.

## 6. Browser UI

Build a complete browser surface inside Larpable.

### 6.1 Navigation

Support:
- Address bar.
- Back.
- Forward.
- Reload.
- Stop.
- Loading indicator.
- URL display.
- New tab.
- Close tab.
- Tab switching.
- Copy URL.
- Page zoom.
- Full-screen mode.

### 6.2 Address Bar Behaviour

When the user enters:

```text
localhost:3000
```

Larpable must:
1. Recognize the local hostname.
2. Identify the active workspace.
3. Resolve port `3000`.
4. Ensure the port is available.
5. Navigate through the workspace port gateway.
6. Render the actual application.

If the port is not listening, display a useful error:

```text
Unable to connect to localhost:3000

No service is currently listening on port 3000
in this workspace.
```

Do not silently open the physical device's localhost.

Support ordinary external URLs:

```text
https://example.com
https://github.com
https://developer.mozilla.org
```

External browsing must not be routed into Unkernel.

### 6.3 Browser Tabs

Each tab maintains:
- Current URL.
- Navigation history.
- Loading state.
- Associated workspace.
- Associated port, when applicable.
- Browser session state.

Tabs must support independent navigation.

When switching workspaces, browser tabs must not accidentally resolve to another workspace.

## 7. Rendering Architecture

The browser rendering implementation must be evaluated carefully.

Preferred approach:

- Render application pages using a real browser rendering engine.
- Use an embedded browser surface where supported.
- Route forwarded workspace services through the gateway.
- Isolate preview content from the primary application origin.

An iframe may be used for the page rendering surface, but it must not be treated as the complete browser architecture.

Requirements:
- Correct origin isolation.
- Cookie handling.
- Navigation handling.
- WebSocket support.
- Full application rendering.
- Browser history.
- Download handling.
- Popup handling.
- Appropriate CSP and sandbox configuration.

Do not use a simplistic HTML fetch-and-render implementation.

Do not proxy HTML into the Larpable application origin in a way that compromises application security.

## 8. Browser Sessions and Isolation

A browser session must be associated with an explicit workspace.

Conceptual model:

```typescript
interface BrowserSession {
  id: string;
  workspaceId: string;
  activeTabId: string;
  tabs: BrowserTab[];
  createdAt: number;
}

interface BrowserTab {
  id: string;
  url: string;
  title?: string;
  loading: boolean;
  port?: number;
}
```

Requirements:

- Session isolation.
- Workspace isolation.
- Independent tab histories.
- Explicit session ownership.
- Session cleanup.
- Reconnection handling.
- Configurable concurrent session limits.

Browser cookies and local storage must be scoped appropriately.

Do not share authentication state between unrelated workspaces.

## 9. Agent Browser Integration

The agent must be able to inspect and interact with the same application the user sees.

Integrate with the existing agent tool registry.

### 9.1 Browser Tools

Provide structured browser tools:

```typescript
interface BrowserTools {
  navigate(url: string): Promise<void>;

  screenshot(): Promise<Screenshot>;

  snapshot(): Promise<AccessibilitySnapshot>;

  click(target: ElementTarget): Promise<void>;

  type(target: ElementTarget, text: string): Promise<void>;

  press(key: string): Promise<void>;

  scroll(options: ScrollOptions): Promise<void>;

  inspect(target: ElementTarget): Promise<ElementDetails>;

  getConsoleLogs(): Promise<ConsoleMessage[]>;

  getNetworkFailures(): Promise<NetworkFailure[]>;
}
```

These are conceptual contracts, not instructions to invent unsupported browser APIs.

### 9.2 Interaction

Support:
- Click.
- Double-click.
- Hover.
- Text entry.
- Keyboard input.
- Scrolling.
- Form submission.
- Element inspection.
- Screenshot capture.
- Navigation.

Prefer semantic element targeting using accessibility roles, labels, text, and stable element identifiers.

Coordinate-based interactions may be provided as a fallback.

### 9.3 Shared Browser State

The user and agent must be able to work with the same browser tab.

For example:

1. User opens `localhost:3000`.
2. User navigates to the login page.
3. User asks the agent to inspect the login form.
4. Agent inspects the current page.
5. Agent reports findings.
6. Agent implements a fix.
7. User reloads the same browser tab.
8. User sees the updated application.

The system must make concurrent navigation and control behaviour explicit.

Never let an agent unexpectedly take over a browser tab while the user is actively interacting with it.

Provide clear control ownership or interaction arbitration.

## 10. Browser Inspection

Provide an inspection panel with:

### DOM
- Element hierarchy.
- Attributes.
- Text content.
- Roles.
- Accessible names.
- Bounding boxes.
- Selected element details.

### Accessibility
- Accessibility tree.
- Missing accessible labels.
- Semantic structure.
- Keyboard navigation issues.

### Console
- Console logs.
- Warnings.
- JavaScript exceptions.
- Source references where available.

### Network
- Request URL.
- Method.
- Status.
- Duration.
- Failed requests.
- Request and response metadata.

Never expose credentials, cookies, authorization headers, or sensitive response bodies by default.

Inspection must be bounded to prevent excessive data transfer.

## 11. Development Workflow Integration

### 11.1 Terminal

When a user runs:

```bash
bun run dev -- --port 3000
```

Larpable should:

1. Detect the process.
2. Discover its listening port.
3. Verify the port is accepting connections.
4. Register port `3000`.
5. Display it in the Ports panel.
6. Offer to open it in the browser.

### 11.2 Automatic URL Detection

Detect development URLs printed in terminal output.

Examples:

```text
http://localhost:3000
http://127.0.0.1:5173
http://localhost:8000
```

Render recognized URLs as clickable links.

Clicking a workspace-local URL must open it in Larpable's browser and resolve it against the correct workspace.

Terminal output detection is supplementary. Port discovery must also work when applications do not print a URL.

### 11.3 Explorer

Integrate browser navigation with Explorer.

Support:
- Open application source files referenced by inspection.
- Navigate from browser errors to source files where source maps provide reliable locations.
- Open related files in Explorer.
- Add selected browser elements as Composer context.

### 11.4 Composer

Support structured browser context:

```text
@browser
@browser[tab-id]
@browser[element-id]
@browser[screenshot]
```

The Composer must allow the user to ask:

- Inspect this page.
- Fix this component.
- Reproduce this error.
- Improve this form.
- Make the page responsive.
- Compare the implementation with this screenshot.

Browser context must reference the actual browser session and selected resources rather than blindly copying entire page contents.

## 12. Agent Activity

Browser operations must integrate with the existing agent activity timeline.

Example:

```text
Browser
  Navigated to localhost:3000
  Inspected accessibility tree
  Found 3 form fields
  Captured screenshot
  Detected 2 console errors
```

Requirements:
- Group related browser operations.
- Compress repetitive tool activity.
- Expand individual actions.
- Display durations.
- Display failures.
- Link activity to browser tabs.
- Allow opening the corresponding browser state.

Do not introduce a second event system.

## 13. Development Server Preview

Provide a convenient development-server experience.

For every ready HTTP port, provide:

- Open in Browser.
- Open in New Tab.
- Copy URL.
- Reload.
- Stop process where authorized.

Support configurable viewport presets:

- Desktop.
- Laptop.
- Tablet.
- Mobile.

Allow custom viewport dimensions.

Viewport resizing must trigger the actual page's resize behaviour.

Do not simulate responsive rendering by scaling a screenshot.

## 14. Downloads and Uploads

Support normal browser download behaviour.

Requirements:
- Detect downloads.
- Display download progress.
- Save approved downloads into the workspace.
- Allow the user to choose a destination.
- Prevent arbitrary host filesystem writes.
- Enforce file size limits.
- Handle interrupted downloads.

Support file uploads from the workspace through a controlled gateway mechanism.

Do not expose unrestricted filesystem access to browser pages.

## 15. Security

Security is mandatory because the gateway bridges browser requests and workspace services.

### Workspace Isolation

- Every route must resolve to an authorized workspace.
- A workspace must never access another workspace's ports.
- Validate workspace and port ownership on every connection.
- Revoke access when authorization expires.

### Network Security

- Do not allow arbitrary destination forwarding.
- Only route approved workspace-local ports.
- Prevent gateway SSRF.
- Prevent access to host services and infrastructure metadata.
- Validate port ranges.
- Restrict unsupported protocols.
- Enforce connection and request limits.

### Browser Isolation

- Use an isolated preview origin.
- Do not execute untrusted preview content in the primary Larpable application origin.
- Preserve appropriate browser sandbox boundaries.
- Avoid leaking authentication credentials.
- Scope cookies and storage to the correct preview origin.

### Gateway Security

- Authenticate every workspace route.
- Use short-lived, scoped authorization.
- Avoid bearer credentials in URLs.
- Protect WebSocket upgrades.
- Enforce request size limits.
- Enforce idle timeouts.
- Prevent unbounded streaming connections.
- Redact sensitive headers from logs.

### Network Access Policy

A development server may itself make requests to other services.

Do not accidentally turn the preview gateway into an unrestricted network proxy.

Only the intended workspace port should be reachable through the browser route.

## 16. Reliability and Performance

Requirements:

- Incremental response streaming.
- WebSocket backpressure.
- Efficient connection handling.
- Bounded memory usage.
- Port health checks.
- Connection timeouts.
- Request cancellation.
- Browser crash recovery.
- Gateway reconnection.
- Stale port cleanup.
- Workspace suspension handling.

The browser must display meaningful states:

- Connecting.
- Loading.
- Ready.
- Connection refused.
- Port unavailable.
- Workspace disconnected.
- Gateway unavailable.
- Access denied.

Do not leave the user with an indefinite loading screen.

## 17. Observability

Provide internal diagnostics for:

- Workspace ID.
- Port.
- Gateway route.
- Upstream connection status.
- Request duration.
- WebSocket connection state.
- Proxy errors.
- Port discovery events.
- Authorization failures.

Logs must not contain secrets or sensitive application data.

Make it possible to diagnose why a development server is reachable in the terminal but not in the browser.

## 18. Testing

### 18.1 Port Forwarding Tests

Start a real HTTP server inside Unkernel and verify:

```text
http://localhost:3000
```

renders its actual response in the Larpable browser.

Test:

- HTTP GET.
- POST with JSON.
- PUT and DELETE.
- Query parameters.
- Path handling.
- Redirects.
- Cookies.
- Static assets.
- Large responses.
- Streaming responses.
- Port unavailable.
- Server termination.
- Server restart.
- Multiple ports.
- Multiple workspaces.

### 18.2 WebSocket Tests

Start a WebSocket server inside Unkernel.

Verify:
- Upgrade.
- Bidirectional messages.
- Connection closure.
- Reconnection.
- Backpressure.
- Long-lived connections.

### 18.3 HMR Tests

Run a real Bun or Vite development server.

Verify:
1. Open the application in the Larpable browser.
2. Modify a source file.
3. The development server detects the change.
4. HMR reaches the browser.
5. The application updates without a full reload where supported.

This is a release-blocking acceptance test.

### 18.4 Browser Tests

- Multiple tabs.
- Back and forward.
- Reload.
- Navigation.
- External URLs.
- Workspace switching.
- Browser session recovery.
- Viewport resizing.
- Downloads.

### 18.5 Agent Tests

- Navigate to local development server.
- Capture screenshot.
- Inspect accessibility tree.
- Select and inspect an element.
- Click a button.
- Fill a form.
- Read console errors.
- Detect failed requests.
- Verify user-agent interaction coordination.

### 18.6 Security Tests

- Cross-workspace isolation.
- Unauthorized port access.
- Host service access prevention.
- SSRF prevention.
- WebSocket authorization.
- Credential leakage.
- Oversized requests.
- Long-lived connection limits.

**Coverage:** Greater than 90% for newly introduced business logic.

All existing tests must continue to pass.

## 19. Implementation Phases

### Phase 1 — Unkernel Networking Foundation

- Audit the actual Unkernel SDK and networking capabilities.
- Verify guest-local TCP access.
- Establish the Unkernel port adapter.
- Implement workspace-scoped port discovery.
- Implement port lifecycle management.
- Verify HTTP access to guest loopback.

### Phase 2 — Port Gateway

- Implement authenticated workspace routing.
- Implement HTTP reverse proxy.
- Implement streaming.
- Implement WebSocket proxying.
- Implement SSE.
- Implement connection lifecycle and cancellation.
- Implement workspace isolation.

### Phase 3 — Browser UI

- Address bar.
- Navigation.
- Tabs.
- Browser rendering surface.
- Session management.
- Localhost URL resolution.
- External browsing.

### Phase 4 — Development Workflow

- Ports panel.
- Terminal URL detection.
- Automatic port discovery.
- Open in Browser actions.
- Development-server integration.
- HMR acceptance tests.

### Phase 5 — Agent Integration

- Browser tools.
- DOM inspection.
- Accessibility snapshots.
- Screenshots.
- Console inspection.
- Network inspection.
- Shared browser sessions.
- Activity timeline integration.

### Phase 6 — IDE Integration

- Composer browser context.
- Explorer integration.
- Source mapping.
- Downloads and uploads.
- Responsive viewport controls.

### Phase 7 — Hardening

- Security review.
- Performance testing.
- Workspace isolation tests.
- Reconnection.
- Browser acceptance tests.
- Production readiness.

## 20. Definition of Done

The following scenario is mandatory:

**User action:**

```bash
bun run dev -- --port 3000
```

**Expected behaviour:**

1. Bun starts the development server inside Unkernel.
2. Larpable detects port `3000`.
3. Port `3000` appears in the Ports panel.
4. User opens the Larpable browser.
5. User enters `localhost:3000`.
6. Larpable routes the request into the correct Unkernel workspace.
7. The actual Bun-served application renders.
8. Static assets load.
9. Client-side routing works.
10. WebSockets work.
11. HMR works.
12. The agent can inspect and interact with the same application.
13. The application remains isolated from other workspaces.

Additional acceptance requirements:

- Multiple development servers work simultaneously.
- Multiple workspaces remain isolated.
- External websites remain accessible.
- Browser sessions behave predictably.
- No public tunnel is required for ordinary development previews.
- No application-specific proxy configuration is required.
- Greater than 90% coverage for new business logic.

## 21. Instructions to Implementation Agent

Before implementation:

1. Study the entire Larpable repository.
2. Study the actual Unkernel SDK and its networking implementation.
3. Inspect how Larpable provisions and accesses Unkernel workspaces.
4. Verify how guest-local TCP connections are established.
5. Verify whether the execution environment exposes `vm.connect()`, `vm.fetch()`, or equivalent capabilities.
6. Determine where the port gateway should run.
7. Determine the browser rendering architecture and origin isolation strategy.
8. Inspect existing agent tools, terminal integration, and event infrastructure.
9. Produce an implementation plan with explicit architectural decisions.

Do not invent Unkernel APIs.

Do not assume guest services are directly reachable from the user's browser.

Do not expose development servers publicly as a workaround.

Do not implement the browser as a basic iframe with no workspace-aware networking.

Do not compromise application-origin isolation to simplify DOM inspection.

Do not implement the entire feature as one large change. Complete and validate each phase independently.

**The first milestone is simple: run a real HTTP server inside Unkernel and successfully render it by entering `localhost:<port>` in Larpable's browser. Everything else builds on that foundation.**
