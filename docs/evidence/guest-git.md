# PRD 09 §8 (Git worktree isolation): is `git` available in the guest?

Three sessions recorded §8 as blocked because "the guest has no git", while
`docs/prd-queue-status.md` admitted the prerequisite was *unverified*. This is the measurement.

**`scripts/probe-guest-git.mjs`** boots the real Debian image (`public/distros/debian.erofs`) through
`unkernel/node` and asks the guest directly.

## Result

```
PRETTY_NAME="Debian GNU/Linux 13 (trixie)"

which git        -> MISSING
git --version    -> /bin/sh: 1: git: not found
git init         -> /bin/sh: 1: git: not found        EXIT=127
git commit       -> /bin/sh: 1: git: not found        EXIT=127
git worktree add -> /bin/sh: 1: git: not found        EXIT=127
/workspace       -> EXIT=2  (not a git repository)

git is ABSENT from the image — PRD 09 §8 needs it installed into the distro first
init=false commit=false worktree=false => NOT USABLE
```

Exit 1 (the probe's own code; `EXIT=127` in the output is the guest shell's).

## What this settles, and what it does not

**Settled:** every §8 operation — `init`, `add`/`commit`, `worktree add` — fails at the first step because
the binary is not there. `/workspace` is not a repository either. So §8 cannot be implemented by writing
application code; the prerequisite is a **distro change** (install `git` into the EROFS image), which is a
different task with a different owner than "add worktree support to the agent".

**Not settled:** whether `git` would be *sufficient* if installed. That needs a re-run of this probe after
the image changes; the probe is written to answer it (it checks a real `init` → `commit` → `worktree add`
sequence, not just `command -v`, because a binary that cannot write `.git` on a read-only mount would not
be usable).

**A caveat this probe earned the hard way:** my first version guessed the process API (`proc.on("stdout")`)
and threw. It only looked like a pass because the exit code was read through a pipe (`tail`'s status, not
the probe's). The probe now reads `process.stdout`/`stderr` as Web `ReadableStream`s and `process.ended`
as a `KernelEndEvent`, and reports an unknown exit status as unknown rather than as `0` — a `closed`
process has no code, and inventing one would be the same class of mistake as the blank screenshot that
reported success.

Re-run: `./.tooling/node/bin/node scripts/probe-guest-git.mjs`
(exit 0 = git usable, 1 = absent/unusable, 2 = guest could not boot, i.e. measured nothing.)
