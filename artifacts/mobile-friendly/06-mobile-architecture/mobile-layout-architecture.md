# Mobile layout architecture

**Status:** Proposed architecture for implementation and verification; not evidence that every surface has been viewport-tested.  
**Scope:** Entire Larpable browser application. Preserve every current workflow and desktop quality.  
**Design priority:** Mobile usability and visual refinement are equal priorities. The visual system remains shared: existing semantic tokens, typography, controls, radii, and motion rules; no parallel mobile theme or new UI dependency.

## Architecture decision

Use the existing state-driven surfaces and CSS-driven workspace stages, with responsive behavior based on available content width and height—not device labels or user-agent detection. Keep the existing 1024px workspace transition as the starting point because it is already coupled to the one-pane stage model. Treat it as a layout transition, not a universal definition of tablet. Tune only where a measured content-fit test demonstrates that the composition fails. Re-evaluate the breakpoint when the desktop pane minimums plus gaps, shell chrome, and required labels no longer fit; document the measured minimum and test just below/at/above it.

Do not infer a 1024px transition for every surface. Landing, Projects, Settings, Status and overlays should wrap/reflow according to their own content constraints. Use CSS container queries for component-local density when supported by the project’s existing CSS setup; otherwise use media queries tied to content-fit thresholds. Avoid breakpoint proliferation.

## Width and height modes

| Mode | Practical starting range | Layout contract |
|---|---|---|
| Compact phone | 320–374 CSS px | Single content column; no side-by-side essential controls; wrap or vertically stack actions; persistent four-destination surface navigation; one workspace stage visible; concise labels must remain understandable. |
| Phone | 375–767 CSS px | Same one-column/one-stage model with additional breathing room; cards may use a denser grid only when card content remains readable. |
| Tablet / compact desktop | 768–1023 CSS px | Content-led reflow; workspace stays focused one-stage model until existing 1024 transition; other surfaces may use two columns only when each column meets its content minimum. Navigation remains discoverable and non-overlapping. |
| Wide desktop | 1024 CSS px and above (existing workspace threshold) | Preserve desktop sidebar, multi-pane workspace, inspector and bottom panel. Keep established split presets and resizable composition; do not constrain wide desktop to phone patterns. |

These are verification bands, not assertions that every exact width has been empirically validated. Test 320, 375, 430, 768, 1024, 1280, 1440, and 1920px widths. Also test short-height landscape independently: height constraints may require scrolling or hiding redundant chrome even when width is large. At 1024px verify both sides of the actual workspace breakpoint. Account for browser zoom/reflow and text enlargement; do not use fixed device pixel assumptions.

## Surface/component adaptation

