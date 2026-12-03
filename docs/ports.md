# Workspace port discovery

PRD 07 §4.2-4.5 and §11.1-11.2: Larpable finds the TCP servers listening inside a
workspace's Linux guest and keeps a lifecycle record for each, so the browser, the gateway
and a Ports panel can offer `localhost:<port>` without asking the user for a port number.

Code: `src/ports/`. Tests: `tests/ports/`.

| File | Role |
|---|---|
| `proc-net-tcp.ts` | Pure parser for `/proc/net/tcp` → LISTEN sockets (address, port, inode, uid). |
| `ss.ts` | Pure parser for `ss -ltnpH` → port owners (pid, process name, every owner). |
| `registry.ts` | `WorkspacePort` (PRD §4.3) and the pure `reconcilePorts` lifecycle; `createPortRegistry` with `subscribe`. |
| `discovery.ts` | `createPortDiscovery(...)`: the poll loop over the `ExecutionEnvironment`. |
| `terminal-urls.ts` | `findTerminalUrls(text)`: dev-server URLs in terminal output (supplementary). |
| `react.ts` | `usePorts(discovery)`: the port list for React, re-rendering on lifecycle events only. |

## Why polling, and what is polled

The Unkernel SDK has no listen events, so the guest is inspected (PRD 07 audit D8). Measured
in the Debian guest:

| Source | Cost | Gives |
|---|---|---|
| `cat /proc/net/tcp` | 0.2-0.4 s | every IPv4 socket: state, address, port, uid, inode |
| `ss -ltnpH` | ~0.6 s | owning pid + process name (`node-MainThread`) |
| `cat /proc/<pid>/cmdline` | ~0.3 s | the full command (`node server.js 3000`) |
| `/proc/*/fd` scan | 5.4 s | not used |

There is no `/proc/net/tcp6` (the guest has no IPv6; `::` binds fail with `EAFNOSUPPORT`),
and no `netstat`, `lsof`, `python3` or `busybox`.

Every `intervalMs` (default 3 s) discovery reads `/proc/net/tcp`. Only when the set of
`port/inode` pairs changes does it run `ss`, and only for a pid it has not seen does it read
`/proc/<pid>/cmdline`. Commands are argv, never shell strings, and each has a timeout
(`commandTimeoutMs`, default 5 s). Polls never overlap; `refreshNow()` runs one after any
poll in flight (a terminal that printed a URL can call it to skip the wait).

## Lifecycle (`registry.ts`)

`reconcilePorts(previous, observation, now, { graceMs })` → `{ state, events }`:

- first sighting → `port.opened`;
- same port, different pid **or** different socket inode → `port.changed` (`reason:
  "process" | "socket"`): a restart or a reuse by another process; `detectedAt` restarts;
- port missing from a successful poll → `unavailable` at once (`port.updated`), removed with
  `port.closed` once missing for `graceMs` (default 5 s). A watcher restart inside the grace
  period becomes one `port.changed`, not a close/open pair;
- any other difference (status, protocol, command, preview URL) → `port.updated`;
- a poll that only refreshes `lastCheckedAt` emits nothing and notifies no one.

A registry serves one workspace; an observation for another `workspaceId` throws.

## Status and protocol

- Without a `probe`, a LISTEN socket is `ready` with protocol `unknown`: the kernel already
  accepts connections on it.
- With a `probe(port, { timeoutMs, signal })` (the gateway supplies an HTTP probe over
  `guestConnect`), a new socket is `starting` until the probe answers. A reachable answer
  makes it `ready`; its protocol is `http` when the first line is an HTTP status line
  (`HTTP/1.1 200 OK`), else `unknown` (PRD §4.5: arbitrary TCP is never offered as an HTTP
  preview), unless the probe sets `protocol` itself. After `maxProbeAttempts` (3) refusals,
  errors or timeouts the port is `unavailable` but is still probed on each poll. A new
  socket (restart) is probed again. `previewUrl` is set only for `http` ports.

## Failures and disconnection

- A failed or timed-out poll never drops a known port. After `failureThreshold` (3)
  consecutive failures every port is `unavailable`; the next good poll reconciles.
- A failed `ss` keeps the ports without owners and is retried on later polls, at most
  `failureThreshold` times for the same socket set.
- While `environment.status()` is not `ready` no command runs and every port is
  `unavailable`. When the environment reports `ready` again (`onStatus`) discovery polls at
  once; pid, command and probe caches are dropped first, because a reboot reuses them.
- `dispose()` stops the timer, unsubscribes from the environment and aborts commands and
  probes in flight. The registry keeps its last state.

## What is hidden, and why

Only two things, both with a reason:

1. Sockets bound to an address other than `127.x.x.x` or `0.0.0.0`: the SDK's `connect(port)`
   always dials the guest's `127.0.0.1`, so such a server could be listed but never reached.
2. Larpable's own static preview server (`src/preview/guest-server.ts`), recognised by its
   command line containing `.larpable/preview-server.mjs` — not by its port, so a user's
   server on 8123 is still shown. Its content already is the Preview. When the command line
   cannot be read, the port is shown. Override with `isInternal`.

The kernel's kwtty bridge (port 1022) is a vsock port, not TCP, so it never appears in
`/proc/net/tcp`.

## Terminal URLs (supplementary)

`findTerminalUrls(text)` strips ANSI escapes (CSI, OSC hyperlinks, charset selection) and
returns `{ url, port, index, length }` for `http(s)://` URLs on `localhost`, `127.x`,
`0.0.0.0` or `[::1]` with an explicit port; trailing sentence punctuation is dropped.
`index` refers to the stripped text. Discovery does not depend on it (PRD §11.2).

