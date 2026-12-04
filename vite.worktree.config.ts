// Worktree-only harness, not part of the branch: see /memories/project/worktree-dev-server.md.
// Without widening server.fs, unkernel.wasm resolves outside Vite's root and 403s, so the guest never boots.
import base from "./vite.config.ts";

export default async (env: Record<string, unknown>) => {
  const config = typeof base === "function" ? await (base as (e: unknown) => Promise<Record<string, unknown>>)(env) : (base as Record<string, unknown>);
  const server = (config.server ?? {}) as Record<string, unknown>;
  const fs = (server.fs ?? {}) as Record<string, unknown>;
  const repo = "/root/typescript_projects/larpable";
  return {
    ...config,
    server: { ...server, fs: { ...fs, strict: false, allow: [repo, `${repo}/.sxh-worktrees/prd09-land`] } },
  };
};
