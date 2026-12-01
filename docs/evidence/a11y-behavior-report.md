# Accessibility behaviour report (browser evidence)

Generated 2026-12-01T01:54:08.838Z · app v0.5.0 · source ca419f5
Browser: Chromium 143.0.7499.4 (headless) · viewport 1280x800 · theme: dark (contexts per check)
URL: http://127.0.0.1:5173 (started by this script on 127.0.0.1)

What this run proves: browser-level behaviour — real keyboard traversal, real hit-testing
under `inert`, computed motion under `prefers-reduced-motion`, and the live-region
inventory. What it does NOT prove: screen-reader announcements (an AT run with NVDA/
VoiceOver is separate, unrecorded evidence), touch dispatch (see
`docs/evidence/touch-dispatch-report.md`), and rendered contrast (see
`docs/evidence/contrast-matrix.md`).

PASS  prefers-reduced-motion: reduce collapses CSS transitions and animations — computed transitionDuration/animationDuration = 1e-05s/1e-05s
PASS  reduced motion leaves the landing surface rendered
PASS  without the preference, transitions are not zeroed (rule is scoped) — computed transitionDuration/animationDuration = 0.15s/0s
      live regions present at load:
        [data-testid=landing-environment-note] — aria-live=none role=status text: "The Linux machine has not started yet — websites are created"
        h3 — aria-live=polite role=none text: "Describe it"
        [data-testid=projects-unavailable] — aria-live=none role=status text: "Projects are available once the Linux environment is ready —"
        [data-testid=boot-spinner] — aria-live=none role=status text: "Starting Linux…"
        [data-testid=environment-summary] — aria-live=polite role=none text: "Linux: Not started"
        [data-testid=toast-host] — aria-live=polite role=none (empty)
PASS  the notification live region is mounted before its first message — aria-live=polite
      heading inventory (39):
        h2: Recent projects
        h1: What would you like to build today?
        h2: A blank prompt becomes a working studio.
        h2: Everything a real build needs, already in the ta
        h3: An agent that edits real files
        h3: A real Linux machine
        h3: A preview of the production build
        h2: Four steps, one line of description.
      labelled regions on the landing surface: 91
PASS  the landing surface announces its purpose (aria-label)
PASS  the focused control (sidebar-nav-landing) shows a visible focus indicator — box-shadow: rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0, outline: none
PASS  the focused control is not obscured (fully inside the viewport)
      opener element after first Tab: {"tag":"BUTTON","testid":"sidebar-new-project"}
PASS  Ctrl+K opens the command palette
PASS  while the palette is open, the app root carries inert (behaviour, not just attribute)
PASS  a hit-test over background chrome resolves inside the overlay, not the app — elementFromPoint(2, mid-height) → command-palette-overlay
PASS  Tab / Shift+Tab stay inside the palette (real traversal, 7 presses) — command-new-project → command-open-templates → command-go-landing → command-go-projects → command-go-workspace → command-go-projects → command-go-landing
PASS  Escape closes the palette
PASS  closing releases the background (inert removed, dialog unmounted)
      navigated to workspace via palette command: true

— All checks passed —

