# Ports acceptance (PRD 07 Phase 1)

2026-12-02T23:00:33.187Z — http://127.0.0.1:5195

| step | desktop | phone |
| --- | --- | --- |
| 1 boot | PASS (32.6 s) | PASS (28.9 s) |
| 2 warm runtime (bun --version) | PASS (178.5 s) | PASS (185.8 s) |
| 3 start server on :3000 (verified with curl + ss) | PASS (13.6 s) | PASS (14.8 s) |
| 4 port 3000 appears in the Ports panel (ready, http) | PASS (1.5 s) | PASS (1.2 s) |
| 5 localhost:3000 in the address bar renders the guest page | PASS (2.5 s) | PASS (2.3 s) |
| 6 root-absolute /app.js is served by the guest | PASS (0.2 s) | PASS (0.2 s) |
| 7 fetch POST from the frame reaches the guest | PASS (0.2 s) | PASS (0.1 s) |
| 8 127.0.0.1:3000/page?q=1#frag keeps the query, server sees no fragment | PASS (1.7 s) | PASS (3.9 s) |
| 9 Ports panel 'Open in Browser' loads the port | PASS (4.6 s) | PASS (5.9 s) |
| 10 localhost:3999 (nothing listening) shows Unable to connect | PASS (1.4 s) | PASS (1.4 s) |
| 11 https://example.com is refused, not routed into the guest | PASS (6.3 s) | PASS (7.3 s) |
| 12 stop the server: row goes unavailable, then disappears | PASS (12.1 s) | PASS (10.0 s) |

24 passed, 0 failed, 0 n/a

## Details

- [desktop] PASS 1 boot — already ready in 26 s
- [desktop] PASS 2 warm runtime (bun --version) — bun 1.4.5 (#1 179 s)
- [desktop] PASS 3 start server on :3000 (verified with curl + ss) — curl saw the page; ss lists :3000: true
- [desktop] PASS 4 port 3000 appears in the Ports panel (ready, http) — opened via preview toolbar Ports button; row ready/http; new-port notice seen: true
- [desktop] PASS 5 localhost:3000 in the address bar renders the guest page — "Hello from the guest"; src /__preview__/port-3000/; address localhost:3000
- [desktop] PASS 6 root-absolute /app.js is served by the guest — document.body.dataset.asset === "loaded"
- [desktop] PASS 7 fetch POST from the frame reaches the guest — 200 {"ok":true,"method":"POST","query":"?x=1"}
- [desktop] PASS 8 127.0.0.1:3000/page?q=1#frag keeps the query, server sees no fragment — server saw ?q=1; src /__preview__/port-3000/page?q=1#frag; address 127.0.0.1:3000/page?q=1#frag
- [desktop] PASS 9 Ports panel 'Open in Browser' loads the port — src /__preview__/port-3000/; side-by-side
- [desktop] PASS 10 localhost:3999 (nothing listening) shows Unable to connect — Unable to connect to localhost:3999 No service is currently listening on port 3999 in this workspace.
- [desktop] PASS 11 https://example.com is refused, not routed into the guest — toast (danger): example.com is an external site. The preview opens this workspace's own servers (localhost:5173) and never routes external addresses into the workspace — open it in a browser tab instead.
- [desktop] PASS 12 stop the server: row goes unavailable, then disappears — ready → unavailable → gone; empty state shown: true
- [phone] PASS 1 boot — already ready in 22 s
- [phone] PASS 2 warm runtime (bun --version) — bun 1.4.5 (#1 186 s)
- [phone] PASS 3 start server on :3000 (verified with curl + ss) — curl saw the page; ss lists :3000: true
- [phone] PASS 4 port 3000 appears in the Ports panel (ready, http) — opened via Tools → Ports; row ready/http; new-port notice seen: false
- [phone] PASS 5 localhost:3000 in the address bar renders the guest page — "Hello from the guest"; src /__preview__/port-3000/; address localhost:3000
- [phone] PASS 6 root-absolute /app.js is served by the guest — document.body.dataset.asset === "loaded"
- [phone] PASS 7 fetch POST from the frame reaches the guest — 200 {"ok":true,"method":"POST","query":"?x=1"}
- [phone] PASS 8 127.0.0.1:3000/page?q=1#frag keeps the query, server sees no fragment — server saw ?q=1; src /__preview__/port-3000/page?q=1#frag; address 127.0.0.1:3000/page?q=1#frag
- [phone] PASS 9 Ports panel 'Open in Browser' loads the port — src /__preview__/port-3000/; Preview stage selected
- [phone] PASS 10 localhost:3999 (nothing listening) shows Unable to connect — Unable to connect to localhost:3999 No service is currently listening on port 3999 in this workspace.
- [phone] PASS 11 https://example.com is refused, not routed into the guest — toast (danger): example.com is an external site. The preview opens this workspace's own servers (localhost:5173) and never routes external addresses into the workspace — open it in a browser tab instead.
- [phone] PASS 12 stop the server: row goes unavailable, then disappears — unavailable → gone; empty state shown: true

## Console errors

- desktop: 3
  - Failed to load resource: the server responded with a status of 404 (Not Found)
  - [host] data disk: created from the template (547 blocks) in IndexedDB kwdisk:kwdata-v1
  - [net] wisp connected: wss://wisp.mercurywork.shop/ (handshake 502 ms, buffer 128 packets)
- phone: 2
  - [host] data disk: created from the template (547 blocks) in IndexedDB kwdisk:kwdata-v1
  - [net] wisp connected: wss://wisp.mercurywork.shop/ (handshake 582 ms, buffer 128 packets)
