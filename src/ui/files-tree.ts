/**
 * The file explorer's tree, built from a flat listing of the workspace.
 *
 * The guest filesystem answers "what is in this directory"; a tree is a *view* of those
 * answers. Building it is pure — no guest calls, no React — so a test can assert the exact
 * shape a directory listing produces, and the explorer component stays a renderer.
 *
 * The ignore list mirrors `WorkspaceBridge`'s own (`node_modules`, `dist`, `.git`,
 * `.cache`, `.larpable`): the explorer shows the project a person is writing, not the
 * thousands of files an install brought along. Walking is capped so a pathological tree
 * costs a bounded render.
 */

import type { FileKind } from "@/env/execution";

export interface FlatEntry {
  /** Workspace-relative path, e.g. `src/components/Hero.tsx`. "" is the root itself. */
  path: string;
  kind: FileKind;
  size: number;
}

export interface FileTreeNode {
  /** The segment this node displays: `src`, `App.tsx`. */
  name: string;
  /** Workspace-relative path of the node itself (a directory's path has no slash). */
  path: string;
  kind: FileKind;
  size: number;
  /** Children, directories first, then files, each alphabetically. */
  children: FileTreeNode[];
}

/** Directories never walked or shown. Same list, same reason, as the bridge's. */
export const FILE_EXPLORER_IGNORED = ["node_modules", "dist", ".git", ".cache", ".larpable"] as const;

/** Hard cap on rendered nodes: the tree is for a project, not for a filesystem dump. */
export const FILE_TREE_MAX_NODES = 2_000;

/** Build the tree from flat, workspace-relative entries. Order: dirs first, then name. */
export function buildFileTree(entries: readonly FlatEntry[]): FileTreeNode[] {
  const roots: FileTreeNode[] = [];
  let count = 0;

  const insert = (segments: readonly string[], kind: FileKind, size: number, list: FileTreeNode[]): void => {
    if (count >= FILE_TREE_MAX_NODES) return;
    const head = segments[0] ?? "";
    if (head.length === 0) return;
    let node = list.find((candidate) => candidate.name === head);
    if (node === undefined) {
      count += 1;
      node = {
        name: head,
        path: head, // fixed up by the parent below once the full path is known
        kind: segments.length === 1 ? kind : "directory",
        size: segments.length === 1 ? size : 0,
        children: [],
      };
      list.push(node);
    }
    if (segments.length === 1) {
      node.kind = kind;
      node.size = size;
      return;
    }
    insert(segments.slice(1), kind, size, node.children);
  };

  for (const entry of entries) {
    if (entry.path === "") continue; // the root is the tree, not a node in it
    const segments = entry.path.split("/").filter((segment) => segment.length > 0);
    if (segments.some((segment) => (FILE_EXPLORER_IGNORED as readonly string[]).includes(segment))) {
      continue;
    }
    insert(segments, entry.kind, entry.size, roots);
  }

  // Paths are assigned parent-first now that every node exists, and siblings sort.
  const finish = (nodes: FileTreeNode[], prefix: string): void => {
    for (const node of nodes) {
      node.path = prefix.length === 0 ? node.name : `${prefix}/${node.name}`;
      finish(node.children, node.path);
    }
    nodes.sort((a, b) => {
      const aDir = a.kind === "directory" ? 0 : 1;
      const bDir = b.kind === "directory" ? 0 : 1;
      if (aDir !== bDir) return aDir - bDir;
      return a.name.localeCompare(b.name);
    });
  };
  finish(roots, "");

  return roots;
}

/** Collect a subtree's paths (the node first, then its descendants). */
export function flattenTree(nodes: readonly FileTreeNode[]): string[] {
  const paths: string[] = [];
  const walk = (list: readonly FileTreeNode[]): void => {
    for (const node of list) {
      paths.push(node.path);
      walk(node.children);
    }
  };
  walk(nodes);
  return paths;
}

/** Icons and viewers need to know how to treat a file by its name. */
export function looksLikeText(path: string): boolean {
  const lower = path.toLowerCase();
  const textExtensions = [
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css", ".scss", ".html",
    ".md", ".txt", ".yaml", ".yml", ".toml", ".svg", ".xml", ".vue", ".svelte", ".astro",
    ".sh", ".env", ".gitignore", ".editorconfig", ".prettierrc", ".lock",
  ];
  if (textExtensions.some((extension) => lower.endsWith(extension))) return true;
  // Extensionless dotfiles and well-known names are text too.
  const name = lower.split("/").pop() ?? "";
  return name === "license" || name === "readme" || (name.startsWith(".") && !name.includes(".png") && !name.includes(".ico"));
}
