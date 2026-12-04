# Goals 1–2, measured: transparent headers and the boot toast

Both goals were previously "verified" by a document quoting a probe — and that probe, when re-run,
printed `PASS` against a down dev server that served a blank page. It had found **zero headers** and
passed anyway. A measurement that cannot fail is not evidence, so both probes were fixed to exit
non-zero (or 2 for "measured nothing") and re-run against the real app, and the output below is that
run's output rather than a description of it.

Environment: `bun run dev --port 5199`, `HTTP 200` confirmed before probing, Chromium
(`playwright-core`, cached `chromium-1255`), viewport 1440×900.

---

## Goal 1 — no header paints a background

`scripts/probe-header-bg.mjs` walks **all five surfaces** (`?surface=landing|projects|workspace|
connectors|settings`, the app's own deep link) and reads the browser's resolved
`backgroundColor`/`backgroundImage`/`backdropFilter` at every visible `<header>`.

```
=== ?surface=landing === (1 visible header(s))
  [data-shell-chrome] bg=rgba(0, 0, 0, 0) img=null backdrop=null border-b=0px solid oklch(1 0 0 / 0.09)

=== ?surface=projects === (1 visible header(s))
  [data-shell-chrome] bg=rgba(0, 0, 0, 0) img=null backdrop=null border-b=1px solid oklch(1 0 0 / 0.09)

=== ?surface=workspace === (1 visible header(s))
  workspace-header bg=rgba(0, 0, 0, 0) img=null backdrop=null border-b=0px solid oklch(1 0 0 / 0.09)

=== ?surface=connectors === (1 visible header(s))
  [data-shell-chrome] bg=rgba(0, 0, 0, 0) img=null backdrop=null border-b=1px solid oklch(1 0 0 / 0.09)

=== ?surface=settings === (1 visible header(s))
  [data-shell-chrome] bg=rgba(0, 0, 0, 0) img=null backdrop=null border-b=1px solid oklch(1 0 0 / 0.09)

=== verdict ===
visible headers measured: 5
opaque headers: 0 []
page errors: none
PASS: every visible header on every surface paints nothing (transparent)
EXIT=0
```

Every one is `rgba(0, 0, 0, 0)` with no image and no backdrop filter. The `1px` bottom border is a
hairline rule, not a background; the landing and workspace headers have none at all.

### Proof the probe can go red

A passing probe is worthless if nothing can fail it, so `scripts/probe-header-negcheck.mjs` paints a
visible header the way a regression would (a stray `bg-*` class or a CSS rule) and re-measures:

```
visible headers now opaque: 1 -> probe would FAIL (correct)
```

The exit codes are meaningful: **0** all transparent, **1** something paints, **2** BLOCKED (no header
found anywhere, so nothing was measured). The last one is the state the old probe mistook for success.

---

## Goal 2 — the boot is one short info toast

`src/ui/notifications.ts`:

```ts
export const BOOTING_MESSAGE = "Preparing systems…";
```

`grep -rn "Starting the Linux machine" src/ tests/` → nothing in `src/`. The string exists only inside
tests, as something asserted **absent**.

The dead `bootStage` input was also removed, not merely ignored. The parameter was threaded from
`App.tsx` through `useNotifications` into `machineNotification`, and after the rewrite nothing read it —
a stage that could still be passed in is a stage that can leak back into the sentence. Now it cannot
be passed at all.

### The app's own words, measured

`scripts/probe-boot-toast.mjs` opens the workspace (which boots the machine) and reads every toast
message and tone from the live DOM for twelve seconds:

```
distinct toasts observed: 5
  [null] Linux is starting — the machine that builds and previews your website is on its way.…
  [null] Projects are available once the Linux environment is ready — …
  [null] You have this tab. The agent can read it but will not click or type until you hand it over.…
  [info] Preparing systems…
  [success] Linux is ready.

leaked boot-chain words: 0 []
'Preparing systems' toasts: 1 [ '[info] Preparing systems…' ]
PASS: no toast narrates the boot chain
EXIT=0
```

The rows with `tone = null` are persistent status regions, not toasts (they carry no tone attribute);
the two real toasts are the `[info] Preparing systems…` during boot and `[success] Linux is ready.`
after it. Exactly the replacement asked for: the `"Starting the Linux machine: …"` blue toast and the
chain of `boot: Booting debian: compile` → `…: compiled` blue toasts are gone, replaced by one short
info toast.

### The regression is guarded, and the guard bites

`tests/notifications.test.ts` asserts both the exact message and the absence of the words:

```ts
expect(BOOTING_MESSAGE).toBe("Preparing systems…");
expect(only({ environment: machine("booting") }).message).not.toContain("Booting debian");
expect(only({ environment: machine("booting") }).message).not.toContain("compiled");
```

Two mutations, both caught:

| Mutation | Result |
|---|---|
| boot toast message replaced by `"Starting the Linux machine: boot: Booting debian: compiled"` | `× the machine > is blue while it boots, green when it is up, red when it is not` |
| boot toast becomes `` `${BOOTING_MESSAGE} boot: Booting debian: compiled` `` | same test fails |

---

## Re-running any of it

```bash
bun run dev --port 5199 &                       # the probes need a live app
./.tooling/node/bin/node scripts/probe-header-bg.mjs
./.tooling/node/bin/node scripts/probe-header-negcheck.mjs
./.tooling/node/bin/node scripts/probe-boot-toast.mjs
./.tooling/node/bin/node scripts/probe-allow-downloads.mjs "allow-scripts allow-forms allow-same-origin"
```

Each prints its own verdict and exits non-zero when the verdict is not "pass" — so a down server is a
failure to measure, never a pass.

---

## Re-measured 2026-12-03, after ~30 further commits

Both claims were verified live again rather than left at their original result, because a large amount
of unrelated code landed in between and an evidence file that is never re-run is just a historical note.

**Header (goal 1)** — `PROBE_URL=http://127.0.0.1:5174/ node scripts/probe-header-bg.mjs` → `EXIT=0`:

```
?surface=landing    [data-shell-chrome] bg=rgba(0, 0, 0, 0) img=null backdrop=null
?surface=projects   [data-shell-chrome] bg=rgba(0, 0, 0, 0) img=null backdrop=null
?surface=workspace  workspace-header    bg=rgba(0, 0, 0, 0) img=null backdrop=null
?surface=connectors [data-shell-chrome] bg=rgba(0, 0, 0, 0) img=null backdrop=null
?surface=settings   [data-shell-chrome] bg=rgba(0, 0, 0, 0) img=null backdrop=null

visible headers measured: 5
opaque headers: 0 []
page errors: none
PASS
```

**Boot toast (goal 2)** — `node scripts/probe-boot-toast.mjs` → `EXIT=0`:

```
[info] Preparing systems…
[success] Linux is ready.
leaked boot-chain words: 0 []
'Preparing systems' toasts: 1
PASS: no toast narrates the boot chain
```

Note on the surface names: these probes now walk `landing|projects|workspace|connectors|settings`. An
earlier run used `?surface=status`, which the app silently falls back to the default surface for — a
probe that asks for a surface that no longer exists measures the default one twice and calls it coverage.
The shipped vocabulary is pinned by `tests/surface.test.ts`, which is what caught it.
