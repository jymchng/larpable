# Component decision matrix

| Need/component | Existing candidate | Accessibility/keyboard/touch | Maintenance/docs | Size/theme/performance | Decision |
|---|---|---|---|---|---|
| Compact icon buttons / mobile targets | `IconButton`, `Button`, `src/ui/touch.ts`, `.tap-target` | Required label and native button semantics; verify real edge dispatch, no overlap, keyboard activation | Local component + tests; well documented | No additional package; existing semantic tokens | Keep; verify MF-001; only patch failed callers |
| Workspace navigation | Native buttons + `StageSwitcher`/`WorkspaceNav` | `aria-pressed`, labels, native activation; test full stage set | Local code; typecheck currently exposes missing stage map entries | No new size; existing colors/radii | Fix exhaustive stage data per MF-003; retain stage-based layout |
| Drawers / modal sheet | Existing `Sheet` + shared modal layer | Modal semantics, inert background, focus containment/restoration, Escape, close/backdrop; tests exist | App-owned API and tests; no new package | Existing token theming, CSS animation | Keep; test on small/short viewport |
| Anchored settings popovers | Existing `Popover` | Explicit non-modal dialog, focus behavior, Escape/outside dismissal; does not trap focus by intent | App-owned; existing tests | Existing token theming; CSS animation | Keep unless test proves a concrete interaction defect |
| Motion | Tailwind/tw-animate-css and easing CSS variables | Existing reduced-motion global override | One CSS system | No JS animation runtime | Keep; avoid extra motion dependencies |
| Icons | lucide-react | Icons hidden from AT where text/aria labels exist; IconButton requires `label` | Existing package and patterns | No new package | Keep |
| Color/theme | CSS custom properties / Tailwind semantic utilities | Contrast matrix and text-grade variants exist; re-test changed uses | Central token source | Dark/light themes already supported | Keep; avoid one-off mobile palette |
| New UI framework | MUI/Chakra/etc. | Could provide primitives but migration and behavior still require audit | New dependency, API/docs learning, duplicated abstraction | Bundle/visual system cost not measured | Reject absent identified gap |
| Radix primitive expansion | Add specific Radix package only if needed | Official primitives document keyboard/ARIA behavior; app has custom overlays already | New package and integration surface | Cost not measured | Conditional only; no blanket adoption |

## Governing principle
Choose the smallest existing abstraction that satisfies a verified acceptance criterion. Product-specific accessibility behavior (especially effective tap dispatch, focus management and persistent workspace state) must be tested in this application, not inferred from a library checklist.
