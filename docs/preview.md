# The preview

The preview shows the site the guest actually built. Not a mock, not a sandboxed copy of
the source: the bytes under the project's publish directory, served over HTTP, rendered in
an iframe at real URLs.

This page explains how that works, why the pieces are split the way they are, and what a
previewed site cannot do.

## The three places a preview runs

```
  guest                          page                         iframe
┌──────────────────┐      ┌────────────────────┐      ┌──────────────────────┐
│ preview-server   │ HTTP │ proxy.ts           │      │ sandbox="allow-      │
│ (Node, serves    │◄────►│ routing.ts decides │─────►│ scripts allow-forms" │
│  dist/ on port)  │  TCP │ every header       │      │ allow-same-origin    │
└──────────────────┘      │            │       │      └──────────────────────┘
                          │            ▼       │
                          │   preview-sw.js    │
                          │  (holds a snapshot)│
                          └────────────────────┘
```

- **`src/preview/guest-server.ts`** writes a Node script into the guest
  (`.larpable/preview-server.mjs`), starts it on the port the user chose in Settings
  (`5173` by default; `DEFAULT_PREVIEW_PORT` is `8123` when no setting is given) and waits for
  its `LARPABLE-PREVIEW-LISTENING` line. The image has no `python3`, `busybox`, `php` or `ruby`
  (measured — see the comment at the top of that file), so Node is the only runtime
  available, and `RuntimeBootstrap` has already warmed it. The same setting fields the build
  directory the server is rooted at, so a project that emits `build/` does not have to lie
  about `dist/`.
- **`src/preview/routing.ts`** decides everything that depends only on a path: what a
  preview URL means, which file answers it, the `Content-Type`, the cache policy, whether
  an SPA deep link is rewritten, and whether the build is stale. It has no browser and no
  guest dependency, so it is unit-tested directly.
- **`src/preview/transport.ts`** is how the build and attached previews reach the guest:
  `kernel.fetch()` over the guest's loopback. On the host that is unkernel's HTTP/1.1
  client; in a test it is a table. (It is not the only way in: `kernel.connect(port)` opens a
  raw TCP stream to the guest's loopback, which the port gateway below speaks HTTP over.)
- **`src/preview/proxy.ts`** composes the two: it answers a preview URL from the guest
  using routing's decisions, and it collects a whole build into a snapshot (every file
  fetched, every header decided once) that the service worker can hold.
- **`public/preview-sw.js`** answers `fetch` events on `/__preview__/<buildId>/…` out of
  that snapshot, so a previewed page's own `import()` and `<link rel=stylesheet>` never
  make a round trip into the guest.
- **`src/ui/preview-frame.tsx`** renders the iframes (one per browser tab, see "Browser tabs"
  below) and the states around them.

## Why a service worker, and not a blob URL

A Vite build emits `<script type="module" src="/assets/index-abc123.js">`, CSS that
references `/assets/font-def.woff2`, dynamic `import()` calls, and — if the project has a
router — code that reads `location.pathname`.

A `blob:` URL satisfies the first of those and breaks on all the others, because every
relative URL resolves against the blob, not the site. A service worker at
`/__preview__/<buildId>/` gets them right for the same reason Netlify does: the browser
resolves those URLs normally, and something is listening.

The worker is registered as a **module** worker (`type: "module"`), with scope
`/__preview__/`. That scope is below the script's own directory (`/`), so it needs no
`Service-Worker-Allowed` header.

## Staleness: a preview never serves the previous build

Every build gets a new id. Three things enforce it:

1. the URL contains the id (`/__preview__/b-17/…`), so a page is pinned to a build;
2. the worker refuses a request whose id is not the current one with **409** and a message
   naming both builds — it does not fall back to the current bytes;
3. the proxy does the same, and checks before it fetches anything, so a stale request
   never reaches the guest.

The point is that "the preview is showing the old version" is the failure mode users
cannot diagnose. A 409 says it.

## The sandbox, and what it costs

```tsx
sandbox = "allow-scripts allow-forms allow-same-origin";
```

`allow-same-origin` is in that list because of a measurement, not a preference. Chromium does
not hand a sandboxed frame's requests to a service worker unless the frame has an origin that
matches the worker's scope. With `allow-scripts` alone the frame is opaque: the worker
registers and activates, `clients.matchAll()` never lists the frame, and
`/__preview__/<buildId>/` is answered by the dev server — or by Netlify's `/*` redirect in
production — with the app's own `index.html`, which then throws on `indexedDB` in an opaque
origin. The pane went blank. That measurement is why this attribute is here.

