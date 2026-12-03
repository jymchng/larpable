/**
 * Which shell a terminal opens, and what its prompt may contain.
 *
 * This module exists because of a measured bug, not a preference. The Debian image
 * ships a **bash-style** prompt:
 *
 *     PS1='\[\033[36m\]\w \[\033[35m\]⇒\[\033[0m\] '
 *
 * The adapter used to spawn `/bin/sh -l`. On Debian `/bin/sh` is dash, which expands
 * none of `\[`, `\]`, `\033` or `\w`, so it printed the string verbatim and the user
 * saw escape litter instead of `/workspace ⇒`:
 *
 *     \[[36m\]\w \[[35m\]⇒\[[0m\]
 *
 * (Measured in a real browser: `scripts/probe-terminal.ts`.) No prompt, nothing
 * meaningful to select. The shell was wrong, not the terminal.
 *
 * The rules below encode what the image's prompt requires:
 *
 * - **bash when it exists**, as a login *and* interactive shell (`-li`). `-l` loads
 *   `/etc/profile`, which is where the image defines that prompt; `-i` makes the shell
 *   interactive by explicit request rather than by luck of pty detection.
 * - **dash never inherits that prompt.** On an image without bash the fallback is
 *   `/bin/sh -i`: interactive, but *not* a login shell, so `/etc/profile` cannot
 *   overwrite `PS1` with bash-only escapes. The prompt is set in the environment to a
 *   string that needs no expansion at all, which every POSIX shell prints as written.
 * - **the caller wins.** An explicit `file`/`args` is used exactly as given: a test or a
 *   power user asking for `/bin/zsh -i` must get that, not a corrected guess.
 */

/** A prompt that is correct in any POSIX shell: no escapes for anyone to not expand. */
export const POSIX_SAFE_PROMPT = "larpable$ ";

/**
 * The escape that reports the shell's working directory to the terminal (PRD 08 §5.3).
 *
 * `ESC ] 7 ; file://<host>/<path> BEL` is the convention every terminal emulator reads, and §5.3
 * is the reason it is here at all: the pane must not show a *fake* directory, and the only honest
 * source is the shell itself. `printf` runs before every prompt via `PROMPT_COMMAND`, so a `cd`
 * is reported before the user can type into the new directory.
 *
 * `printf %s "$PWD"` rather than `%s` alone: `$PWD` is the shell's own idea of where it is, which
 * is the fact being reported. The BEL terminator is used because it needs no `\[`/`\]` prompt
 * bookkeeping and cannot be swallowed by a shell that does not understand prompt escapes.
 *
 * The path is not percent-encoded here: `printf` has no portable encoder, and a real path with a
 * space in it is still unambiguous between the terminator and the start of the URI. The parser on
 * the other side tolerates both forms.
 */
export const OSC7_PROMPT_COMMAND =
  "printf '\\033]7;file://%s%s\\007' \"${HOSTNAME:-localhost}\" \"$PWD\"";

/**
 * `PROMPT_COMMAND` for the environment a shell is spawned with.
 *
 * **bash honours it; dash does not.** Measured: `PROMPT_COMMAND='echo HOOKRAN' /bin/dash -i -c 'echo hi'`
 * prints only `hi`, and dash does not expand a command substitution in `PS1` either, so on an image
 * with no bash there is no way to make the shell report its directory at all. That is left honest
 * rather than papered over: the variable is still set (it costs nothing, and a shell that does
 * honour it gains the feature), and the pane keeps showing the directory the session opened in.
 * §5.3 forbids a fake directory, and on dash the only alternative would be one.
 */
const CWD_ENV: Record<string, string> = { PROMPT_COMMAND: OSC7_PROMPT_COMMAND };

/** The marker every boot probe looks for. */
export const SHELL_PROBE_MARKER = "larpable-ok";

/**
 * The boot probe. It answers two questions in one process: *can the guest run a shell*
 * and *is there a bash to open a terminal with*. `command -v` is a builtin, so this costs
 * nothing beyond the shell that already had to run; a missing bash prints `none` rather
 * than failing the probe.
 */
export const SHELL_PROBE_COMMAND =
  "printf 'larpable-ok %s' \"$(command -v bash 2>/dev/null || echo none)\"";

/** One way to start a terminal, in the order worth trying. */
export interface ShellAttempt {
  file: string;
  args: readonly string[];
  /** Environment for the guest program. `PS1` here only appears in the fallback. */
  env?: Record<string, string>;
}

export interface ShellPlanInput {
  /** True when the boot probe found an executable bash in the guest. */
  hasBash: boolean;
  /** Caller-requested program, used verbatim when present. */
  file?: string;
  args?: readonly string[];
  env?: Record<string, string>;
}

/** Flags for a shell the caller named but did not fully specify. */
const EXPLICIT_ARGS: readonly string[] = ["-li"];

/**
 * The shells to try, best first. More than one attempt only matters when the preferred
 * program exists but cannot actually be spawned (a broken image, an exec that fails);
 * `openShell` walks the list and reports every attempt in its error.
 */
export function planShellAttempts(input: ShellPlanInput): ShellAttempt[] {
  if (input.file !== undefined) {
    // The caller's program wins, but the *environment* the pane reads is still ours: a shell
    // named explicitly must report its directory too, or §5.3's display silently stops working
    // for exactly the users who configured a shell. (Only shells that honour `PROMPT_COMMAND`
    // report; see `CWD_ENV`.)
    return [{ file: input.file, args: input.args ?? EXPLICIT_ARGS, env: { ...input.env, ...CWD_ENV } }];
  }

  const fallback: ShellAttempt = {
    file: "/bin/sh",
    // `-i` without `-l` on purpose: see the header. A login dash re-reads the image's
    // profile and would put the bash-only PS1 straight back on screen.
    args: ["-i"],
    env: { ...input.env, ...CWD_ENV, PS1: input.env?.PS1 ?? POSIX_SAFE_PROMPT },
  };

  if (!input.hasBash) return [fallback];

  return [
    // A login shell still reads `/etc/profile`. `PROMPT_COMMAND` is *assigned*, which replaces
    // rather than appends — deliberate, because the alternative is losing the directory report to
    // an image hook, and the pane's contract with §5.3 is the more important of the two. Nothing
    // in the image is known to set it; if one did, `App`-side code would have to concatenate.
    { file: "/bin/bash", args: ["-li"], env: { ...input.env, ...CWD_ENV } },
    fallback,
  ];
}

function envOf(env: Record<string, string> | undefined): { env?: Record<string, string> } {
  return env ? { env } : {};
}

/**
 * Read the bash answer out of the probe's output.
 *
 * Deliberately strict: only an absolute path ending in `bash` counts as "there is a
 * bash". Anything else — `none`, an empty string, a half-written line, a login shell's
 * banner text — means the fallback, because guessing wrong puts the unreadable prompt
 * back in front of the user.
 */
export function parseBashProbe(stdout: string): boolean {
  for (const line of stdout.split(/\r?\n/)) {
    const at = line.indexOf(SHELL_PROBE_MARKER);
    if (at === -1) continue;
    const answer = line.slice(at + SHELL_PROBE_MARKER.length).trim();
    return /^\/(?:[^\s/]+\/)*bash$/.test(answer);
  }
  return false;
}
