/**
 * Development-server URLs printed in terminal output (PRD 07 §11.2).
 *
 * Supplementary only: discovery (`discovery.ts`) finds ports whether or not anything was
 * printed. This exists so the terminal can render `http://localhost:5173/` as a link that
 * opens in Larpable's browser against the right workspace, and so a printed URL can make
 * discovery look sooner (`refreshNow()`).
 *
 * Only workspace-local hosts count — `localhost`, `127.0.0.1` (any `127.x`), `0.0.0.0`
 * and `[::1]`/`[::]` as printed by tools that assume IPv6 — and only with an explicit
 * port, because "local without a port" is not a dev server we can route.
 */

export interface TerminalUrlMatch {
  /** The URL as printed, without trailing punctuation. */
  url: string;
  port: number;
  /** Position in the ANSI-stripped text. */
  index: number;
  length: number;
}

/**
 * CSI (`ESC [ … final`, or the 8-bit `0x9b`), OSC (`ESC ] … BEL|ST`), and the short
 * escapes (`ESC 7`, `ESC M`, charset selection `ESC ( B`).
 */
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[ -/]*[0-~]|\u009b[0-?]*[ -/]*[@-~]/g;

const LOCAL_URL =
  /\bhttps?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]):(\d{1,5})(?:[/?#][^\s"'<>`]*)?/gi;

/** Characters a sentence puts after a URL that are not part of it. */
const TRAILING = /[.,;:!?)\]}]+$/;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

/** Local dev-server URLs in `text` (ANSI escapes removed first), in order of appearance. */
export function findTerminalUrls(text: string): TerminalUrlMatch[] {
  const plain = stripAnsi(text);
  const matches: TerminalUrlMatch[] = [];
  for (const match of plain.matchAll(LOCAL_URL)) {
    const port = Number(match[1]);
    if (port < 1 || port > 65_535) continue;
    const url = match[0].replace(TRAILING, "");
    matches.push({ url, port, index: match.index ?? 0, length: url.length });
  }
  return matches;
}

/** Distinct ports mentioned by local URLs in `text`. */
export function findTerminalPorts(text: string): number[] {
  return [...new Set(findTerminalUrls(text).map((match) => match.port))];
}
