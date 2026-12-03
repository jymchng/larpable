# On a phone

What changes below the laptop breakpoint, what the browser measures, and what is still
unknown. The measured half lives in [`mobile-report.md`](mobile-report.md); this page is the
part a number cannot state.

## One primary surface at a time

A phone is not a narrow laptop. Two 400-px-tall panes stacked in an 844-px window give the
transcript four lines and the preview a crop of a website, and a user who scrolls to the
preview loses the prompt box. So below Tailwind's `lg` — 1024 px, `STAGE_BREAKPOINT_PX` in
`src/ui/stage.ts` — the workspace shows **one primary surface** at a time, and the phone
navigates between them from a bottom bar.

The v0.4 stage vocabulary has five names: **agent** (the conversation), **preview**,
**files** (the inspector's file tree, full height), **terminal** (the shell, full height)
and **tools** (the secondary surfaces). The hiding is one media query in
`src/ui/globals.css`, keyed on `data-stage` on `<main>` — an allow-list per stage, so a
pane cannot leak into a stage that never asked for it:

```css
@media (max-width: 1023.98px) {
  [data-stage="agent"] > [data-pane="preview"],
  [data-stage="agent"] > [data-pane="inspector"],
  /* ... one allow-list entry per stage ... */
  [data-stage="files"] > [data-pane]:not([data-pane="inspector"]),
  [data-stage="tools"][data-tools-view="menu"] > [data-pane]:not([data-pane="tools-menu"]) {
    display: none;
  }
}
```

Four consequences worth knowing:

- **Every pane stays mounted.** The hidden ones are `display: none`, not unmounted, so a
  reply keeps streaming while the user reads the preview, and the terminal keeps its shells.
- **The terminal never moves in the DOM.** The agent pane carries two named regions —
  `data-region="chat"` and `data-region="terminal"` — and the agent stage hides one while
  the terminal stage hides the other. Moving a live pty between DOM parents would tear the
  session down; hiding it cannot.
- **It applies before hydration.** The rule is the browser's, so the first frame is already
  correct and the layout cannot disagree with a React render.
- **It degrades.** A browser that ignores the query sees the stacked layout the markup
  describes — usable, not blank.

`?pane=preview` (also `files`, `terminal`) selects the stage a link is about
(`stageFromSearch`), which is how a report or a bug ticket can point at the half it means.

## The navigation architecture

v0.4 gives the phone a deliberate interaction model instead of a compressed desktop:

| Piece | What it is | File |
| --- | --- | --- |
| **Top app bar** | Hamburger · project selector (a popover on a tablet, a full-width sheet on a phone) · status chip · the `d` diagnostics glyph | `src/ui/dashboard.tsx`, `src/ui/project-selector.tsx` |
| **Bottom navigation** | Agent · Preview · Files · Tools — four 48 px rows in the thumb zone, in flow (never `fixed`), the home indicator's inset spent inside the bar, the active item marked by colour *and* a 2 px rail | `src/ui/workspace-nav.tsx` |
| **Workspace drawer** | The hamburger's full map: workspace destinations, the project context (current, new, all), app destinations and the theme | `src/ui/workspace-drawer.tsx` |
| **Bottom sheets** | The project sheet and the drawer: `role="dialog"` + `aria-modal`, focus in on open and back to the trigger on close, Escape / backdrop / close-button dismissal, safe areas at the edges it touches, portal into `document.body` (the shell clips fixed children) | `src/ui/components/sheet.tsx` |
| **Tools screen** | The Tools stage opens a launcher — Terminal · Changes (with the run's change count) · Build output (with the build's verdict word) — and each row opens the same mounted pane the desktop uses, with a one-row back bar. Machine diagnostics live in Settings. | `src/ui/tools-menu.tsx` |

The bar and the drawer are one navigation vocabulary: the same stage names, the same
`setStage` verb, the same icons (`STAGE_ICON` in `workspace-nav.tsx`). The drawer adds the
secondary destinations and the project context; it does not duplicate the app-level
surface hierarchy (Home / Projects / Settings live in the app's own switcher).

### Landscape: a 196 px pane

At 844 × 390 the header, the switcher and the status bar took 158 of the 390 px, so the panes
were 196 px tall. (That figure was measured when the status bar was still a row under the header;
it is inside the debug popover now — `docs/debug-popover.md` — so the panes have that row back.
The numbers below are still the ones that motivated the scroll rules, because the preview chrome
they describe did not shrink.) — and the preview's chrome (tab strip 29, browser bar 53, device toolbar 55,
publish row 61, build strip 57) came to 255 px before any content. Because `body` is
`overflow: hidden`, that did not scroll: the document grew to 574 px and the frame and its
empty state were clipped below the fold, unreachable.

Two rules fix it, both in the `max-height: 500px` block in `globals.css`: the preview pane
becomes the scroll container (with `min-height: 11rem` under the frame so it is never crushed
to a sliver), and the tab strip steps aside because it only repeats the build name the address
bar already shows. Nothing functional is hidden — publish, install & build, reload, the address
and the device presets are all still there; you scroll the pane instead of losing it.

That is why the acceptance run asserts **both** directions: `scrollWidth <= clientWidth` (a
`min-w` that loses) *and* `scrollHeight <= clientHeight` (a pane that grows the document where
nothing can scroll). The second check is what would have caught the 574 px document.

## The Tools stage, as a screen

Files, changes and build output were desktop-only columns; the first remediation answered
with a stacked "Tools" stage, and v0.4 answers with a **screen**: the Tools stage opens a
launcher (`src/ui/tools-menu.tsx`) whose rows name the tool, say in one line what it is,
and carry the fact that makes the choice easy — the change count or the build's verdict
word. A row's destination is the same mounted pane the desktop uses: Changes and Build
output reveal the inspector and bottom panel through `[data-tools-view]` (no re-mount, no
lost scroll), Terminal navigates to the terminal stage. Machine diagnostics are in Settings.
The stage's state survives a visit to the preview — the component is never unmounted, so
the user who left Changes comes back to Changes.

- **What it deliberately does not duplicate.** The terminal element stays in the agent
  pane — moving a live pty between DOM parents would tear the session down — and machine
diagnostics live in Settings.
- **The bar's items are real targets.** Each bottom-bar row paints at 48 px
  (`min-h-[3rem]`) — above the 44 px floor — and `aria-controls` names the pane the
  stage shows; `aria-pressed` says which one is current.

## The thumb, not the pointer

A 32 px button is comfortable under a mouse and an error under a thumb; WCAG 2.5.5 asks for
44 px. The rule is responsive rather than global: **32 px from `lg` up, 44 px below it**, in
exactly one place — `src/ui/touch.ts`:

| Constant | Class | Used for |
| --- | --- | --- |
| `TOUCH_TARGET_ICON` | `max-lg:size-9 tap-target` | square controls: icon buttons, terminal keycaps, the new-shell `+` |
| `TOUCH_TARGET_BLOCK` | `max-lg:min-h-9 tap-target` | controls with words in them: disclosure headers, the stage switcher's tabs |

The documented exceptions are controls that sit *inside a line of text* — the `×` that closes a
shell tab, and the shell tab itself — marked `data-inline` and held to WCAG 2.5.8's 24 px instead.
The tab was 36 px tall until it was asked to be smaller (user request: *"the Shell <N> tab in the
terminal pane has too high a y padding around the Shell <B> text"*); 24 px of ink for a 15 px line
still clears 2.5.8, and the × beside it is the same size. The browser audit enforces both floors by
measuring `getBoundingClientRect()`, not by reading the class names.

## The keyboard, and the visible area

`100dvh` fixed the URL bar and did not fix the keyboard: on iOS the visual viewport shrinks
while `dvh` keeps its height, so the composer ends up under the keyboard exactly when it is
being typed into. `src/ui/use-app-height.ts` reads `window.visualViewport.height` and the
shell sets its height from it — clamped to the layout viewport, and `null` (leave `100dvh`
alone) when there is nothing trustworthy to read. `html` also sets `text-size-adjust: 100%`
so landscape does not inflate the 11 px readouts, and the page sets `overscroll-behavior:
none` so rubber-banding cannot look like a broken guest.

## Booting Linux on a handset

The kernel's requirements do not change with the device; the failure does. `src/ui/mobile.ts`
turns the support report into sentences, and it says different things on purpose:

- **No WebAssembly JSPI.** The requirement itself is `WebAssembly.Suspending`, and the
  desktop wording lives in `src/env/support.ts`: *"use Chrome/Edge 137+,
  Firefox 153+, or Safari 27+"*. On iOS that sentence is wrong advice — every browser there
  is Safari underneath, so Chrome and Firefox on an iPhone are the same engine that just
  failed, and "install Chrome" sends the user to the App Store for it. The `ios` sentence in
  `JSPI_ON_PHONE` says updating iOS is the only fix on that device. On Android, current
  Chrome and Edge (137+) do have JSPI and work; a browser built into another app — a social
  app, a shopping app — usually does not, so the `android` sentence names that case and says
  opening the page in Chrome itself is often the whole fix.
- **About 4 GB of memory or less.** The guest needs most of a gigabyte before it runs
  anything and an `npm install` needs more, so a build can fail out of memory even though the
  kernel booted. The note is printed only when the browser reports a small number; iOS
  reports nothing, and nothing is not "0 GB".
- **A backgrounded tab is suspended.** A suspended guest looks exactly like a hung one, so
  the note asks the user to keep the tab in front — the one habit that keeps a mobile boot
  alive.

### What those notes promise, and what they do not

They are sentences, not switches. `handsetNotes` returns `MobileNote[]`
(`src/ui/mobile.ts`), `src/ui/environment-panel.tsx` renders them in the browser report, and
nothing in the app changes what it does because of them — the boot still runs on the real
`SupportReport` from `src/env/support.ts`.

- **The facts are the browser's.** `detectHandset` (called once in `src/ui/App.tsx`) reads
  `innerWidth`, `navigator.userAgent`, `navigator.deviceMemory` and `(pointer: coarse)`. A
  narrow desktop window therefore gets no iPhone sentence: `isHandset` needs the coarse
  pointer or a phone user agent as well as a width below `STAGE_BREAKPOINT_PX`, because
  telling a resized laptop to update iOS would be a lie.
- **Silence is not a number.** `deviceMemory` is coarse and absent on iOS; missing or
  nonsense both collapse to `null`, so no note ever claims "0 GB", and a device that reports
  8 GB gets no memory sentence at all.
- **They do not promise a boot or a build.** On a handset that passes the support check the
  memory sentence can still appear, and the guest's own out-of-memory message is what reports
  a failed build — the note says exactly that, and the wording is asserted in
  `tests/mobile-stage.test.ts` rather than trusted.
- **They are where they cannot be missed, and cannot block.** They live inside the
  collapsed browser report next to the boot button, not in a toast over the panes, so reading
  them is optional but reaching them is one press.

The boot card itself is not on the phone's main screen: it is inside the browser report
behind the `d`-in-a-circle control beside the wordmark, collapsed by default. Three
requirement rows and a boot button are not what someone who came to build a website needs to
scroll past, and the sheet is absolutely positioned so opening it cannot reflow the panes.

## When the person switches apps mid-turn

Nothing in the agent pauses or aborts on `visibilitychange`, `blur` or `pagehide`, and the loop
is driven by promises (fetch streams, the guest's workers), never by `requestAnimationFrame`.
What can still go wrong in the background is the platform's doing, and each case has a guard:

- **Freezing.** While a turn runs the page holds a shared Web Lock (`larpable-agent-turn`,
  `src/agent/background.ts`), released when the turn ends. Chromium's tab-freezing and
  discarding heuristics skip pages holding a Web Lock; Firefox and Safari have no such
  policy, so there it does nothing (and it is feature-detected).
- **Budgets charged for time the page was frozen.** The turn and tool timeouts (`loop.ts`) and
  the guest command timeout (`unkernel-environment.ts`) count *awake* time
  (`src/lib/awake-timer.ts`): a gap of more than 75 s between ticks is a suspension and is not
  charged. A merely hidden page — throttled to one timer wake a minute — is charged in full.
- **A dead socket.** A provider request that fails or times out while the page is (or was)
  hidden does not end the turn: the loop waits for the page to be visible, re-sends the
  transcript so far (finished tool calls are not run again) and the chat shows
  "Reconnected — continuing." At most two such resumes per turn (`maxResumes`).
- **Coming back.** A turn that ends while hidden puts "✓ Done — " (or "! Stopped — ") in front
  of the tab title until the page is visible again, and shows a system notification only if
  the person already granted permission — the app never asks.

What the browser still cannot be made to do: iOS Safari (every iOS browser) suspends a
backgrounded page entirely after a few seconds — no JavaScript, no guest, no network — so on
an iPhone the turn *pauses* and resumes on return rather than continuing; Android Chrome may
do the same after some minutes, or discard the tab under memory pressure, and a discarded tab
loses the turn (the transcript in memory goes with it). The guest kernel's own scheduling
(`unkernel`) uses `Atomics.waitAsync`, which background throttling does not delay; on a
browser without it, it falls back to `setTimeout` and runs slower in a hidden tab.

## What is measured, and what is not

`bun run acceptance:mobile` drives Chromium at 390 × 844 and 844 × 390, on a fresh load and
live after a real boot, and writes [`mobile-report.md`](mobile-report.md) plus the two
screenshots in `docs/evidence/`. The report carries the numbers it judged, not just verdicts:
each pass lists `scrollWidth` against `clientWidth`, `scrollHeight` against `clientHeight`, the
widest element right edge against `innerWidth`, and every visible control's measured rectangle
(narrowest first, with the `data-inline` floor called out where it applies). It exits non-zero
unless every check passes. It is honest about being a Chromium measurement on a loopback dev
server, which leaves three gaps:

- **Not Safari.** iOS is the platform whose WebKit version decides whether the kernel boots,
  and this run cannot open it. The `mobile.ts` sentences are the substitute, and they are
  tested as strings, not as behaviour.
- **No soft keyboard.** The `visualViewport` path is covered by `appHeight`'s unit tests and
  a resized window, not by an iOS keyboard shrinking the page.
- **No thumb.** A 44 px rectangle is measurable; whether a keycap at the edge of the screen
  is comfortably reachable one-handed is not. The terminal key row scrolls horizontally when
  the eight keys do not fit, which is the trade this layout makes.