Sharing the app's origin has a second consequence. This app is cross-origin isolated, and an
embedded same-origin document without its own `Cross-Origin-Opener-Policy` is refused with
`net::ERR_BLOCKED_BY_RESPONSE`. So a previewed document is served with
`cross-origin-opener-policy: same-origin` **and** `cross-origin-embedder-policy: require-corp`
(COOP alone still failed) plus `cross-origin-resource-policy: cross-origin`.
`PREVIEW_DOCUMENT_HEADERS` in `src/preview/routing.ts` is that decision; it goes out on the
build's HTML and on the plain-text error bodies, which an iframe may equally be showing.

The cost, stated plainly: a previewed site shares this app's origin, so it can read and write
the app's `localStorage` and `indexedDB` (the project list, the conversations), and it can
remove its own `sandbox` attribute. What keeps that from being worse than it sounds: the build
is the user's own project — code their own agent wrote, in a VM that already runs its
`postinstall` scripts — and this app keeps no provider key, token or secret in origin
storage, so a preview has nothing worth taking that the user cannot already see. The genuinely
isolated answer is a separate origin for previews; that is its own piece of work, and stating
the trade is better than hiding it.

Deliberately still absent: `allow-top-navigation`, `allow-popups`, `allow-modals`,
`allow-downloads` — a preview must not be able to leave the app, open a window, freeze it with
`alert()`, or drop a file on the user's disk.

## Documented limits: what a previewed site cannot do

These are consequences of the sandbox and of the origin it shares, not bugs. They are
listed so a user who sees one knows where to look.

| A previewed site cannot… | Why | What the user sees |
| --- | --- | --- |
| load a font, image, stylesheet or frame from a CDN that sends no `Cross-Origin-Resource-Policy` | the preview is cross-origin isolated (`require-corp`) | the asset is blocked in the preview but loads on the deployed site; self-host it or send CORP/CORS from the CDN |
| rely on storage being its *own* | the frame shares the app's origin | a project that writes `localStorage` writes the app's: it survives a reload, but it is not per-project |
| register a service worker outside `/__preview__/` | the preview worker owns that scope | a PWA's offline mode registers, but never controls the app |
| `alert()` / `confirm()` / `prompt()` | no `allow-modals` | the call returns without showing anything |
| open a popup, or navigate the top window | no `allow-popups` / `allow-top-navigation` | `window.open` is a no-op; a `target=_top` link does nothing |
| use WebAssembly modules over 4 KB without CORS headers | the worker is the server | fine for a normal build — the worker sends `access-control-allow-origin: *` |

**Assets that are not HTTP-servable at all.** Two cases exist and both are handled by
refusing rather than guessing:

- **A build that produced no HTML entry point** cannot be previewed. There is nothing to
  render, so the preview reports the empty/publish-directory problem from
  `collectPreviewSnapshot` instead of showing a blank frame. A publish directory that
  contains only assets (a library build) is not a site.
- **A file whose bytes are not a document** — a `.wasm`, a font, an image — is served with
  its real type and `x-content-type-options: nosniff`, and is only ever fetched by the
  page, never opened as the preview itself.

Storage in a preview is the app's storage, not the site's. Anything a site must keep — a
login, a cart, a draft — belongs on the deployed site, where the origin is its own.

## The message protocol

| Direction | Message | Meaning |
| --- | --- | --- |
| page → worker | `larpable:preview:publish` | here is a whole build: `{ buildId, fallbackPath, files }` |
| worker → page | `larpable:preview:published` | `{ buildId, files }` — how many files were accepted |
| page → worker | `larpable:preview:clear` | forget the build |

Forwarding a running server's requests (attached sessions `app-*`, and the `port-<n>` routes
below) uses a second set:

| Direction | Message | Meaning |
| --- | --- | --- |
| page → worker | `larpable:preview:forward:install` | `{ buildId }`: this session is forwarded (fast path) |
| worker → pages | `larpable:preview:forward` | `{ requestId, url, method, buildId, headers, hasBody, stream: true }` — broadcast |
| page → worker | `larpable:preview:forward:claim` | `{ requestId, stream: true }` **plus a transferred `MessagePort`** — "mine" |
| worker → page (port) | `{t:"body", body}` | the request body (`ArrayBuffer` or null), once |
| page → worker (port) | `{t:"head", status, statusText, headers, hasBody}` | headers as ordered pairs |
| worker → page (port) | `{t:"pull"}` / `{t:"cancel", reason}` | one chunk wanted / the request is over: the frame aborted or stopped reading (at any stage, before or after the head), the upload was over the cap, the claim came too late, or the 30 s budget ran out |
| page → worker (port) | `{t:"chunk", bytes}` / `{t:"end"}` / `{t:"error", message}` | the streamed body |
| page → worker | `larpable:preview:forward:reply` | the legacy single answer, for a claim without a port |

