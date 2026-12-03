/**
 * The shell's working directory, as the *shell* reports it (PRD 08 §5.3).
 *
 * §5.3 is explicit about the failure mode it forbids: "The application must not maintain a fake
 * working directory disconnected from the actual shell." So this module never infers a directory
 * from what the user typed. It reads the one channel a terminal has for exactly this — **OSC 7**,
 * the `ESC ] 7 ; file://host/path BEL` escape that every modern terminal emulator uses for the
 * same purpose — which `src/env/shell.ts` arranges for the guest's shell to emit before each
 * prompt.
 *
 * Three consequences, all deliberate:
 *
 * - **Before the first prompt, there is no directory.** The pane shows the directory it *opened*
 *   in (a fact about the session's start), and switches to the reported one the moment one
 *   arrives. It never guesses in between.
 * - **A `cd` that the shell does not report is not assumed.** If a guest shell never emits OSC 7
 *   (an old `/bin/sh`, a shell whose rc was overridden), the pane keeps showing the starting
 *   directory rather than a plausible lie.
 * - **The parser is pure and total.** Escape sequences arrive split across reads, so a partial
 *   sequence at the end of a chunk is reported as *incomplete* and the caller carries it into the
 *   next read. Dropping it would make the directory arrive only on a second `cd`.
 */

export interface TerminalCwdMatch {
  /** The guest-absolute path the shell reported, percent-decoded. */
  path: string;
  /** True when the path came from a `file://` URL (the standard form). */
  fromUrl: boolean;
}

export interface TerminalCwdScan {
  /** Every directory report in the text, in order: the last one is the current directory. */
  matches: TerminalCwdMatch[];
  /**
   * A trailing fragment that might be the start of an OSC 7 sequence, cut off mid-escape. The
   * caller prepends it to the next chunk. `null` when the text ended cleanly.
   */
  carry: string | null;
}

/** `ESC ] 7 ; <uri> BEL` or `ESC ] 7 ; <uri> ST`. The URI is captured up to its terminator. */
// eslint-disable-next-line no-control-regex
const OSC7 = /\u001b\]7;([^\u0007\u001b]*)(?:\u0007|\u001b\\)/g;

/** The longest trailing fragment worth carrying: an unterminated OSC 7 cannot be longer than this. */
const MAX_CARRY = 4096;

/**
 * A trailing fragment that could yet become an OSC 7 sequence.
 *
 * An escape arriving at the very end of a chunk is ambiguous — it is either a real OSC 7 that has
 * not finished, or an unrelated escape that happens to end the read. Only the prefix of a
 * plausible OSC 7 (and nothing else) is carried, so ordinary output is never held back.
 */
function carryFrom(text: string): string | null {
  const at = text.lastIndexOf("\u001b");
  if (at === -1) return null;
  const tail = text.slice(at);
  if (tail.length > MAX_CARRY) return null;

  // `ESC ]` may be the start of an OSC 7. It is carried only while it is still *only* a prefix of
  // one: the moment the payload diverges (`ESC ]0;` is a window title) or the sequence terminates,
  // it is somebody else's escape and holding it back would delay ordinary output by a whole read.
  if (tail.startsWith("\u001b]")) {
    const rest = tail.slice(2);
    if (rest.length === 0) return tail;
    if (!"7;".startsWith(rest) && !rest.startsWith("7;")) return null;
    if (rest.startsWith("7;") && (rest.includes("\u0007") || rest.includes("\u001b\\"))) return null;
    return tail;
  }

  // A lone `ESC`, or `ESC [` and its parameters, is a CSI that has not finished. CSI terminates
  // with a byte in `@`–`~`; anything else is still in flight. `ESC [` with a *final* byte is a
  // complete colour or cursor code and must not be carried.
  if (tail === "\u001b") return tail;
  if (tail.startsWith("\u001b[")) {
    const bytes = tail.slice(2);
    // A completed CSI has its final byte already.
    if (/[@-~]/.test(bytes)) return null;
    return tail;
  }
  // Any other escape is either complete or none of our business.
  return null;
}

/**
 * Percent-decode a path the shell emitted, without throwing on malformed input.
 *
 * `decodeURIComponent` throws on a lone `%`, and a shell that prints one (a directory genuinely
 * named `100%`) must not break the pane. A failed decode keeps the raw text: a path with an
 * undecoded `%20` is still recognisably the right directory, whereas an exception is nothing.
 */
function decodePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Turn one OSC 7 payload into a path.
 *
 * The standard form is `file://<host>/<path>`. Some shells emit a bare path instead, which is
 * accepted too — it is unambiguous, and refusing it would leave those users with no directory at
 * all. Anything else (a different scheme, an empty payload) is not a directory report.
 */
function pathFromPayload(payload: string): TerminalCwdMatch | null {
  const text = payload.trim();
  if (text === "") return null;
  if (text.startsWith("/")) return { path: decodePath(text), fromUrl: false };
  if (!text.startsWith("file://")) return null;
  // `file://host/path`: skip the authority, which is empty or the hostname in practice.
  const afterScheme = text.slice("file://".length);
  const slash = afterScheme.indexOf("/");
  if (slash === -1) return null;
  const path = decodePath(afterScheme.slice(slash));
  // A guest path is absolute; a request for the root of a drive is not a directory here.
  return path.startsWith("/") ? { path, fromUrl: true } : null;
}

/**
 * Every working-directory report in a chunk of terminal output, plus anything to carry forward.
 *
 * Takes the text as the terminal received it — escapes intact — rather than stripped output,
 * because the report *is* an escape and stripping would delete the one thing worth reading.
 */
export function scanTerminalCwd(text: string): TerminalCwdScan {
  const matches: TerminalCwdMatch[] = [];
  for (const match of text.matchAll(OSC7)) {
    const payload = match[1];
    if (payload === undefined) continue;
    const parsed = pathFromPayload(payload);
    if (parsed !== null) matches.push(parsed);
  }
  return { matches, carry: carryFrom(text) };
}

/** The last directory reported in `text`, or null when it reported none. */
export function lastTerminalCwd(text: string): string | null {
  const { matches } = scanTerminalCwd(text);
  return matches.length === 0 ? null : (matches[matches.length - 1]?.path ?? null);
}
