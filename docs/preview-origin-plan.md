# Preview origin isolation — plan (PRD 07 §7, §8, §15)

Status: **deferred (2026-12-03, the user's decision).** Previews stay same-origin with the app;
the risk stays documented in docs/security.md. Nothing here is implemented; revisit only if the
user asks.

## Problem

Port previews load at `/__preview__/port-<n>/` on the app origin in an iframe sandboxed with
`allow-scripts allow-forms allow-same-origin` (`src/preview/sandbox.ts`). `allow-same-origin` is
required because an opaque-origin frame is not a service-worker client in Chromium. The result:
guest code is same-origin with Larpable, so it can read `localStorage` (including a saved
provider key, `src/llm/settings.ts`), reach `parent.document` and the running app, and lift its
own sandbox. Root-absolute navigations also escape the port route.

## Options considered

| Option | Verdict |
|---|---|
| Per-workspace storage key prefixes on the same origin | Rejected: hygiene only; guest can reach `parent.localStorage`, the app DOM and heap. |
| `<iframe credentialless>` | Rejected as a boundary: still origin A, can script `parent`, not SW-controlled. |
| Opaque sandbox (srcdoc/blob) | Rejected: measured — no SW client, relative URLs break. |
| Fenced frames | Rejected: no postMessage/DOM/URL channel; breaks address bar, HMR, agent tools. |
| Storage Access / CHIPS | Not isolation in itself; relevant only to the cross-site fallback. |
| `Origin-Agent-Cluster: ?1` | Adopt as a complement (origin-keyed processes for same-site previews). |
| Separate port / `localhost` vs `127.0.0.1` | Works for dev only; no per-port origin. |
| **Separate preview origin per (workspace, port)** | **Recommended.** |

## Recommendation

Serve each previewed (workspace, port) from its own origin,
`https://p<port>-<wsKey>.preview.<domain>`, **same-site** with the app (both under one custom
registrable domain, e.g. app `larpable.dev`, previews `*.preview.larpable.dev`). `<wsKey>` is a
salted hash of the workspace id. The preview host serves only static artifacts: a relay page,
the service worker, an in-frame runtime (WS shim + agent channel) and a bootstrap page.

Gains: the guest owns `/` (no route rebasing); storage, cookies and SW are isolated per
workspace and port by browser rules; same-site avoids third-party-storage breakage; Open in New
Tab works natively.

Transport: the app embeds a hidden relay iframe on the preview origin; the relay registers the
SW and hands the app a `MessagePort`. The SW forwards requests to relay clients; the relay passes
them to the app's existing `attachPortGateway`, and re-transfers the claim port so the body
streams SW↔app directly. The app binds each relay to exactly one (workspace, port) and treats
everything on it as untrusted. WebSockets go shim → `BroadcastChannel` → relay → `ws-bridge`.

Agent tools (Phase 5) use an injected runtime that talks to the app over a validated
`MessagePort`: navigation reports, console, DOM/a11y snapshot, click/type/scroll; network events
come from the SW. Screenshots are best effort across origins.

**Fallback without a custom domain:** a second `*.netlify.app` site (cross-site). It still removes
access to app storage, DOM and memory, but cannot give the guest `/` per port, workspaces share
its storage (wiped on switch), and it may break when third-party storage is blocked.

## Phases

- **A** — preview-origin helpers (`src/preview/preview-origin.ts`), static relay/bootstrap/SW
  artifacts, dev host `*.larpable.localhost` in Vite, production preview site + headers.
- **B** — relay transport (`src/gateway/relay.ts`), `install.ts`/`port-route.ts`/`ws-bridge.ts`/shim
  changes, jars keyed by (workspace, port), UI URL mapping; warned legacy fallback.
- **C** — move build snapshots and `app-*` sessions off the app origin; remove the app-origin SW.
- **D** — in-frame runtime + agent browser tools (overlaps PRD 07 Phase 5).
- **E** — docs and hardening.

Rough effort: A+B 4–6 days, C 2–3, D 4–6, E 1.

Acceptance (real Chromium, `scripts/isolation-acceptance.ts`): guest cannot read the provider key
or `parent.document`; `/about` and `fetch("/api")` reach the guest; HMR 18/18; two workspaces/ports
do not share storage or cookies; new tab works; third-party-cookie blocking and incognito still
render; app and preview in different processes.

## Decisions needed

1. **Domain:** use a custom domain (e.g. `larpable.dev` + `*.preview.larpable.dev`) for the full
   design, or ship the single-origin `*.netlify.app` fallback?
2. **Preview host:** wildcard subdomains on Netlify need Netlify DNS and a support request (not
   self-serve, Free-plan availability unconfirmed); a Cloudflare Worker serving the four static
   files is the alternative.
3. Origin per (workspace, port) vs per (tab, workspace, port) — two tabs on one workspace would
   otherwise share a SW partition.
4. Agent screenshots: allow `getDisplayMedia` (permission prompt) or in-frame rendering only?