The port is created by the **claiming** page (`src/preview/forward-channel.ts`), because the
request is broadcast to every window and a port can be transferred only once. One chunk per
`pull` is the backpressure: the frame's reading pace sets the page's read of the guest socket,
which sets the guest's (vsock credit). A body that stops arriving errors after five minutes on
either side rather than leaving a frame loading forever.

Publishing **waits for the confirmation**. `postMessage` succeeds whether or not anything
is listening, so without a reply a failed publish looks exactly like a successful one — and
the iframe would show the previous build while the UI claimed a new one. If the reply does
not arrive in time, the publish is reported as a failure.

## Testing the preview

| What | Where |
| --- | --- |
| URL parsing, MIME, cache policy, fallback, staleness | `tests/preview-routing.test.ts` |
| worker answers, and agrees with routing | `tests/preview-service-worker.test.ts` |
| proxy decisions and snapshot collection | `tests/preview-proxy.test.ts` |
| registration, publish protocol, timeouts | `tests/preview-client.test.ts` |
| sandbox policy and pane states | `tests/preview-frame.test.tsx` |
| the app's state machine, phases and wording | `tests/preview-controller.test.ts` |
| the build id and the publish-directory listing | `tests/preview-build-id.test.ts` |
| the pane's phase → state mapping and controls | `tests/preview-pane.test.tsx` |
| tabs: sessions, placement, limit, history, zoom, persistence | `tests/browser-tabs.test.ts`, `tests/port-browser.test.tsx` |
| the guest server itself | `tests/preview-guest-server.test.ts` |
| the project's `dev`/`start` facts, and running one | `tests/preview-app-server.test.ts` |
| the hook's ownership of a server it started | `tests/use-preview.test.tsx`, `tests/preview-dev-refresh.test.tsx` |
| a real guest serving a real build | `LARPABLE_GUEST_TESTS=1 bun run test:guest` |

## The pane looks like a browser, and never fakes it

The pane is wrapped in the chrome of a browser — a strip of real tabs (see "Browser tabs" below),
back/forward, an address bar, a reload, and a device toolbar — because a bare iframe cannot answer "where am I, and can I
go back". A previewed site that routed to `/about` looked identical to its home page, and its
URL was unobtainable.

The imitation is governed by three rules, and each is a test rather than a promise:

- **Nothing is invented.** The address bar shows the path the active tab's frame is *actually* on
  (`/__preview__/<buildId>/<path>`), read from `contentWindow.location` and stripped of the
  build prefix by `pathFromFrameUrl()`; a URL that does not belong to this build returns `null`
  and is not written down. Back and forward are `disabled` whenever the pane's own history has
  nowhere to go, which at the start of every build is both of them.
- **The arrows are the pane's, not the window's.** The history in `src/ui/preview-browser.ts`
  lists the paths the frame *visited*; it is not the browser's session history. Pushing entries
  into the app's own history would break the Back button that gets a user out of the preview,
  and driving back/forward through `history.back()` could leave the app entirely.
- **The address follows the frame; the frame does not follow the address.** The address is
  polled every 500 ms and updated on `load`. If the frame's `src` were derived from that value,
  React would rewrite the attribute half a second after an SPA navigated and the browser would
  reload the document — throwing away client-side state and looking like a crash. So the frame's
  URL comes from `PreviewNavigation` ("what we last asked it to load"), which only an explicit
  back/forward/reload/new-build changes.

