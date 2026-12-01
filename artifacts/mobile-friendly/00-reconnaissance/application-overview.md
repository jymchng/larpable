# Application overview

Larpable is a browser-native AI website development environment. The browser boots a Debian Linux guest via unkernel/WASM, runs an agent that creates projects, and shows a sandboxed preview of production output. The README explicitly says only LLM inference leaves the page.

## Surfaces and workflows

`App.tsx` assembles persistent surfaces selected by `surface` state: Landing (prompt/template creation, recent projects), Projects directory, Workspace, Settings, and System Status. Deep links use `?surface=` and `?pane=`. Workspace contains agent chat, terminal, preview, inspector (Files/Changes), and build output. Mobile stage navigation exposes Agent, Preview, Files, Terminal, and Tools; tools subdivides menu/inspector/build. Settings includes AI/provider, preview, theme/layout. System Status handles support, boot/shutdown/self-test and diagnostics.

Primary workflows: describe/create project; create from template; open/rename/delete project; chat with agent; inspect edits; run terminal/build; preview and attach a dev server; configure provider and preview; diagnose environment; keyboard command palette and persisted layout/theme preferences.

## State and integrations

Projects are local browser storage (README architecture says IndexedDB); preferences and LLM settings use browser storage. Shared React hooks coordinate environment, agent, builds, preview, Netlify validation and notifications. Providers include OpenAI-compatible, Anthropic, mock/demo; default OpenRouter uses proxy/function. No app login/roles. Integrations: unkernel guest, Wisp networking, OpenRouter, provider APIs, Netlify deployment/config validation, browser service worker/iframe preview. Generated code is untrusted; preview sandbox and filesystem/command restrictions documented in `docs/security.md`.

## Mobile consideration

README/docs indicate phones can browse, but Linux boot may be unsupported or resource-intensive due to JSPI, memory, and background-tab suspension. Mobile scope answer: both usability/responsiveness across surfaces and mobile-specific visual design.
