/**
 * Turning workspace paths into text that is safe to write into a *live* shell's stdin.
 *
 * This backs the Explorer's "Insert in terminal" action: instead of putting the selected
 * paths on the system clipboard, they are typed into the terminal the user is already
 * sitting at.
 *
 * Rules this module exists to enforce:
 *
 * 1. **One path is one shell word.** Whatever a filename contains — spaces, quotes,
 *    `$`, backticks, globs, `#`, a leading `-`, a leading `~`, even a newline — the shell
 *    must read the result as a single argument naming that exact file, never as
 *    expansion, globbing, redirection, command substitution or an option.
 * 2. **Never execute anything.** `pathsForShell` defaults to no trailing newline, because
 *    the caller decides whether to press Enter. A stray newline here would submit
 *    whatever the user had already half-typed at the prompt. Inserting paths must add
 *    text, not run a command.
 * 3. **A human still has to read it.** A path that needs no quoting is emitted verbatim,
 *    so `/workspace/src/App.tsx` appears as `/workspace/src/App.tsx` and not as
 *    `'/workspace/src/App.tsx'`.
 *
 * Pure and dependency-free (no DOM, no `navigator`, no project imports) so it is unit
 * testable under Node.
 */

/**
 * Characters that POSIX shells always treat literally *inside a word*: ASCII letters and
 * digits plus the punctuation that is inert in every common shell (`bash`, `zsh`, `sh`,
 * `fish` treats most of these as ordinary characters too).
 *
 * Deliberately absent: whitespace, `$ \` " ' \ ! * ? [ ] { } ~ # & ; | < > ( ) = :` and
 * everything non-ASCII. Anything outside this allowlist gets single-quoted; being
 * conservative here costs at most a pair of quotes, while being wrong costs correctness.
 */
const SAFE_BODY = /^[A-Za-z0-9._/@+-]+$/;

/**
 * A path may be written bare only when every character is on the allowlist **and** it
 * does not start with `-` or `~`:
 *
 * - `-` first makes the word an option to the command it is handed to (`rm -rf` vs.
 *   `rm -- '-rf'`; we cannot add `--` for the caller because the command is whatever the
 *   user typed), and a bare `-` is conventionally stdin.
 * - `~` first is tilde expansion. `~` is not on the allowlist anyway; the check is
 *   explicit so that this stays true if the allowlist is ever widened.
 * - `#` first is a comment, but `#` is not on the allowlist, so quoting already covers
 *   it.
 */
function isSafeWithoutQuoting(path: string): boolean {
  return SAFE_BODY.test(path) && !path.startsWith("-") && !path.startsWith("~");
}

/**
 * Quote one path so a shell reads it as exactly one word.
 *
 * Uses POSIX single quotes: everything between `'…'` is literal, so `$`, backticks, `\`,
 * `!` (no history expansion inside single quotes), globs and whitespace cannot act. The
 * only character single quotes cannot contain is `'` itself, which is closed, escaped and
 * reopened as `'\''` — the classic, portable idiom.
 *
 * Double quotes would be wrong: inside them `$`, backticks and `\` still expand, so
 * `$HOME"` or `` `id` `` in a filename would run or substitute.
 *
 * A newline inside a path is *contained by the single quotes* rather than replaced. The
 * shell stays inside the quoted string across the line break, so it cannot terminate the
 * word or the command, and the path keeps naming the same file. Substituting a space
 * would be safer-looking but would silently point at a different file. The alternative
 * (bare newline) is what we must never emit: it would look like a second line and, at a
 * prompt, like a second command.
 */
export function quoteForShell(path: string): string {
  if (path === "") return "''";
  if (isSafeWithoutQuoting(path)) return path;
  return `'${path.split("'").join(`'\\''`)}'`;
}

/**
 * Join paths for pasting at a prompt: one per line, each quoted with {@link quoteForShell}.
 *
 * - Duplicates are collapsed, keeping first-seen order: typing the same path twice at a
 *   prompt is never what the user meant, and it is what a multi-select plus a second
 *   click tends to produce.
 * - `trailingNewline` defaults to **false**. The caller decides whether to execute:
 *   inserting must not run anything, and a newline would submit whatever half-typed
 *   command is already sitting at the prompt.
 */
export function pathsForShell(
  paths: readonly string[],
  options?: { trailingNewline?: boolean },
): string {
  const unique = [...new Set(paths)];
  if (unique.length === 0) return "";
  const body = unique.map(quoteForShell).join("\n");
  return options?.trailingNewline ? `${body}\n` : body;
}

/**
 * Resolve Explorer paths against the workspace root so an inserted word names the same file from
 * *any* directory.
 *
 * The Explorer reports paths relative to the workspace (`README.md`), which is right for its own
 * tree and harmless for "Copy path" — a human pastes it where they mean it. Inserting is different:
 * the word lands in whatever directory the shell happens to be in, so `'my file.txt'` at
 * `/workspace/src` names a file that does not exist, and at best does nothing. Prefixing the root
 * makes the insertion independent of where the user has `cd`-ed to.
 *
 * A path that is already absolute is left alone, so a caller that resolves paths itself (or a
 * future Explorer that reports absolute paths) does not get `/workspace//workspace/...`.
 */
export function absoluteWorkspacePaths(paths: readonly string[], root: string): string[] {
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return paths.map((path) => (path.startsWith("/") ? path : `${prefix}${path}`));
}