Reload is a reload, not a repaint: it re-navigates the frame to the path on screen (not the
build's root) *and* asks the controller to re-publish the build id it is showing, so a reload can
never swap in a different build's bytes. The acceptance run asserts the document is new by
setting a property on the old document's `window` and checking it is gone afterwards.

The device toolbar is a device toolbar, not a phone: desktop fills the pane, tablet is 834 × 1112
CSS px, mobile is 390 × 844, and the size it applies is stated — with its limit, sizing only, no
touch events, no device pixel ratio — in the **tooltip of the button that applies it** rather than
in a readout of its own, so the row stays three pictograms wide. `src/ui/viewport.ts` owns those
numbers; `src/ui/components/tooltip.tsx` paints the bubble (CSS-only hover and `:focus-visible`,
never a native `title` on the same control). `src/ui/preview-pane.tsx` no longer prints the build's
progress or a publish's progress in a row either: that is a toast now (`docs/toast.md`), and the
strip above the frame keeps only a failed build's reason.

| File | Job |
| --- | --- |
| `src/ui/preview-browser.ts` | The URLs, the history and the reducer: what a click *does* |
| `src/ui/browser-tabs.ts` | The tabs, per workspace: open/close/activate/cycle, per-tab history and zoom, placement, persistence |
| `src/ui/preview-chrome.tsx` | The tab strip (and its phone switcher), the navigation bar and the device toolbar |
| `src/ui/preview-frame.tsx` | The sandboxed iframes (one layer per tab), the failure surface, the layout |

## How the app drives it

The modules above are each honest about one step. The order they run in, and what the pane
says while they do, lives in two files:

| File | Job |
| --- | --- |
| `src/preview/controller.ts` | The state machine: booted machine → listed `dist/` → build id → published snapshot. Plain TypeScript, so `scripts/` can drive the same object the app does. |
| `src/ui/use-preview.ts` | The React binding: owns the controller's lifetime and turns phases into renders. |
| `src/ui/preview-pane.tsx` | Maps a phase onto the sandboxed frame and says how the bytes are arriving. |
| `src/preview/build-id.ts` | The id in the URL, and the recursive listing it is derived from. |

The phases are the user's experience, not the implementation's:

| Phase | The pane shows |
| --- | --- |
| `idle` | nothing on the status line, and no publish button of its own: the browser bar's reload arrow publishes |
| `starting` | Prod on: `Starting the guest's server for dist/…`. Prod off: `Nothing answers on guest port 5173 yet, so the preview is starting the project's server…`, then the command itself, e.g. `Starting bun run dev in the guest, on port 5173…`. Either way this is a real `node` start, seconds to a minute |
| `publishing` | `Reading N files out of the guest…` |
| `ready` | the iframe, plus whether a **worker** or the **guest** is serving |
| `failed` | the reason in full, e.g. `There is no build to preview: dist/ is empty or missing in the guest.` |

Three decisions in that mapping are worth knowing:

- **A preview is asked for, never automatic.** Starting the guest's server costs a process
  launch and the snapshot costs one pass over `dist/`; doing that on page load would spend a
  user's battery on a preview of an empty directory.
- **A failed publish keeps the server.** Only a *start* failure drops the session, so a
  retry after a transient publish error does not pay the cold-start cost again — and the
  previous build stays published, so the pane keeps working instead of going blank.
- **The build id prefers the build manager's.** `BuildResult.id` names the build that
  produced the files; when the caller has none (a preview of "whatever is in `dist` right
  now"), `deriveBuildId()` fingerprints the recursive listing — paths and sizes, sorted.
  Content-hashing every file would double the cost of publishing for a distinction a real
  build rarely needs: Vite renames every asset whose bytes changed, so the listing changes
  too. The consequence is the property the whole design exists for: a new build means a new
  URL, so a page pinned to the old one gets a `409` instead of old bytes.

```ts
const preview = usePreview({ environment, http: environment.guestHttp });
// …in the pane:
<PreviewPane phase={preview.phase} onRefresh={() => preview.refresh()} available={preview.available} />
```

A caller that already knows the build id passes it through — this is what the agent flow
will do once `BuildManager.onBuilt` is wired to the pane:

```ts
preview.refresh(build.id); // `/__preview__/build-mf3k2-1/…`
```

## Prod off: the arrow runs the project's own server

With **Prod** off the preview builds nothing. It shows what the project serves *itself* —
Vite, Next, Express, whatever `package.json` names — forwarded request by request out of the
guest (`src/preview/attach.ts`). The bytes are the dev server's, HMR and all, so a source
change shows up the way it does in a terminal.

That used to be a control that could not keep its promise. The reload arrow said "attach to
whatever answers on the port", and on a fresh project nothing answered, so the one button that
offers a preview could only report an empty port. The arrow now **starts** the server:

1. **Probe the port first.** One `GET http://127.0.0.1:<port>/` through the same `http()` door
   every forwarded request uses. *Any* HTTP status means something answers — a `404` from an
   unrelated process is still a listening socket, and duplicating or killing it would be worse
   than showing its answer.
2. **Nothing answers, so start the project.** `readStartScript()` in
   `src/preview/app-server.ts` reads `package.json` from the *project* — not from the publish
   directory — and prefers `scripts.dev`, then `scripts.start`, with the package manager taken
   from the lockfile (`bun run dev`, `pnpm start`, …). `startAppServer()` runs it with `PORT`
   set to the Settings port, so the URL in the address bar is the port the app really listens
   on.
3. **Attach to whatever came up.** The forwarder knocks exactly as before; the start's only job
   was to make something answer.

The two stages are on screen while it happens, because a cold start is seconds to a minute and
a silent wait reads as a broken button.

Three consequences are deliberate:

- **A missing script fails in the project's words.** *No `dev` or `start` script in
  package.json, so the project has nothing to run. Add one — `"dev": "vite"`, for example.*
  A blank script counts as absent.
- **A failed start still knocks.** A server started by hand in the terminal, or one that
  claimed its own port, is attached to even when our start reported `EADDRINUSE`; the probe
  decides, and both sentences are shown rather than one being invented.
- **The controller owns only what it started.** `stop()` kills the session the arrow began —
  before starting a new one, and when the controller is rebuilt (Prod switched on, machine
  replaced). A server that answered the first probe was never ours: it is attached to, never
  killed. A stop that lands mid-start also wins, because `attachTo()` re-reads the controller's
  `generation` after the start returns and stops the session a late start produced, so a pane
  that closed cannot leave a listener behind.

A second press, or a press while a start is still running, attaches instead of starting
another process — the probe answers once the first server is up, and an in-flight run is
shared rather than repeated.

### Why a dev server's modules need rewriting

A built bundle is self-contained: `rebaseDocument` only has to fix the HTML's `/assets/…`
references, because every chunk after that names its neighbours relatively.

A dev server is the opposite. It transforms one module at a time and leaves the specifiers
root-absolute, because it assumes its app owns the origin root:

```js
import "/@vite/client";
import { jsx } from "/node_modules/.vite/deps/react.js?v=abc123";
import "/src/index.css";
const lazy = () => import("/src/lazy.tsx");
const logo = new URL("/logo.svg", import.meta.url);
```

Served from `/__preview__/<id>/`, those requests go to the *host* app, the module graph dies on
the first import, and the page renders as unstyled text — Vite injects a project's CSS from
JavaScript, so one broken import costs every stylesheet. This was a real bug: pressing reload
after `bun i && bun run dev -- --port 1234` showed bare text.

`rebaseModule()` (`src/preview/routing.ts`) rewrites the specifier's leading slash, and only
that, so query strings survive — `/src/index.css?import` becomes
`/__preview__/<id>/src/index.css?import`, and Vite's `?import`, `?direct` and `?v=` variants
keep their meaning. It also rewrites `url(/…)` inside a script, because a dev server hands a
stylesheet over *as* a module (`__vite__css = "body{background:url(/fonts/x.woff2)}"`).

`rebaseDocument()` applies the stylesheet rule to the document as well, so an inline
`<style>body{background:url(/bg.svg)}</style>` and a `style="cursor:url(/x.png)"` attribute are
rebased like a `.css` file. That gap was measured, not guessed: crawling a real Vite dev server
through this code, the inline style was the single request still pointing at the host app.

What it does not rewrite, deliberately:

- **Relative specifiers** (`./local.js`, `../up.js`) — resolving against the module URL is
  already correct.
- **URLs the app computes at runtime** — `fetch("/api/status")`, `history.pushState({}, "", "/x")`.
  These are values, not places the module graph names. An app that hard-codes them cannot be
  proxied from a subpath; that is the standing limit of a server-app preview.
- **Source-map columns**, which shift by the prefix's length. Having devtools open on a
  dev preview is worth more than perfect columns.

Two consequences worth knowing when previewing a dev server through an `app-*` session: the HMR
**websocket** is not carried there (a service worker cannot intercept one — the WebSocket tunnel
below exists only for `port-<n>` routes, so open the server as `localhost:<port>` instead), and a
`<base href="/">` in the document still wins over the pane's URL, as it does for a built preview.

## Guest ports: `/__preview__/port-<n>/` (PRD 07)

`/__preview__/port-3000/<path>` is `http://localhost:3000/<path>` inside the workspace. The
chain is iframe → `public/preview-sw.js` → the page that owns the kernel
(`src/gateway/port-route.ts`, `attachPortGateway`) → `guestHttpRequest`
(`src/gateway/http.ts`) over `environment.guestConnect(3000)` → the guest's server. No body is
buffered on the way: the response streams chunk by chunk, so Server-Sent Events and large
downloads work.

What the gateway does to a request and its answer, and nothing more:

- **Method, path + query, headers and body are carried** (the fragment never leaves the
  browser). `Host` becomes `localhost:<port>`; `Origin`/`Referer` on the Larpable origin become
  `http://localhost:<port>` (frameworks compare them for CSRF). Hop-by-hop headers (RFC 9110:
  `Connection`, `Keep-Alive`, `Proxy-*`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`) are
  dropped both ways; `Accept-Encoding` is forced to `identity` (a service worker's `Response`
  is not decoded by the browser), and a `gzip`/`deflate` answer from a server that ignores it is
  decoded on the page.
- **Cookies live in a per-port jar on the page** (`src/gateway/cookies.ts`). A worker-built
  `Response` cannot set cookies and the worker never sees the browser's `Cookie`, so the gateway
  stores the guest's `Set-Cookie` and replays it; the Larpable origin's own cookies never reach
  the guest. Cookies a page sets with `document.cookie` are not seen (they land on the app's
  origin) — a known limit until the isolated preview origin.
- **Redirects:** a `Location` of `http://localhost:<port>/…` or `http://127.0.0.1:<port>/…`, or
  a root-absolute `/…`, maps to the same route; any other URL is left untouched.
- **No body rewriting** (PRD §5.6). Instead the worker routes a port frame's own root-absolute,
  same-origin *subresource* requests (`/src/main.ts`, `/@vite/client`, `fetch("/api")`) to the
  frame's port, by the requesting client's URL (`clientRouteFor`). What still escapes is a
  root-absolute **navigation** (`<a href="/about">` without client-side routing): it leaves the
  worker's scope and reaches the app. A dedicated preview origin, where the guest owns `/`, is
  the Phase 2 fix.
- **Limits** (`DEFAULT_GUEST_HTTP_LIMITS`): 64 KiB response head, 32 MiB request body, 30 s to
  the response head, 5 min of server silence mid-body. Failures answer with a plain-text page and
  a status from the error code: 502 "Nothing is listening on port 3000 inside the workspace
  (connection refused)", 504 timeout, 413 too large, 403 for a port the workspace has not
  approved (`isPortAllowed`).
- **The upload cap is enforced in the worker**, before it holds the bytes: `MAX_REQUEST_BODY_BYTES`
  in `public/preview-sw.js` is the same 32 MiB (a test asserts it equals
  `DEFAULT_GUEST_HTTP_LIMITS.maxRequestBodyBytes`). A `Content-Length` over it gets a plain-text
  413 without a byte read or a page asked; a body without one is read chunk by chunk and its
  reader cancelled as soon as it passes the cap (413, and the claiming page is told to cancel, so
  the guest is never dialled). `servePortRequest` refuses an oversized body again, defensively.
- **Cancellation reaches the guest at any stage.** The worker listens to the FetchEvent request's
  `signal` (feature-detected): navigating away, an `AbortController` on `fetch()`, or removing the
  iframe posts `{t:"cancel"}` over the request's port even before the response head, the page's
  `ForwardStream.signal` aborts `guestHttpRequest`, and the guest socket closes. A claim that
  arrives after the request is over (fallback answered, aborted) is released at once rather than
  left waiting for a body.
- **WebSockets and HMR are carried by a tunnel**, not by the worker (next section). The HTTP
  path itself still refuses a `101` (`upgrade-not-supported`).
- **Keep-alive** (`src/gateway/pool.ts`): HTTP requests reuse idle guest sockets per port, so a
  dev-server page that loads hundreds of modules does not open a guest connection for each.
  At most 6 idle sockets per port and 32 in total; an idle socket closes after 4 s (below
  Node's 5 s `keepAliveTimeout`, so the gateway rarely races the server's own close); one request
  per socket at a time (no pipelining). A socket goes back to the pool only after a response
  delimited by its own framing (`Content-Length` consumed exactly, or the chunked terminator)
  with no byte past its end, a fully sent request, and no `Connection: close` (HTTP/1.0 needs
  `Connection: keep-alive`); close-delimited bodies, `HEAD`, upgrades, errors, aborts, timeouts
  and cancelled or partly read bodies close it. An idle socket that the server closes, resets or
  writes to is dropped at once. When a reused socket dies before any answer byte, a `GET`/`HEAD`/
  `OPTIONS` (or a request of which nothing was sent) is retried once on a fresh connection. The
  pool is drained when a port closes (`gateway.closePort`) and when the gateway is disposed;
  `installPortGateway({ connectionPool: false })` turns it off. WebSockets always dial their own
  socket.
- **Not carried yet:** HTTPS to guest servers.

The attached `app-*` sessions keep their buffered answer and their rewriting (above); they now
also receive the request's headers and body.

### WebSockets and HMR: the shim and the bridge (PRD 07 §5.3)

A service worker sees a frame's HTTP requests but never `new WebSocket()`, so a dev server's HMR
socket (`/_bun/hmr`, Vite's `ws://<host>/?token=…`, Next's `/_next/webpack-hmr`) needs a
different path. Three pieces:

1. **Injection** (`src/gateway/html-inject.ts`): a `text/html` answer to a *document* request
   (the worker now sends the request's `mode`/`destination`) gets exactly one tag,
   `<script src="/__preview__/ws-shim.js" data-larpable-ws-shim></script>`, right after `<head …>`
   (after any leading `<meta charset>` / `http-equiv` so the encoding declaration stays early),
   or before the first element when there is no `<head>` — never before the doctype. Comments,
   the doctype, `<?…?>`, a UTF-8 BOM and attributes with `>` in quotes are scanned past; a UTF-16
   document is left alone. The rest of the body streams untouched; at most 64 KiB is held while
   looking. A `fetch()` that returns HTML, and every non-HTML answer, are not touched. Answers
   that got the tag carry `x-larpable-ws-shim: 1`.
2. **The shim** (`public/preview-ws-shim.js`, served by the worker at `/__preview__/ws-shim.js`):
   a classic script that runs before the page's own and replaces `window.WebSocket` with a
   spec-shaped class (`readyState`, constants, `binaryType` blob/arraybuffer, `send` of
   string/ArrayBuffer/views/Blob in order, `bufferedAmount`, `close(code, reason)` with the
   browser's validation, `on*` handlers and listeners, `MessageEvent.origin`, `CloseEvent`).
   URL mapping, captured when the shim loads: a URL on the app's own host maps to
   `/__preview__/port-<q>/…` → port *q*, otherwise to the frame's own port (that is what
   `location.host`-based HMR clients produce); `ws(s)://localhost|127.0.0.1|[::1]:<p>/…` → port
   *p* (default 80/443); relative and `http(s):` URLs are resolved like the browser does. Every
   other URL goes to the **native** WebSocket untouched.
3. **The bridge** (`src/gateway/ws-bridge.ts`, installed with the gateway by
   `installPortGateway`): the shim posts `larpable:ws:open` with a `MessagePort` to its top
   window (the app). The bridge checks origin, that the sender is a frame of this page, the port
   (`isPortAllowed`, the same policy as HTTP) and the path, then `openGuestWebSocket`
   (`src/gateway/websocket.ts`) dials `connect(port)`, sends the RFC 6455 upgrade
   (`Host`/`Origin` = `localhost:<port>`, the per-port cookie jar) and validates `101` +
   `Sec-WebSocket-Accept`. Frames (`websocket-frames.ts`) are masked on send and parsed with
   fragmentation, interleaved control frames, UTF-8 checks (1007), protocol checks (1002) and a
   16 MiB message limit (1009); pings are answered; a keep-alive ping after 30 s of silence fails
   a dead server after 30 s more. Whole messages cross the port; the frame acks each one, and
   past 8 MiB unacknowledged the bridge stops reading the guest socket (backpressure through
   vsock credit). `bufferedAmount` falls as the bridge reports bytes written to the guest.

Port protocol (v1) — bridge → shim: `accepted`, `open {protocol, extensions}`,
`message {data, bytes}`, `sent {bytes}`, `error {message}`, `close {code, reason, wasClean}`;
shim → bridge: `send {data}`, `close {code?, reason?}`, `ack {bytes}`. A failure is `error`
then `close 1006` (with the reason in the console), as a browser reports it.

Cleanup: the shim closes its sockets on `pagehide` (1001); the bridge also ends a tunnel when
its `MessagePort` fires `close`, when a sweep finds the frame removed, when discovery reports the
port closed (`closePort`), and when the gateway is disposed. Limits: 32 sockets per frame, 256 in
all, 30 s handshake, 5 s for the server's close answer.

Server-Sent Events need none of this: they are a streamed HTTP answer and work through the worker
as-is (`EventSource` included). Evidence: `docs/evidence/hmr/` (`bun run acceptance:hmr`).

### The address bar and the Ports panel

Typing `localhost:3000` (or `127.0.0.1:3000/path?q=1#frag`, or `http://localhost:3000/`) no
longer attaches an `app-*` session: the pane checks the port against the workspace's discovered
ports (re-polling once), then points the frame at `/__preview__/port-3000/path?q=1#frag`. A port
nothing listens on shows "Unable to connect to localhost:3000 — No service is currently
listening on port 3000 in this workspace." in the pane, never the device's own localhost.
The address bar acts on the active tab only. Reload reloads the port's page (or re-checks a
refused one); a newly published build no longer ends the port view: it is shown in a build tab
(an existing one, else the active tab if it is blank or the tab limit is reached, else a new
tab), and the port tab stays as it was. The wiring is described in `docs/ports.md` ("In the app").

### Opening a preview URL on its own

`/__preview__/<id>/…` is answered by the service worker the running app registered, using a
snapshot or a forwarder that lives in that app's page. It is therefore **not a shareable
page**: open it in a new tab, or paste it to someone else, and nothing is behind it — the
host's SPA fallback answers with the app's own `index.html`. On a static host that used to
mean Larpable booting a Linux machine on an address that promised a preview, and inside a
stale frame, a second machine booting inside itself. The id is a counter (`dev-6` is the sixth
attach since the page loaded), so a copied URL is stale immediately anyway.

`src/preview/orphan-url.ts` decides the case and paints a short page — a heading, one sentence
naming the session, and an **Open Larpable** link — from `src/main.tsx`, before React mounts
and before any machine boots. The test is `navigator.serviceWorker.controller === null`:

| Document | Controlled by the worker? | What happens |
| --- | --- | --- |
| the pane's iframe at `/__preview__/dev-6/` | yes | the preview renders normally |
| a new tab at `/__preview__/dev-6/` | no | the explanation page |
| any other path | no | the app, as usual |

## Browser tabs (PRD 07 §6.1–6.3, §8)

The pane used to have one tab, because it had one thing to show. It now shows two kinds of content,
and a developer wants both at once — the app on 5173 beside its API on 3000, the build beside the
dev server — so it is a browser with tabs. The model is `src/ui/browser-tabs.ts` (pure, no React);
`usePortBrowser` (`src/ui/port-browser.ts`) owns it, and `src/ui/preview-pane.tsx` draws it.

- **What a tab shows.** `build` (the published build, `/__preview__/<buildId>/…`), `port` (a
  workspace server, `localhost:<port>` through the gateway), or `blank` (a New tab before an
  address is typed). A path typed into a blank tab opens the build at that path; `localhost:<port>`
  opens the port. A new publish restarts every build tab at the new build's root.
- **Each tab has its own history.** Back and forward in one tab never move another; it is the
  same history code as before (`preview-browser.ts`), kept per tab.
- **A session belongs to a workspace.** Switching workspace switches session, so a tab can never
  resolve a port against another workspace's machine. Leaving a workspace drops its port tabs'
  gateway answers, so a port tab is re-checked when its workspace is re-entered. Each session's
  addresses and zooms (never the gateway answers) are kept in `localStorage` under
  `larpable.preview.tabs.<workspaceId>`; restored port tabs are checked lazily, when they are
  activated, never pointed at a port blindly.
- **The limit.** A session holds at most 8 tabs (`DEFAULT_MAX_TABS`), because each is a mounted
  frame with its own sockets. At the limit New tab is disabled and its tooltip (on a phone, a line
  under the list) says "8 tabs is the limit: close one to open another." Closing the last tab
  leaves one blank tab, as a browser that keeps its window does.
- **Where "Open in Browser" lands** (the Ports panel, the new-port notice, a terminal link):
  the active tab when it is blank, an empty build tab ("No preview yet"), or already on that port;
  otherwise an existing tab on that port, which is activated; otherwise a new tab; and at the limit,
  the active tab. The address bar always acts on the active tab.
- **Hidden tabs stay mounted.** Every ready tab's frame is a `preview-frame-layer` (`data-tab-id`,
  `data-active`); inactive layers are `visibility: hidden` and inert, not unmounted, so a page's
  document, scroll position, and WebSocket/HMR connection survive a tab switch.

**Keyboard**, honoured only while focus is inside the pane (never taken from the rest of the app,
and keys typed into the frame's own document do not reach it): Ctrl/Cmd+T new tab, Ctrl/Cmd+W
close tab, Ctrl+Tab / Ctrl+Shift+Tab and Ctrl+PageDown / Ctrl+PageUp next / previous tab,
Ctrl/Cmd + `+` / `-` / `0` page zoom in / out / reset. The strip itself is an ARIA tab list:
arrow keys, Home and End move between tabs, Delete closes the focused one.

**Per-tab controls.** While a tab loads, a thin line under the address bar says so (it is
indeterminate: a frame reports no progress) and a **Stop** button appears beside Reload: it calls the frame's `window.stop()`, or cancels a port check still in flight (the tab then
says "Stopped loading localhost:<port>"). **Copy URL** in the address pill copies
`http://localhost:<port>/path` for a port tab and the full `/__preview__/<buildId>/…` URL (with the
app's origin) for a build tab. **Page zoom** (−, the percentage as a reset button, + in the device toolbar) is per tab, in the
browser's steps from 50 % to 200 %, and is stored with the tab's address.

**Phones.** Below `lg` the strip is not drawn; a button in the address bar showing the tab count
(`preview-tab-switcher`) opens a list where each row activates or closes its tab, ending with New tab.

Known limits:

- Page zoom is CSS `zoom` on the iframe, combined with the fit-to-pane factor (`frameStyleFor`). It
  relies on Chromium's `zoom` semantics (the document is laid out in a viewport `1/zoom` as wide);
  other engines may scale differently.
- Ctrl+T, Ctrl+W and Ctrl+Tab may be reserved by the host browser; they work only when the browser
  delivers them to the page. The tab strip's buttons always work.
- Only the current workspace's tabs are mounted: another workspace's tabs are unmounted, so their
  documents (and sockets) do not survive a workspace switch — only their addresses do.
- Re-opening the port a tab already shows keeps its page on screen while the port is checked
  again, then loads the requested path (a new document). A tab opened on a new port has no
  frame until its check answers.
- External URLs are still refused, in every tab.
