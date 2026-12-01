# Vite log security triage

## User-provided evidence

The supplied dev-server output contains an `import.meta.glob("/*", {...})` invocation with an attacker-shaped computed property and `Function` construction inside the Vite transform input, followed by `Unknown glob option` and a proxy startup line stating a key is configured. The payload is treated strictly as inert text: it was not copied into a command/browser/test or executed.

## Repository evidence

- No app-level executable `import.meta.glob` call was found in `src`; only the documented incident is present (`src/lib/dev-server.ts`).
- That source documents a previous incident where a network-reachable Vite server received a crafted module id; the documented payload ran in the dev-server process and Vite broadcast an error overlay.
- `vite.config.ts` runs Vite 5.4.21 according to the lockfile/review evidence and applies `resolveDevAccess` to dev and preview. `src/lib/dev-server.ts` defaults to `127.0.0.1`, restrictive host allowlist and no CORS, but explicit host widening changes behavior. The user-provided log advertises LAN/public-reachable addresses, which is not consistent with assuming this particular process was loopback-only; actual bind/proxy configuration was not inspected.
- The log's visible `Unknown glob option` is not proof the attacker-controlled expression did not execute. The earlier incident documentation explicitly warns that an error response/overlay did not prevent execution.

## Recommended immediate response

Treat as possible dev-server process compromise. Stop the exposed Vite process; preserve the log as inert evidence; determine whether the host was reachable through a public interface, tunnel, or reverse proxy. Review process activity, changed files, outbound network/log records, and credentials accessible to the process. Rotate/revoke the OpenRouter key and any other secrets available to the server if exposure cannot be confidently excluded. Do not retry the supplied request or use the provided payload to reproduce.

Keep the dev server bound to loopback unless remote access is strictly necessary. For remote access, use an authenticated trusted tunnel and retain host restrictions; confirm actual environment/launcher overrides and proxy exposure, not just repository defaults. Check current Vite security advisories and upgrade to a maintained fixed release, updating the lockfile and verifying compatibility/gates.

## Status / limitation

No server process was stopped from this session and no credentials were accessed or rotated. The precise provenance and exploit outcome are unverified. No Vite/package code was changed because safe version/advisory verification and a controlled lockfile/test environment are not established in this phase. This is a security incident requiring operator action, not an ordinary glob syntax error.