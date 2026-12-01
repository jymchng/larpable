# Interaction and accessibility specification

**Applies to:** Home, Projects, Workspace and all stages, Settings, System Status, overlays, and orphan preview/error state. This is the target behavior contract for implementation and QA, not a claim that current runtime behavior has passed.

## Navigation hierarchy

### Primary navigation — application surfaces

- Primary destinations remain **Home, Projects, Workspace, Settings**.
- On compact layouts, expose these as a persistent, clearly named four-item surface switcher. Account for bottom safe-area inset and keep page content scrollable beyond its footprint. Ensure the switcher does not cover focused inputs or submit actions when the virtual keyboard opens.
- On desktop retain the existing sidebar/navigation composition. Do not render visually hidden duplicate navigation in the accessibility tree; if duplicate responsive representations exist, inactive ones must be genuinely hidden (`display:none`/`hidden` or equivalent) and have no focusable descendants.
- Keep System Status reachable from existing contextual status/readiness/support actions; do not add a fifth persistent destination unless testing demonstrates current discovery is inadequate. Status remains a full surface with a stable deep link.

### Secondary navigation — Workspace stages and subviews

- Workspace's five destinations remain **Agent, Preview, Files, Terminal, Tools**. Phone uses one stage at a time; desktop retains split panes and inspector/bottom-panel behavior. Preserve pane state while switching stages.
- Tools retains its **menu, inspector, and build** subviews. Use explicit labels and a visible back/up affordance to return to Tools or the prior workspace context; browser Back must not be the only way out.
- File list/viewer, project grid/list, settings sections and template categories are secondary navigation within their owning surface. Preserve selected item/filter when adapting layout; provide a labeled route back to the owning list/section.
- Active destination is visually distinguishable without color alone and exposed with a suitable state (`aria-current` for navigation links or `aria-pressed` for toggle buttons, consistently with the existing control model).

### Contextual navigation and actions

- Project actions (open, rename, delete), readiness/status actions, preview controls, file/change actions and diagnostics stay next to their relevant content or in an explicit labeled action menu. Confirmation remains required for destructive deletion.
- Context menus are keyboard-operable and touch accessible; do not require hover. Any menu relocated into a sheet retains item names, order and action outcomes.
- Command palette remains available by Ctrl/Cmd+K on desktop and through a visible, named action on touch layouts. It must not be the sole route to any feature.

### Back, dismissal, and deep links

- Back follows the user's immediate hierarchy: overlay → owning surface/subview; file viewer → file list; Tools subview → Tools; Workspace stage → Workspace context; surface → prior surface only when a meaningful in-app history exists. Never silently discard unsaved text, terminal session, agent activity, selection or settings.
- On touch, provide a visible close/back button for overlays and subviews. Backdrop tap may dismiss only where that behavior is already intended and does not destroy work; explicit close is always available. Escape closes the topmost dismissible overlay.
- Preserve query deep links using the existing `surface`, `section`, and `pane` parameters. A valid deep link selects the intended destination/subsection, leaves the URL shareable/reloadable, and does not require the user to begin at Home. Invalid/unknown values fail safely to a usable default and do not strand the app. Query changes and browser Back/Forward must restore coherent navigation state without resetting live workspace contents.
- Status, project, section and pane deep links must not encode credentials or private provider values. Deep-linked destinations retain normal focus and title/context cues.

## Touch and non-gesture alternatives

- Every interactive target should provide at least a **24×24 CSS-pixel target or satisfy a WCAG 2.2 AA spacing exception** (SC 2.5.8); use a **44×44 CSS-pixel effective target as the product usability goal** where feasible, consistent with existing tap-target utilities. 44px is a stricter product target, not the WCAG AA minimum.
- For compact controls, verify the *effective dispatch region*, not only the painted icon box. Enlarged hit regions must not overlap so that adjacent targets steal events; boundary probes should invoke exactly one intended control. Provide adequate separation if effective targets cannot be enlarged safely.
- Do not require swipe, drag, pinch, long-press, hover, or device orientation for any operation. Retain visible button/menu alternatives for navigation, resize/split presets, dismiss/close, preview controls, and file/project actions. For any necessary drag operation, provide a single-pointer non-drag alternative consistent with WCAG 2.2 SC 2.5.7 (e.g. explicit move/resize controls or preset buttons).
- Controls work with touch, mouse, keyboard and assistive technology; use native buttons/links and form controls where possible. No action may depend on precise pointer movement alone.

## Keyboard, focus and assistive technology

