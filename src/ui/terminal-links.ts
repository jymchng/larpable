/**
 * Clickable workspace-local URLs in the xterm terminal (PRD 07 §11.2).
 *
 * xterm's default behaviour (or the web-links addon) would open `http://localhost:5173/` in a
 * new browser tab, which points at the *user's* machine, not the guest. This provider marks
 * only the URLs `findTerminalUrls` accepts — local host with an explicit port — and hands
 * them to the caller, which opens them in Larpable's preview against the guest.
 *
 * Wrapped lines: a URL longer than the remaining row wraps onto the next one, and scanning a
 * single row would then link a truncated `http://localhost:30` to the wrong port. So the
 * provider joins the whole logical line (the row plus its `isWrapped` neighbours) and maps
 * offsets back to cells as `cols`-wide rows. That mapping assumes one cell per character,
 * which holds for the ASCII the URL regex matches; a wide character *before* a URL on a
 * wrapped line can shift its range by a cell, which is a highlight off by one, not a wrong
 * target — the target comes from the matched text.
 */

import type { IBufferLine, ILink, ILinkProvider } from "@xterm/xterm";

import { findTerminalUrls } from "@/ports/terminal-urls";
import { findTerminalPaths } from "@/ui/terminal-paths";

export interface LocalUrlTarget {
  url: string;
  port: number;
  /** pathname + search + hash, "/" when the URL has none. */
  path: string;
}

/** The slice of an xterm `Terminal` the provider reads, so tests can pass a fake. */
export interface LinkTerminalLike {
  cols: number;
  buffer: {
    active: {
      getLine(y: number): Pick<IBufferLine, "isWrapped" | "translateToString"> | undefined;
    };
  };
}

/**
 * The guest loopback: what dev servers print. `0.0.0.0` and `[::]` are bind-all addresses,
 * but a tool printing them means "reachable here", and unkernel's guest prints them for its
 * own loopback — all are the same guest port.
 */
function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "[::1]" ||
    host === "[::]" ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

/** Port and path of a workspace-local URL, or null for anything else. */
export function localUrlTarget(url: string): { port: number; path: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!isLocalHost(parsed.hostname)) return null;
  // `URL` drops a port equal to the scheme's default (`http://localhost:80` → ""), and the
  // terminal only links URLs that printed one, so the default is the port that was printed.
  const port = parsed.port === "" ? (parsed.protocol === "https:" ? 443 : 80) : Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  const path = `${parsed.pathname || "/"}${parsed.search}${parsed.hash}`;
  return { port, path: path.startsWith("/") ? path : `/${path}` };
}

/**
 * An `ILinkProvider` for workspace-local URLs. `bufferLineNumber` is 1-based, as xterm passes
 * it; ranges are 1-based and inclusive.
 */
export function createLocalUrlLinkProvider(
  terminal: LinkTerminalLike,
  onOpen: (target: LocalUrlTarget) => void,
): ILinkProvider {
  return {
    provideLinks(bufferLineNumber, callback) {
      const buffer = terminal.buffer.active;
      const row = bufferLineNumber - 1;
      if (!buffer.getLine(row)) {
        callback(undefined);
        return;
      }

      // The logical line: back to its first row, forward over rows that continue it.
      let first = row;
      while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
      let last = row;
      while (buffer.getLine(last + 1)?.isWrapped) last += 1;

      const cols = Math.max(1, terminal.cols);
      let text = "";
      for (let y = first; y <= last; y += 1) {
        const line = buffer.getLine(y);
        if (!line) break;
        // Full-width rows except the last, so offsets divide evenly into rows.
        const part = line.translateToString(y === last);
        text += y === last ? part : part.padEnd(cols).slice(0, cols);
      }

      // Buffer rows are 0-based here; xterm's ranges are 1-based.
      const cell = (offset: number) => ({
        x: (offset % cols) + 1,
        y: first + Math.floor(offset / cols) + 1,
      });

      const links: ILink[] = [];
      for (const match of findTerminalUrls(text)) {
        const target = localUrlTarget(match.url);
        if (!target) continue;
        const start = cell(match.index);
        const end = cell(match.index + match.length - 1);
        // Each row of a logical line asks separately; answer only for links touching this row.
        if (end.y < bufferLineNumber || start.y > bufferLineNumber) continue;
        links.push({
          range: { start, end },
          text: match.url,
          decorations: { underline: true, pointerCursor: true },
          activate: () => onOpen({ url: match.url, ...target }),
        });
      }
      callback(links.length > 0 ? links : undefined);
    },
  };
}

/**
 * An `ILinkProvider` for workspace paths in the output (PRD 08 §8).
 *
 * The same wrapping arithmetic as the URL provider, for the same reason: a path longer than the
 * remaining row wraps, and scanning one row would link a truncated `src/ui/comp` to whatever file
 * happens to have that prefix. `findTerminalPaths` decides what is a path at all — including
 * refusing to link anything that would climb out of the workspace.
 *
 * `directories` is threaded through rather than looked up here: this module has no workspace, and a
 * caller that cannot list the directories passes an empty set and gets links only for explicit
 * (`./x`) and root-anchored (`/workspace/x`) paths. Fewer links is the right failure.
 */
export function createWorkspacePathLinkProvider(
  terminal: LinkTerminalLike,
  onOpen: (path: string) => void,
  directories: ReadonlySet<string> = new Set(),
): ILinkProvider {
  return {
    provideLinks(bufferLineNumber, callback) {
      const buffer = terminal.buffer.active;
      const row = bufferLineNumber - 1;
      if (!buffer.getLine(row)) {
        callback(undefined);
        return;
      }

      let first = row;
      while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
      let last = row;
      while (buffer.getLine(last + 1)?.isWrapped) last += 1;

      const cols = Math.max(1, terminal.cols);
      let text = "";
      for (let y = first; y <= last; y += 1) {
        const line = buffer.getLine(y);
        if (!line) break;
        const part = line.translateToString(y === last);
        text += y === last ? part : part.padEnd(cols).slice(0, cols);
      }

      const cell = (offset: number) => ({
        x: (offset % cols) + 1,
        y: first + Math.floor(offset / cols) + 1,
      });

      const links: ILink[] = [];
      for (const match of findTerminalPaths(text, directories)) {
        const start = cell(match.start);
        const end = cell(match.end - 1);
        if (end.y < bufferLineNumber || start.y > bufferLineNumber) continue;
        links.push({
          range: { start, end },
          text: match.path,
          // Without a decoration the path is invisible as a link. xterm's `ILink` has no tooltip
          // field, so the "where does this go" sentence is the caller's to show, if it wants one.
          decorations: { underline: true, pointerCursor: true },
          activate: () => onOpen(match.path),
        });
      }
      callback(links.length > 0 ? links : undefined);
    },
  };
}
