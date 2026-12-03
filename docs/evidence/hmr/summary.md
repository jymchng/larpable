# WebSocket, SSE and HMR acceptance (PRD 07 Phase 2: §5.3, §5.4, §18.2, §18.3)

2026-12-03T00:28:47.698Z — http://127.0.0.1:5196

| step | desktop | phone |
| --- | --- | --- |
| 1 boot | PASS (41.8 s) | PASS (47.9 s) |
| 2 warm runtime (bun --version) | PASS (283.6 s) | PASS (266.6 s) |
| 3 start the WebSocket/SSE server (:3001) and Bun's HMR dev server (:3002) | PASS (34.0 s) | PASS (37.4 s) |
| 4 WebSocket ws://localhost:3001/ws: hello, text echo, binary echo, client close | PASS (4.7 s) | PASS (3.1 s) |
| 5 WebSocket relative /ws: server-initiated close 4001 reaches the page | PASS (0.1 s) | PASS (0.3 s) |
| 6 SSE: EventSource('/sse') delivers 3 events incrementally | PASS (2.3 s) | PASS (1.9 s) |
| 7 localhost:3002 renders and Bun's HMR socket connects | PASS (4.2 s) | PASS (2.6 s) |
| 8 HMR: editing message.ts updates the page without a full reload | PASS (5.7 s) | PASS (4.6 s) |
| 9 HMR: editing style.css swaps the stylesheet without a reload | PASS (5.6 s) | PASS (3.8 s) |

18 passed, 0 failed, 0 n/a

## Details

- [desktop] PASS 1 boot — already ready in 33 s
- [desktop] PASS 2 warm runtime (bun --version) — bun 1.4.5 (#1 51 s, #2 233 s)
- [desktop] PASS 3 start the WebSocket/SSE server (:3001) and Bun's HMR dev server (:3002) — both answer; Bun dev server injected its client: true
- [desktop] PASS 4 WebSocket ws://localhost:3001/ws: hello, text echo, binary echo, client close — open → message:hello → message:echo:ping → binary:1,2,250 → close 1000 clean; shim installed: true; instanceof: true; url ws://localhost:3001/ws
- [desktop] PASS 5 WebSocket relative /ws: server-initiated close 4001 reaches the page — message:hello → close 4001 "server says bye" clean=true; url ws://127.0.0.1:5196/ws
- [desktop] PASS 6 SSE: EventSource('/sse') delivers 3 events incrementally — tick 1 @398 ms, tick 2 @1786 ms, tick 3 @2276 ms
- [desktop] PASS 7 localhost:3002 renders and Bun's HMR socket connects — heading "version one" (rgb(255, 0, 0)); console: [Bun] Hot-module-reloading socket connected, waiting for changes...
- [desktop] PASS 8 HMR: editing message.ts updates the page without a full reload — "version two" 5 s after submitting the edit; window.__marker survived; frame navigations: 0
- [desktop] PASS 9 HMR: editing style.css swaps the stylesheet without a reload — color rgb(0, 128, 0); window.__marker survived
- [phone] PASS 1 boot — already ready in 33 s
- [phone] PASS 2 warm runtime (bun --version) — bun 1.4.5 (#1 267 s)
- [phone] PASS 3 start the WebSocket/SSE server (:3001) and Bun's HMR dev server (:3002) — both answer; Bun dev server injected its client: true
- [phone] PASS 4 WebSocket ws://localhost:3001/ws: hello, text echo, binary echo, client close — open → message:hello → message:echo:ping → binary:1,2,250 → close 1000 clean; shim installed: true; instanceof: true; url ws://localhost:3001/ws
- [phone] PASS 5 WebSocket relative /ws: server-initiated close 4001 reaches the page — message:hello → close 4001 "server says bye" clean=true; url ws://127.0.0.1:5196/ws
- [phone] PASS 6 SSE: EventSource('/sse') delivers 3 events incrementally — tick 1 @288 ms, tick 2 @1088 ms, tick 3 @1896 ms
- [phone] PASS 7 localhost:3002 renders and Bun's HMR socket connects — heading "version one" (rgb(255, 0, 0)); console: [Bun] Hot-module-reloading socket connected, waiting for changes...
- [phone] PASS 8 HMR: editing message.ts updates the page without a full reload — "version two" 5 s after submitting the edit; window.__marker survived; frame navigations: 0
- [phone] PASS 9 HMR: editing style.css swaps the stylesheet without a reload — color rgb(0, 128, 0); window.__marker survived

## Console errors

- desktop: 3
  - Failed to load resource: the server responded with a status of 404 (Not Found)
  - [host] data disk: created from the template (547 blocks) in IndexedDB kwdisk:kwdata-v1
  - [net] wisp connected: wss://wisp.mercurywork.shop/ (handshake 581 ms, buffer 128 packets)
- phone: 2
  - [host] data disk: created from the template (547 blocks) in IndexedDB kwdisk:kwdata-v1
  - [net] wisp connected: wss://wisp.mercurywork.shop/ (handshake 613 ms, buffer 128 packets)
