# Interaction audit

This is a source-and-test audit, not a complete browser/keyboard acceptance run. The strongest component patterns are documented and tested; the main gaps are modal focus containment and the breadth of real-browser interaction coverage.

## Findings and recommendations

- **[High] Modal surfaces do not contain focus or make background content inert.** `src/ui/components/sheet.tsx:81–87` moves focus into the sheet and restores it on cleanup; `:89–110` handles Escape and outside pointer-down. But there is no Tab trap, and the backdrop is not itself an inert/hidden boundary for background controls. The component advertises `aria-modal="true"` at `:116–119`, so keyboard focus can still reach content behind a supposedly modal sheet. `src/ui/command-palette.tsx:88–114` likewise declares a modal dialog but only handles Escape, arrows, and Enter; it does not contain focus or restore it on close. **Recommendation:** use a shared, well-tested modal primitive (or implement focus containment, background inertness, and focus restoration) and add tests that Tab/Shift+Tab cannot escape and that closing returns focus to the opener. The current sheet tests cover focus-in, Escape, backdrop and inside presses, but not focus containment (`tests/workspace-sheet.test.tsx`).

- **[Medium] The command palette’s dismissible backdrop only handles mouse-down.** `src/ui/command-palette.tsx:88–91` closes when `onMouseDown` targets the overlay. Touch and pen input do not necessarily generate the mouse event this relies on. **Recommendation:** handle pointer-down on the backdrop, and add tests for pointer/touch dismissal. The keyboard navigation and empty-result behavior are covered in `tests/command-palette.test.tsx`.

- **[Medium] Global shortcuts can fire while another modal is open.** `src/ui/use-shortcuts.ts:25–47` registers Ctrl/Cmd+K, Ctrl/Cmd+Shift+P, Ctrl/Cmd+B and Ctrl/Cmd+J on `window`, without checking whether a modal or another overlay owns interaction. A shortcut can therefore open the palette or toggle workspace UI while a sheet is active. **Recommendation:** centralize shortcut dispatch and suppress global actions while modal surfaces are open; test shortcut behavior in text fields and overlays. The hook’s comments document its intent, but no shortcut-specific test file was present in the test inventory.

## Positives

- **Popover behavior is unusually explicit and well evidenced.** `src/ui/components/popover.tsx:76–117` focuses on open, restores focus for Escape/close-button dismissal, closes on outside pointer-down, and avoids dismissing on its anchor. It is labelled and non-modal (`:125–130`). `tests/popover.test.ts` checks decision rules and guards the event wiring; `docs/provider-popover.md` records an 11-check Chromium run, including focus and dismissal at 390×844. Note that this evidence applies to the popover, not the sheet or command palette.

- **Sheet semantics and dismissal have a strong baseline.** The sheet portals to `document.body`, labels its modal dialog, focuses it on open, supports Escape/backdrop dismissal, and is absent from the DOM when closed (`src/ui/components/sheet.tsx:1–5, 81–110, 116–119`). `tests/workspace-sheet.test.tsx` exercises these behaviors and the workspace drawer’s navigation.

- **Reusable controls establish good accessibility defaults.** `src/ui/components/icon-button.tsx:43–54, 80–97` requires an accessible label, provides a real button, and uses shared touch-target/focus styling. `src/ui/components/input.tsx:14–25` centralizes focus and invalid-state styling. The prompt composer has a visible screen-reader label and handles Enter/Shift+Enter while avoiding submission during IME composition (`src/ui/prompt-composer.tsx:93–100, 131–143`).

- **Tabs are intentionally modeled as pressed buttons, not incomplete ARIA tabs.** `src/ui/stage-switcher.tsx:10–16, 63–83` explains why its panels remain mounted and uses `role="group"` with `aria-pressed` and `aria-controls`. This avoids claiming tablist/roving-focus behavior that the component does not implement.

- **Toast announcements and recovery affordances are considered.** The toast host keeps a polite live region mounted and provides named dismissal buttons (`src/ui/components/toast.tsx:1–25, 55–88`). `docs/toast.md` describes ownership and persistent destinations for errors; the view and hook have dedicated tests (`tests/toast-view.test.tsx`, `tests/toast-hook.test.tsx`, referenced in the doc). This is a useful distinction between transient notices and persistent error state.

## Caveats

- This review inspected source, tests, and docs; it did not run an end-to-end browser audit or independently reproduce the interactions. The documented Chromium acceptance evidence for the popover is quoted as project documentation, not a fresh run.
- The sheet test file uses jsdom and explicitly notes it has no layout engine; geometry and hit-target claims need the documented real-browser acceptance runs.
- Tests that assert component markup/source or jsdom event behavior do not establish behavior in every browser or assistive technology.
- The shortcut-test observation is based on the repository test-file inventory inspected during this audit; it is not a claim that no indirect coverage exists elsewhere.
- No application source changes are part of this audit.

## Synthesis

The codebase has thoughtful, source-documented interaction conventions, reusable accessible controls, and focused tests for popover, sheet, command palette, and toast behavior. The most important follow-up is to make the two modal surfaces genuinely modal for keyboard users—contain focus and restore it reliably—then broaden overlay and shortcut coverage to pointer/touch inputs and competing open dialogs.
