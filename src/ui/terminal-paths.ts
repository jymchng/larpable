/**
 * Workspace paths in terminal output, made identifiable (PRD 08 §8).
 *
 * §8 asks to "allow selecting terminal output paths to open files in Explorer where reliably
 * identifiable". The load-bearing words are **where reliably identifiable**, and they are the reason
 * this module is conservative to the point of being dull.
 *
 * A terminal prints a great many things that look like paths and are not: `node_modules/.bin`,
 * `1/2` from a fraction, `a/b` from prose, `/dev/null` and `/etc/passwd` from the host the user may or
 * may not mean, and the colour-stripped remnants of a progress bar. A linkifier that guesses turns
 * the user's terminal into a minefield where clicking a word opens the wrong file. So a token is a
 * path here only if all of this holds:
 *
 * - it is not a URL. There is no explicit URL check: `TOKEN_SPLIT` ends a token at `:`, so
 *   `http://host/src/x.ts` splits into `http` and `//host/src/x.ts`, and the second is refused by the
 *   workspace-root rule below. URLs are `terminal-links.ts`'s job — they mean the preview, not the
 *   filesystem — and that is enforced here by structure rather than by a pattern that would never fire;
 * - it has no shell metacharacters, quotes or ANSI escapes in it;
 * - it is either explicitly relative (`./x`, `../x`) or rooted at the workspace (`/workspace/…`), or
 *   it starts with a directory that exists in the workspace — the caller passes the set it knows, so
 *   a bare `src/App.tsx` links only when `src/` really is a workspace directory;
 * - it does not point outside the workspace, because §8's last line forbids this pane from pretending
 *   to own a filesystem the guest has and the workspace does not.
 *
 * Whether the file *exists* is not decided here: this module is pure and has no filesystem. It
 * returns candidates; the caller opens one and reports honestly if it is gone.
 */

/** How long a path token may be. A path is not a paragraph, and terminal output is unbounded. */
export const PATH_TOKEN_LIMIT = 400;

/** How many links one line may contribute, so a `find` output cannot produce thousands of ranges. */
export const LINKS_PER_LINE = 20;

export interface PathMatch {
  /** Workspace-relative path, normalised (no `./`, no duplicate separators, no trailing slash). */
  path: string;
  /** Where the token sits in the scanned text. */
  start: number;
  end: number;
}

const WORKSPACE_ROOT = "/workspace";

/**
 * An ANSI escape sequence: CSI (`ESC [ … final`), OSC (`ESC ] … BEL|ESC \`) and the two-byte forms.
 *
 * Stripped before tokenising rather than treated as a separator, because a separator would leave the
 * sequence's own parameters (`32m` in `ESC[32m`) glued to the path and turn a coloured filename into a
 * path that does not exist.
 */
const ANSI = /\u001B(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-_])/gu;

/** Characters that end a path token: whitespace, quotes, brackets and shell operators. */
const TOKEN_SPLIT = /[\s"'`<>|&;(){}[\],*?!:=]+/u;

/** A path segment: no glob, no control characters, not `.`/`..` handled separately. */
const SAFE_SEGMENT = /^[A-Za-z0-9._@%+~-]+$/u;

/**
 * Resolve `.` and `..` inside a path, refusing to escape the workspace.
 *
 * Returns null when the path would leave `/workspace`, which is the §8 rule: this pane opens the
 * *workspace's* files, and a `../../etc/passwd` in the output is not one of them however readable it
 * looks. Refusing is also what keeps a click from opening something the Explorer cannot show.
 */
export function normaliseWorkspacePath(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > PATH_TOKEN_LIMIT) return null;

  // Accept an absolute path only under /workspace; anything else is the guest's own filesystem.
  let rest = trimmed;
  if (rest.startsWith("/")) {
    if (rest !== WORKSPACE_ROOT && !rest.startsWith(`${WORKSPACE_ROOT}/`)) return null;
    rest = rest.slice(WORKSPACE_ROOT.length);
  }
  rest = rest.replace(/^\.\//u, "");

  const out: string[] = [];
  for (const segment of rest.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      // Above the workspace root: not ours to open.
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    if (!SAFE_SEGMENT.test(segment)) return null;
    out.push(segment);
  }
  return out.length === 0 ? null : out.join("/");
}

/**
 * The paths in one line of terminal output.
 *
 * `directories` is the set of top-level workspace directory names, used so a bare `src/App.tsx` is
 * linkified only when `src` really is a directory. Pass an empty set to accept only explicit
 * (`./x`) and absolute (`/workspace/x`) forms, which is what a caller without a workspace listing
 * should do: fewer links is the correct failure here.
 */
export function findTerminalPaths(line: string, directories: ReadonlySet<string> = new Set()): PathMatch[] {
  const out: PathMatch[] = [];
  if (line === "") return out;

  // Scan the text with escapes removed, then map each match back to the original by the position the
  // token occupies there. `visible` is what a person sees, which is what a link must cover.
  const visible = line.replace(ANSI, "");
  let offset = 0;
  for (const token of visible.split(TOKEN_SPLIT)) {
    const start = visible.indexOf(token, offset);
    if (token === "" || start < 0) continue;
    offset = start + token.length;
    if (out.length >= LINKS_PER_LINE) break;

    if (!token.includes("/") && !token.startsWith("./") && !token.startsWith("../")) continue;

    const path = normaliseWorkspacePath(token);
    if (path === null) continue;

    // A bare relative path is only a path if its first segment is a workspace directory (or the
    // token said so with `./`). Without this, prose like "and/or" becomes a link.
    const explicit = token.startsWith("./") || token.startsWith("../") || token.startsWith("/");
    if (!explicit) {
      const first = path.split("/")[0] ?? "";
      if (!directories.has(first)) continue;
    }
    // Positions are in `visible`, the text the user sees. The caller underlines that range, which is
    // the right thing: an escape sequence before the path is not part of the word.
    out.push({ path, start, end: start + token.length });
  }
  return out;
}

/**
 * A sentence describing a path for the tooltip, so the link says where it goes before it is clicked.
 *
 * Stated as the workspace path even when the token was absolute: the user is clicking to open it in
 * the Explorer, and that is where it will appear.
 */
export function describeTerminalPath(path: string): string {
  return `${path} (in the workspace)`;
}
