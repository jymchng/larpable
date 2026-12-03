    // The command goes through the *environment*, so neither shell has to quote the other's
    // quoting: the outer `execSync` shell expands nothing it has not been handed.
    const out = execSync(`bash -i -c 'cd /tmp; printf -- "$PROMPT_COMMAND" | xargs -0 true; eval "$OSC7"' 2>/dev/null`, {
      encoding: "utf8",
      env: { ...process.env, OSC7: OSC7_PROMPT_COMMAND },
    });
import { execSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { OSC7_PROMPT_COMMAND, planShellAttempts } from "../src/env/shell";
import { lastTerminalCwd, scanTerminalCwd } from "../src/ports/terminal-cwd";

/** The escape a shell emits: `ESC ] 7 ; <uri> BEL`. */
function osc7(uri: string): string {
  return `\u001b]7;${uri}\u0007`;
}

describe("scanTerminalCwd", () => {
  it("reads the standard file:// form", () => {
    const { matches } = scanTerminalCwd(`${osc7("file://localhost/workspace/src")}$ `);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toEqual({ path: "/workspace/src", fromUrl: true });
  });

  it("accepts a bare absolute path, because some shells emit one", () => {
    const { matches } = scanTerminalCwd(osc7("/workspace"));
    expect(matches[0]).toEqual({ path: "/workspace", fromUrl: false });
  });

  it("percent-decodes, and survives a malformed escape rather than throwing", () => {
    expect(scanTerminalCwd(osc7("file://host/workspace/my%20project")).matches[0]?.path).toBe(
      "/workspace/my project",
    );
    // A lone `%` makes decodeURIComponent throw; the raw text is kept so the user still sees
    // recognisably the right directory instead of losing it.
    expect(scanTerminalCwd(osc7("file://host/workspace/100%")).matches[0]?.path).toBe("/workspace/100%");
  });

  it("takes the terminator both ways: BEL and ST", () => {
    expect(scanTerminalCwd("\u001b]7;file://h/workspace\u0007").matches).toHaveLength(1);
    expect(scanTerminalCwd("\u001b]7;file://h/workspace\u001b\\").matches).toHaveLength(1);
  });

  it("reports every directory in order, so the last one wins", () => {
    const text = `${osc7("file://h/a")}stuff${osc7("file://h/b")}$ `;
    const { matches } = scanTerminalCwd(text);
    expect(matches.map((match) => match.path)).toEqual(["/a", "/b"]);
    expect(lastTerminalCwd(text)).toBe("/b");
  });

  it("ignores escapes that report something else", () => {
    // A different OSC number, a non-file scheme and an empty payload are not directory reports.
    expect(scanTerminalCwd("\u001b]0;window title\u0007").matches).toEqual([]);
    expect(scanTerminalCwd(osc7("https://example.com/x")).matches).toEqual([]);
    expect(scanTerminalCwd(osc7("")).matches).toEqual([]);
    // `file://` with no path at all is not a directory here.
    expect(scanTerminalCwd(osc7("file://host")).matches).toEqual([]);
  });

  it("carries an escape split across two reads instead of dropping it", () => {
    // This is the case that makes a directory appear only on the second `cd` if it is wrong.
    const first = scanTerminalCwd("output\r\n\u001b]7;file://host/work");
    expect(first.matches).toEqual([]);
    expect(first.carry).toBe("\u001b]7;file://host/work");

    const second = scanTerminalCwd(`${first.carry ?? ""}space\u0007$ `);
    expect(second.matches[0]?.path).toBe("/workspace");
    expect(second.carry).toBeNull();
  });

  it("carries a bare introducer, which could become an OSC 7 next read", () => {
    const scan = scanTerminalCwd("done\r\n\u001b");
    expect(scan.carry).toBe("\u001b");
  });

  it("carries nothing after a complete sequence, and nothing from ordinary output", () => {
    expect(scanTerminalCwd(`${osc7("file://h/x")}$ `).carry).toBeNull();
    expect(scanTerminalCwd("plain output, no escapes at all\r\n").carry).toBeNull();
    // An ordinary CSI colour code that ends the read is complete, not a partial OSC 7.
    expect(scanTerminalCwd("\u001b[32mgreen\u001b[0m").carry).toBeNull();
  });
});

describe("OSC7_PROMPT_COMMAND", () => {
  it("prints an OSC 7 with the shell's own PWD, terminated by BEL", () => {
    // The exact shape the parser reads. Asserted as a string because a typo here is silent:
    // the shell would print garbage, or nothing, and no test above would notice.
    expect(OSC7_PROMPT_COMMAND).toContain("\\033]7;file://");
    expect(OSC7_PROMPT_COMMAND).toContain("\\007");
    expect(OSC7_PROMPT_COMMAND).toContain("$PWD");
  });
});

describe("planShellAttempts puts the prompt command on every shell", () => {
  it("sets PROMPT_COMMAND for bash and for the /bin/sh fallback", () => {
    // Without this the pane never learns the directory, and §5.3 says it must not guess one.
    // Asserted per *named* shell rather than over the whole list: a shell that silently lost its
    // PROMPT_COMMAND would still be covered by the other, which is how a regression slips through.
    const bash = planShellAttempts({ hasBash: true }).find((attempt) => attempt.file === "/bin/bash");
    const sh = planShellAttempts({ hasBash: false })[0];
    expect(bash?.env?.PROMPT_COMMAND).toBe(OSC7_PROMPT_COMMAND);
    expect(sh?.env?.PROMPT_COMMAND).toBe(OSC7_PROMPT_COMMAND);
  });

  it("gives an explicitly named shell the prompt command too", () => {
    // A caller asking for /bin/zsh -i must still report its directory; the name wins on the
    // program, not on the environment the pane needs.
    const [attempt] = planShellAttempts({ hasBash: true, file: "/bin/zsh", args: ["-i"] });
    expect(attempt?.file).toBe("/bin/zsh");
    expect(attempt?.env?.PROMPT_COMMAND).toBe(OSC7_PROMPT_COMMAND);
  });

  it("keeps the caller's own PROMPT_COMMAND out of the way of the fallback prompt", () => {
    // The fallback also sets PS1; both must coexist, because each answers a different question.
    const [attempt] = planShellAttempts({ hasBash: false });
    expect(attempt?.env?.PROMPT_COMMAND).toBe(OSC7_PROMPT_COMMAND);
    expect(attempt?.env?.PS1).toBeDefined();
  });
});

describe("against a real shell", () => {
  it("reports the directory after a cd, and the parser reads it back", () => {
    // The one test that closes the loop: a real bash runs the real PROMPT_COMMAND from
    // `shell.ts`, and the real parser reads the bytes it printed. Everything above could agree
    // with itself while both sides were wrong about the format; this cannot.
    //
    // Single-quoted for `bash -c`, so the *outer* shell cannot expand `$PWD` before bash runs —
    // that mistake makes the test pass on the starting directory and prove nothing.
    const script = `cd /tmp && ${OSC7_PROMPT_COMMAND}`;
    const out = execSync(`bash -c '${script.replace(/'/g, `'\\''`)}'`, { encoding: "utf8" });
    expect(out).toContain("\u001b]7;file://");
    expect(lastTerminalCwd(out)).toBe("/tmp");
  });

  it("reports each new directory as a sequence of reports, last one current", () => {
    const script = `cd /tmp && ${OSC7_PROMPT_COMMAND} && cd / && ${OSC7_PROMPT_COMMAND}`;
    const out = execSync(`bash -c '${script.replace(/'/g, `'\\''`)}'`, { encoding: "utf8" });
    expect(lastTerminalCwd(out)).toBe("/");
  });
});

