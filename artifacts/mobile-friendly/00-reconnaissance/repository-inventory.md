# Repository inventory

- Product: Larpable 0.5.0, private ES-module TypeScript/React browser app.
- Toolchain: Bun >=1.2, Vite 5.4, React 18.3, TypeScript 5.7, Tailwind CSS 4.3, Vitest 2.1; lucide-react icons, Radix slot, xterm terminal, TanStack Query.
- Entry: `index.html` -> `src/main.tsx` -> `src/ui/App.tsx`; Vite config `vite.config.ts`.
- Source areas: `ui/` (surfaces, components, hooks, styling), `env/` (unkernel Linux guest), `agent/` and `agent/tools/`, `llm/`, `runtime/`, `build/`, `preview/`, `projects/`, `netlify/`, `lib/`.
- Public assets in `public/`; tests in `tests/` (unit/component tests plus guest suite); scripts in `scripts/`; product/deployment documentation in `docs/`, requirements in `prds/`.
- Deployment: Netlify static build `dist`; `netlify.toml` configures cross-origin isolation headers and OpenRouter function rewrite; Vite dev/preview servers apply isolation headers and proxy.
- Build/test commands: `bun run build` (prebuild fetches distro image), `bun run typecheck`, `bun run test`; browser/mobile acceptance scripts under `scripts/`.
- No conventional server-side authentication or user roles identified: browser-local projects and client-side settings. LLM inference leaves browser; Linux/project creation, filesystem, build, preview remain client-side.
- Detailed routes/surfaces, integration inventory, baseline results and responsive notes: sibling reports in this directory.