| Surface / component | Phone | Tablet / threshold | Desktop |
|---|---|---|---|
| App shell / `AppShell` | Compact header and persistent four-item surface switcher (Home, Projects, Workspace, Settings); reserve safe-area space; content scrolls independently where appropriate. | Keep four destinations; avoid introducing a second competing navigation pattern. Allow shell density to respond to available width. | Preserve sidebar/navigation and current shell composition. |
| Landing / prompt, suggestions, template gallery, recent projects, readiness notice | Single-column prompt-first flow; primary create action stays adjacent and reachable; chips wrap; template cards stack or use a content-fit grid; long discovery/story sections remain ordinary scroll content. | Use two-column template/recent layouts only if cards retain readable titles, metadata, and usable actions. | Retain broad gallery and discovery composition; no forced narrow max-width redesign. |
| Projects directory / search, grid-list toggle, project cards/actions | Search and create actions reflow without horizontal page scroll; cards become one column where needed; project actions remain visible or available through clearly labeled menus; rename/delete semantics unchanged. | Grid/list adapts to actual card minimum width; maintain search/filter state through layout changes. | Preserve dense grid/list and desktop controls. |
| Workspace / `WorkspaceNav`, `StageSwitcher`, panes | One stage at a time: Agent, Preview, Files, Terminal, Tools. Keep panes mounted so chat/terminal/preview state is preserved. Persistent stage navigation remains reachable; Tools continues to expose menu/inspector/build substages. | Continue one-stage model below the existing threshold; at/above threshold use the current desktop split composition if its measured minimums fit. | Preserve split presets, panes, inspector and bottom panel; no feature removal. Stage mapping must be exhaustive for every `PaneStage`, including Files and Terminal. |
| Agent chat / transcript, activity, composer, send/stop | Transcript is the primary scroll region; composer remains visible without being covered by the virtual keyboard; multiline entry grows within a bounded region; send/stop and dismiss controls remain operable. Avoid scroll-jacking and automatic focus that summons the keyboard unexpectedly. | Keep workspace pane constraints and scroll ownership explicit. | Preserve desktop transcript/composer proportions and shortcuts. |
| Preview / browser chrome, device controls, attach/reload | Preview stage fills available area; toolbar controls may wrap/scroll intentionally but must not cause page-level horizontal overflow; preserve reachable reload/attach/device actions. Short landscape uses bounded preview scrolling, non-shrinking rows and hides only redundant tab chrome. | Use available height intelligently; no crop of essential preview controls. | Preserve desktop preview chrome and embedded preview behavior. |
| Files / changes / file viewer | Files stage provides full-width explorer/viewer flow; navigation between list and file content remains explicit, with back affordance and retained selection. Changes remains accessible through Tools/inspector. Long names wrap or truncate with a way to inspect full name. | Use split explorer/viewer only when both columns meet minimum widths. | Preserve inspector/file/change pane arrangement. |
| Terminal and build output | Terminal stage occupies its own pane; preserve text selection/copy, horizontal scrolling for code/output, and keyboard access. Build output remains in Tools. Do not equate terminal's intentional horizontal code scroll with document overflow. | Use content-fit split only when terminal remains usable. | Preserve terminal and bottom build panel. |
| Tools / menu, inspector, build | Keep subviews clearly labeled and reachable with back navigation; do not flatten away functionality to fit. | Retain subview structure; adapt columns to available width. | Preserve current inspector/build affordances. |
| Settings / General, AI/provider, Preview, Advanced | Single-column form sections; labels and help remain associated; fields/buttons fit 320px; secrets retain existing masking/reveal behavior; save/status feedback stays near relevant controls. | Two-column form groups only where label/input association and field width remain clear. | Preserve existing grouping/density. |
| System Status / support, environment, boot, diagnostics | Stack status cards and actions; preserve complete resource/platform guidance and distinguish unavailable/unsupported states from failures; diagnostics are readable and scrollable. | Use content-fit card layout. | Preserve dashboard density and diagnostic detail. |
| Dialogs, `Sheet`/drawer, project selector, command palette, popovers, tooltips, toasts | Dialogs/sheets fit visual viewport, scroll internally when needed, clear safe areas and keyboard, retain close/backdrop affordances. Anchored popovers reposition or become bounded sheets where anchoring would clip. Toasts avoid navigation/composer and safe-area obstruction. | Keep dialogs bounded and anchored when space permits. | Preserve current centered dialogs, anchored popovers, and desktop drawer behavior. |
| Orphan preview/error page | Readable single-column error/information state with usable recovery/help links. | Reflow naturally. | Preserve existing standalone page behavior. |

## Responsive implementation constraints

- Keep CSS-driven stage visibility and mounted pane state; avoid conditional unmounting on breakpoint changes.
- Avoid global `overflow-x: hidden` as a fix. Give each scrollable region deliberate ownership and use `min-width: 0` / `min-height: 0` where flex/grid children require it.
- Use safe-area inset variables for fixed/chrome edges and bottom navigation; ensure content can scroll past sticky/fixed elements.
- Preserve current reduced-motion behavior, focus-visible styling, dark/light semantic tokens and touch utilities. Keep visual control geometry compact when a separate effective hit area reliably works.
- No feature, destination, setting, diagnostic, stage, or action may disappear at a viewport breakpoint. Any menu relocation needs a visible, named, keyboard-operable path and preserved state.
- Avoid fixed heights that hide content under browser chrome or virtual keyboards. Use dynamic viewport sizing where appropriate, with safe fallback; measure against the visual viewport.

## Navigation, behavior, and accessibility contract

See [interaction-and-accessibility-spec.md](interaction-and-accessibility-spec.md) for primary/secondary/context/back/deep-link behavior, keyboard/touch alternatives, overlays, scroll/focus, and WCAG 2.2 AA criteria.

## Validation gates

Before visual changes, establish current-revision evidence across all major surfaces and stages at the viewport matrix in `02-findings/findings.md`. Include portrait, short landscape, virtual-keyboard-open forms/composer, and breakpoint edges. Record viewport, browser, revision, orientation and unavailable runtime dependencies for each run. Check page-level horizontal overflow, clipped actions/text, focus visibility, scroll reachability, keyboard/screen-reader names and effective touch dispatch. Distinguish source-derived requirements from exercised evidence. Protect desktop with screenshots and interaction checks at 1280, 1440, and 1920px. The baseline typecheck failure in `stage-switcher.tsx` is pre-existing and must be fixed/verified independently; baseline tests/build were recorded in `00-reconnaissance/baseline-test-results.md`.