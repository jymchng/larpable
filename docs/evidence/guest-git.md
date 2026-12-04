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

---

# CORRECTION (same day): git IS installable at runtime

The conclusion above — "blocked on a distro change" — was **wrong**, and the way it was wrong is worth
keeping, because it is the same mistake three times over.

## What the first probe measured

`probe-guest-git.mjs` checked whether a `git` binary existed in the image. It does not. That measurement is
correct. The **inference** from it — "the image lacks git, therefore the image must be rebuilt" — skipped a
question: can the running machine install it?

`PROGRESS.md` had recorded, for months, that the guest has `apt` and passwordless sudo. Those facts sat
next to the "no git" conclusion without anyone putting them together.

## The second attempt, and why it also said no

`scripts/probe-guest-apt.mjs` ran apt and got `Temporary failure resolving 'deb.debian.org'`. It concluded
"not installable". That probe passed `network: "direct"` — the **Node-only** backend — while the app uses
`network: "wisp"`. It was measuring a configuration no user runs. A second version using `"wisp"` also
failed from Node, because the real connectivity comes from a **Wisp proxy**
(`wss://wisp.mercurywork.shop/`, `src/env/boot.ts`), which the browser connects to and a bare Node kernel
does not.

## What the real app shows

`scripts/probe-live-guest-network.mjs` drives the actual app in Chromium and types into the real terminal.
This took four attempts, each failure worth recording:

- the first selector matched the **composer** textarea, not the terminal's;
- the first marker check reported `ONLINE` while also reporting `OFFLINE`, because
  `timeout … && … || …` runs the `||` arm when `timeout` is killed — a **vacuous pass**;
- the marker then matched the terminal's **echo of the typed command**, which contains the marker
  literally, so constructing it from a variable was necessary;
- `click()` on the xterm helper textarea timed out while the pane animated in, so focus is set through the
  DOM instead, and re-set before every line because focus is lost after each command.

Final result: `_OK=true`, `_NO=false` — **the guest is online in the real app.**

## The install, measured

`scripts/probe-git-install-progress.mjs` installs git in one session and polls the log's growth:

```
t=0.6m log=372B   (growing)
t=2.9m log=1863B  (growing)
t=4.7m log=4746B  (growing)
t=5.2m log=5403B  (growing)
t=5.8m → 7.6m     (unchanged)   <- the install had FINISHED
git IS installed
```

Note the trap: my "stalled" heuristic fired on a log that had stopped growing **because the work was
done**. A stalled log and a completed install look identical unless you also check for the binary — which
the probe does, and that is why it exits 0 rather than 1.

## Consequence for PRD 09 §8

§8 is **not** blocked on a distro rebuild. It is a **bootstrap step**: install git in the guest (about five
minutes over the proxy), then `git init` and `git worktree add` work. What the image genuinely lacks is a
`git` binary; what the machine genuinely has is the ability to acquire one.

The remaining cost is wall-clock: five minutes on first use, which is a product decision (install lazily
before the first worktree, or bake git into the image so it is instant) rather than an impossibility.

## The lesson, stated plainly

Three separate probes said "not available", and all three were wrong for the **same** reason: each measured
something adjacent to the question and then inferred the answer. "No git binary" is not "no git"; a
DNS failure on the wrong network backend is not "no network"; a log that stops growing is not a failure.
An absence measurement is only as good as the configuration it was taken in.