## Observability (PRD §17)

`diagnostics()` returns the workspace id, whether the environment is ready, last poll and
success times, the last error and the consecutive failure count, plus the last 50 events
(`poll.ok`, `poll.failed`, `enrich.failed`, `probe.failed`, `environment.disconnected`,
`environment.reconnected`, `port.event`). `onDiagnostic` receives the same events as they
happen. They carry ports, pids and error messages — never request data.

## Usage

```ts
const discovery = createPortDiscovery({
  environment,                 // ExecutionEnvironment
  workspaceId,
  probe: httpProbe,            // optional, from the gateway
  previewUrl: (port) => `/__preview__/port-${port}/`,
});
discovery.subscribe((ports, events) => { /* … */ });
// React: const ports = usePorts(discovery);
discovery.dispose();
```

## In the app (PRD 07 Phase 1 wiring)

| File | Role |
|---|---|
| `src/ports/http-probe.ts` | `createHttpProbe(connect)`: `HEAD /` over `guestConnect` → `http` (any status line), `unknown` (non-HTTP bytes / closed), not reachable (`ECONNREFUSED`); a timeout throws so a cold dev server is probed again instead of being labelled "not HTTP". |
| `src/ports/access.ts` | `createPortAccess(discovery)`: a port is open when listed and not `unavailable`; on a miss discovery is re-polled once (shared between concurrent misses). Used by the gateway (`isPortAllowed`, which may now be async) and the address bar alike. |
| `src/ui/use-workspace-ports.ts` | One discovery per booted machine and workspace id (active project id or `default`) with the HTTP probe and `previewUrl = /__preview__/port-<n>/`; one port gateway installed per machine with the access policy. Both disposed when the machine or workspace changes. |
| `src/ui/port-browser.ts` | `usePortBrowser`: `open(port, path)` → `connecting` → `open` (frame on `/__preview__/port-<n>/<path>?<query>#<frag>`; the fragment stays browser-side) or `unreachable` ("Unable to connect to localhost:3000 — No service is currently listening on port 3000 in this workspace."). The newest open wins. |
| `src/ui/ports-panel.tsx` | The Ports panel (popover off the preview's device row: port, command, status, Open in Browser, Copy URL `http://localhost:<n>/`), and the "Port 3000 is ready — Open" notice above the frame. Phones reach it from Tools → Ports (`openPorts` intent → Preview stage). |
| `src/gateway/ws-bridge.ts` | The WebSocket tunnel for port frames (PRD 07 §5.3): installed with the gateway, same `isPortAllowed` policy and cookie jars. `use-workspace-ports.ts` calls `gateway.closePort(port)` on `port.closed`, so a stopped server's tunnelled sockets end at once. See `docs/preview.md`, "WebSockets and HMR". |
| `src/ui/terminal-links.ts` | xterm link provider: printed local URLs open in the preview (`TerminalPanel.onOpenLocalUrl`). |

Every entry point — the address bar's `localhost:3000` / `127.0.0.1:3000/path?q=1#f`, the
panel's Open, the notice, a terminal link — goes through `usePortBrowser.open`. External
`http(s)` URLs are still refused by `preview-address.ts`: they are never routed into the guest.
Only ready HTTP ports get Open; a database is listed, never offered as a page.

## Ports panel actions (PRD 07 §4.5)

Each row in the Ports panel (`src/ui/ports-panel.tsx`) offers:

| Action | Offered for | What it does |
|---|---|---|
| Open in Browser | ready HTTP ports | The in-app preview, via `usePortBrowser.open`. |
| Open in New Tab | ready HTTP ports, while the port gateway is `ready` | `window.open(<origin>/__preview__/port-<n>/, "_blank", "noopener,noreferrer")`. The preview service worker answers a top-level navigation to a port route the same way it answers the frame (it forwards to the Larpable tab that owns the machine), so the tab works while a Larpable tab with the machine is open; otherwise the worker shows its "No Larpable tab is serving the workspace's ports" page. Disabled with the reason as its tooltip while the gateway is idle or failed. The tab shares the app's origin exactly as the preview frame does (see `src/preview/sandbox.ts`). WebSockets (and so HMR) do not work in such a tab: the injected shim (`public/preview-ws-shim.js`) asks its *top* window for the tunnel, and a standalone tab is its own top with no bridge, so `new WebSocket` there fails. Use the in-app preview for HMR. |
| Copy URL | every port | Copies `http://localhost:<n>/`. |
| Inspect process | every port | Inline detail under the row: pid, command, status and protocol, detected and last-checked times. |
| Stop process | every port with a known pid (inside Inspect) | Asks for confirmation first, then `stopPortProcess` (`src/ports/stop.ts`) runs `kill -TERM <pid>` in the guest through `executeArgv` (an argv, never a shell string; the same transport discovery uses) and re-polls discovery (`refreshNow`) so the row turns unavailable promptly. A success or failure is a toast (`port-stop`). |

Stop is guarded twice: `parseStoppablePid` accepts only the decimal digits of an integer between
2 and `MAX_GUEST_PID` (never pid 1, never a negative "process group" pid, nothing a shell could
read), and immediately before signalling, the pid must still be the one discovery lists as the
port's owner, so a pid reused by another process since the last poll is refused. A confirmation
that is pending when the port's owner changes lapses. Non-HTTP ports (a database) can be
inspected and stopped but are never offered as pages.
