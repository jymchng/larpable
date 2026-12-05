/**
 * The dev server to run `scripts/prd09-agents-panel-acceptance.ts` against, from a Git worktree.
 *
 * Why this file exists: a plain `vite` in a worktree 403s `unkernel.wasm`, because that file resolves
 * through a symlinked `node_modules` to the parent checkout, which is outside Vite's `server.fs` root —
 * and a guest that cannot fetch its kernel never boots, so the run measures "the guest never booted"
 * instead of the Agents tab. Widening `fs.allow` to the worktree and the checkout it points at fixes
 * only that. See `/memories/project/worktree-dev-server.md` for the measurement.
 *
 * It is a separate config rather than an edit to `vite.config.ts` so the product's own config is not
 * bent to suit a test harness: nothing in the app or the build reads this file.
 *
 * Ports are pinned and strict so the acceptance script's default URL is the server it gets, and so two
 * worktrees cannot silently share one port.
 */
import { dirname, resolve } from "node:path";

import base from "./vite.config.ts";

// The worktree this file lives in, and the checkout its `node_modules`/`public` symlinks point at.
// `ACCEPTANCE_REPO` lets a different machine point at its own checkout without editing this file.
const worktree = import.meta.dirname;
const repo = process.env.LARPABLE_ACCEPTANCE_REPO?.trim() || resolve(worktree, "..", "..");

export default async (env: Record<string, unknown>) => {
  const config =
    typeof base === "function"
      ? await (base as (e: unknown) => Promise<Record<string, unknown>>)(env)
      : (base as Record<string, unknown>);
  const server = (config.server ?? {}) as Record<string, unknown>;
  const fs = (server.fs ?? {}) as Record<string, unknown>;
  return {
    ...config,
    server: {
      ...server,
      port: Number(process.env.LARPABLE_ACCEPTANCE_PORT ?? 5293),
      strictPort: true,
      // The wasm kernel and the distro images are read through the parent checkout; both must be served.
      fs: { ...fs, strict: false, allow: [repo, worktree, resolve(repo, "node_modules"), dirname(worktree)] },
    },
    preview: { ...((config.preview as Record<string, unknown>) ?? {}), port: 5294, strictPort: true },
  };
};