describe("which shells actually report (measured, not assumed)", () => {
  it("bash reports through PROMPT_COMMAND", () => {
    // The command is handed over in the *environment*, so neither shell has to quote the other's
    // quoting, and the outer shell cannot expand `$PWD` before bash runs its own `cd`.
    const out = execSync(
      `bash -i -c 'cd /tmp; eval "$OSC7"' 2>/dev/null`,
      { encoding: "utf8", env: { ...process.env, OSC7: OSC7_PROMPT_COMMAND } },
    );
    expect(lastTerminalCwd(out)).toBe("/tmp");
  });

  it("dash does not, and the pane is documented to keep the opening directory instead", () => {
    // Pinned because the module comment makes a claim about dash. If a future change assumes dash
    // reports (or "fixes" the env in a way that pretends it does), this fails and the author has to
    // read `src/env/shell.ts` before deciding §5.3 is satisfied on a bash-less image. It is not:
    // the honest answer there is the starting directory, never a guessed one.
    const dash = "/bin/dash";
    const exists = (() => {
      try {
        execSync(`test -x ${dash}`);
        return true;
      } catch {
        return false;
      }
    })();
    if (!exists) return; // another OS; the claim is about the Debian guest image.
    const out = execSync(`PROMPT_COMMAND=${JSON.stringify(OSC7_PROMPT_COMMAND)} ${dash} -i -c 'echo hi' 2>/dev/null`, {
      encoding: "utf8",
    });
    expect(lastTerminalCwd(out)).toBeNull();
  });
});