- Logical focus order follows visual/reading order. All interactive controls are reachable and operable by keyboard; visible focus indicator is never obscured by sticky navigation, dialog boundaries, or scroll clipping (WCAG 2.4.7 and 2.4.11).
- Use semantic landmarks/headings, meaningful accessible names for icon-only controls, correctly associated labels/help/error text, and appropriate status/live-region announcements for agent activity, builds, saves and failures. Hidden responsive controls must not remain keyboard focusable or announced.
- Modal dialogs/sheets expose dialog semantics and an accessible name; move focus into on open, contain tab navigation as appropriate, support Escape when dismissal is permitted, and restore focus to the invoking control on close. Background content is inert while modal. Non-modal popovers do not trap focus; Escape/outside dismissal and focus behavior are defined and tested.
- Do not move focus unexpectedly on stage changes. On deliberate navigation, focus a useful destination heading/region or retain focus on the activating control according to established behavior. Never auto-focus the prompt/composer in a way that unexpectedly opens the mobile keyboard.
- Test at 200% zoom and narrow reflow; text and controls remain available without two-dimensional page scrolling except for intrinsically two-dimensional content such as terminal/code or preview. Text resizing must not clip, overlap, or remove information (WCAG 1.4.4, 1.4.10).

## Safe areas, keyboard, scroll and sticky UI

- Fixed top/bottom chrome, surface switcher, stage controls, toasts and sheets respect `env(safe-area-inset-*)` using existing safe-area variables. Ensure enough content padding that the last actionable item can scroll completely above fixed chrome.
- Treat the virtual keyboard as a viewport change. When editing prompt, chat, search, settings or dialogs, the active field, relevant validation, and submit/close action remain visible/reachable. Resize or scroll the owning content region; do not let keyboard overlap trap focus. On dismissal restore sensible scroll position.
- Assign one intentional vertical scroll owner per region (surface body, transcript, file list, terminal/output, or modal body). Avoid nested competing scroll areas where possible; where necessary, ensure wheel, touch and keyboard scroll work and boundaries are discoverable. Preserve transcript/terminal position when changing stages.
- Sticky/fixed controls must not obscure content or focused controls (WCAG 2.4.11). Avoid sticky headers that consume the short landscape viewport; hide only redundant chrome, never essential actions or context. Toolbars can wrap or use their own explicit horizontal scroller, but must remain keyboard reachable and should signal continuation.
- Dialog/sheet body scrolls independently when content exceeds the visual viewport; keep title and close action available without covering the focused field. Popovers reposition or constrain to viewport edges rather than clipping offscreen.

## WCAG 2.2 AA acceptance checklist

- **1.4.3 Contrast (Minimum):** normal text ≥4.5:1; large text ≥3:1. **1.4.11 Non-text Contrast:** essential control boundaries/states and graphical indicators ≥3:1 against adjacent colors. Check both themes and interaction states.
- **1.4.10 Reflow / 1.4.4 Resize text:** reflow at 320 CSS px and 200% text zoom without loss of information/functionality or page-level two-dimensional scroll, aside from inherently two-dimensional content.
- **2.1.1 Keyboard / 2.1.2 No Keyboard Trap:** all functions keyboard-operable; overlays have deliberate entry/exit and no unescapable trap.
- **2.4.3 Focus Order / 2.4.7 Focus Visible / 2.4.11 Focus Not Obscured (Minimum):** coherent order, visible indicator, focused target at least partly visible and not entirely hidden by author-created content.
- **2.5.7 Dragging Movements:** provide a single-pointer alternative for drag operations. **2.5.8 Target Size (Minimum):** 24×24 CSS px or a defined criterion exception; separately enforce the product's 44px effective-target goal where appropriate.
- **3.3.1 Error Identification / 3.3.2 Labels or Instructions:** identify form errors in text and associate instructions/labels with controls.
- **4.1.2 Name, Role, Value / 4.1.3 Status Messages:** expose control names/roles/states and announce asynchronous status without unnecessarily moving focus.
- Preserve existing reduced-motion behavior; animation must not be the sole means of indicating a state.

## Release verification matrix

For Home, Projects, Workspace (all five stages and Tools subviews), Settings, Status, and representative dialog/sheet/popover/palette states: exercise 320×568, 375×812, 430×932, 768×1024, 1024×768, 1280×800, 1440×900, 1920×1080; include 844×390 or equivalent short landscape. Run keyboard-only and touch dispatch checks, test virtual-keyboard-open form/composer behavior where browser tooling supports it, check safe-area insets on device/emulation, validate deep links and browser history, and inspect accessible names/focus/contrast. Record unsupported runtime-dependent actions (e.g. guest boot) as unavailable rather than passed.