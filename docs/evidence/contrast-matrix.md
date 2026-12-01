# Rendered contrast matrix

Generated 2026-12-01T04:34:06.417Z · app v0.5.0 · source 1d2f041

> The numbers in this report describe the working tree it was generated from. Older
> copies of this file, if any, describe older trees; compare the source revision before
> citing a row.

Method: tokens parsed from `src/ui/globals.css`; `oklch` converted through the CSS Color 4
path (oklch → oklab → linear sRGB → gamma sRGB); alpha sources composited over the pair's
real ground the way browsers composite CSS colors; WCAG 2.2 relative luminance; thresholds
4.5:1 for normal text, 3:1 for large text and non-text indicators. Every row is the pair
**as used**, including the tints and opacities the components put between them.

Verdict: 58 pass · 0 FAIL · 4 exempt (inactive controls, WCAG-exempt) · 6 exception (documented)

| Theme | Pair (as used) | Foreground | Ground | Ratio | Threshold | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| light | body text on the app ground | `oklch(0.21 0.018 260)` | `oklch(0.964 0.009 85)` | 15.96:1 | 4.5:1 | pass |
| light | body text on cards | `oklch(0.21 0.018 260)` | `oklch(0.993 0.004 85)` | 17.37:1 | 4.5:1 | pass |
| light | sheet/popover text on the overlay surface | `oklch(0.21 0.018 260)` | `oklch(0.993 0.004 85)` | 17.37:1 | 4.5:1 | pass |
| light | secondary text on secondary fills (chips, tool rows) | `oklch(0.26 0.018 260)` | `oklch(0.938 0.009 85)` | 12.95:1 | 4.5:1 | pass |
| light | muted text on the app ground (hints, the readiness detail) | `oklch(0.5 0.02 258)` | `oklch(0.964 0.009 85)` | 5.40:1 | 4.5:1 | pass |
| light | muted text on cards (composer hint, viewer note) | `oklch(0.5 0.02 258)` | `oklch(0.993 0.004 85)` | 5.88:1 | 4.5:1 | pass |
| light | muted text inside sheets and popovers | `oklch(0.5 0.02 258)` | `oklch(0.993 0.004 85)` | 5.88:1 | 4.5:1 | pass |
| light | active option text on the accent fill (palette selection) | `oklch(0.26 0.018 260)` | `oklch(0.93 0.011 85)` | 12.64:1 | 4.5:1 | pass |
| light | text on the primary action (send, CTA) | `oklch(0.985 0.003 85)` | `oklch(0.545 0.105 220)` | 4.55:1 | 4.5:1 | pass |
| light | text on the destructive fill | `oklch(0.985 0.003 85)` | `oklch(0.545 0.21 27)` | 5.29:1 | 4.5:1 | pass |
| light | success text over its toast tint (bg-success/20 over ground) | `oklch(0.465 0.13 156)` | `oklch(0.58 0.13 156) @ 20% over --background` | 4.58:1 | 4.5:1 | pass |
| light | warning text over its toast tint | `oklch(0.495 0.13 70)` | `oklch(0.645 0.13 70) @ 20% over --background` | 4.63:1 | 4.5:1 | pass |
| light | info text over its toast tint | `oklch(0.47 0.16 250)` | `oklch(0.53 0.16 250) @ 20% over --background` | 4.58:1 | 4.5:1 | pass |
| light | danger text over its toast tint | `oklch(0.48 0.21 27)` | `oklch(0.545 0.21 27) @ 20% over --background` | 4.52:1 | 4.5:1 | pass |
| light | success text over the badge tint (bg-success/15) | `oklch(0.465 0.13 156)` | `oklch(0.58 0.13 156) @ 15% over --background` | 4.87:1 | 4.5:1 | pass |
| light | warning text over the badge tint (bg-warning/15) | `oklch(0.495 0.13 70)` | `oklch(0.645 0.13 70) @ 15% over --background` | 4.88:1 | 4.5:1 | pass |
| light | error text over the strip tint (bg-destructive/10) | `oklch(0.48 0.21 27)` | `oklch(0.545 0.21 27) @ 10% over --background` | 5.35:1 | 4.5:1 | pass |
| light | error text straight on the ground (inline error lines) | `oklch(0.545 0.21 27)` | `oklch(0.964 0.009 85)` | 4.97:1 | 4.5:1 | pass |
| light | error text on cards (inspector error lines) | `oklch(0.545 0.21 27)` | `oklch(0.993 0.004 85)` | 5.41:1 | 4.5:1 | pass |
| light | sidebar text on the sidebar ground | `oklch(0.21 0.018 260)` | `oklch(0.978 0.007 85)` | 16.63:1 | 4.5:1 | pass |
| light | muted sidebar text on the sidebar ground | `oklch(0.5 0.02 258)` | `oklch(0.978 0.007 85)` | 5.63:1 | 4.5:1 | pass |
| light | display headline on the ground (≥24px bold: 3.0 applies) | `oklch(0.21 0.018 260)` | `oklch(0.964 0.009 85)` | 15.96:1 | 3.0:1 | pass |
| light | control boundary (border) on the ground | `oklch(0.88 0.012 80)` | `oklch(0.964 0.009 85)` | 1.29:1 | 3.0:1 | exception (documented) |
| light | control boundary on cards | `oklch(0.88 0.012 80)` | `oklch(0.993 0.004 85)` | 1.41:1 | 3.0:1 | exception (documented) |
| light | input boundary on cards | `oklch(0.88 0.012 80)` | `oklch(0.993 0.004 85)` | 1.41:1 | 3.0:1 | exception (documented) |
| light | focus ring against the ground | `oklch(0.545 0.105 220)` | `oklch(0.964 0.009 85)` | 4.28:1 | 3.0:1 | pass |
| light | primary against the ground (filled buttons, active indicators) | `oklch(0.545 0.105 220)` | `oklch(0.964 0.009 85)` | 4.28:1 | 3.0:1 | pass |
| light | success indicator against the ground (status dots) | `oklch(0.58 0.13 156)` | `oklch(0.964 0.009 85)` | 3.63:1 | 3.0:1 | pass |
| light | warning indicator against the ground | `oklch(0.645 0.13 70)` | `oklch(0.964 0.009 85)` | 3.05:1 | 3.0:1 | pass |
| light | info indicator against the ground | `oklch(0.53 0.16 250)` | `oklch(0.964 0.009 85)` | 4.73:1 | 3.0:1 | pass |
| light | destructive indicator against the ground | `oklch(0.545 0.21 27)` | `oklch(0.964 0.009 85)` | 4.97:1 | 3.0:1 | pass |
| light | sidebar focus ring on the sidebar ground | `oklch(0.545 0.105 220)` | `oklch(0.978 0.007 85)` | 4.46:1 | 3.0:1 | pass |
| light | disabled send control: foreground on primary at 50 % | `oklch(0.985 0.003 85)` | `oklch(0.545 0.105 220) @ 50% over --background` | 2.12:1 | 4.5:1 | exempt |
| light | disabled muted text at 50 % on the ground | `oklch(0.5 0.02 258) @ 50% over --background` | `oklch(0.964 0.009 85)` | 2.07:1 | 4.5:1 | exempt |
| dark | body text on the app ground | `oklch(0.955 0.004 250)` | `oklch(0.148 0.014 262)` | 17.31:1 | 4.5:1 | pass |
| dark | body text on cards | `oklch(0.955 0.004 250)` | `oklch(0.183 0.015 262)` | 16.42:1 | 4.5:1 | pass |
| dark | sheet/popover text on the overlay surface | `oklch(0.955 0.004 250)` | `oklch(0.2 0.016 262)` | 15.89:1 | 4.5:1 | pass |
| dark | secondary text on secondary fills (chips, tool rows) | `oklch(0.955 0.004 250)` | `oklch(0.245 0.017 262)` | 14.24:1 | 4.5:1 | pass |
| dark | muted text on the app ground (hints, the readiness detail) | `oklch(0.68 0.02 255)` | `oklch(0.148 0.014 262)` | 6.85:1 | 4.5:1 | pass |
| dark | muted text on cards (composer hint, viewer note) | `oklch(0.68 0.02 255)` | `oklch(0.183 0.015 262)` | 6.50:1 | 4.5:1 | pass |
| dark | muted text inside sheets and popovers | `oklch(0.68 0.02 255)` | `oklch(0.2 0.016 262)` | 6.29:1 | 4.5:1 | pass |
| dark | active option text on the accent fill (palette selection) | `oklch(0.955 0.004 250)` | `oklch(0.262 0.02 262)` | 13.56:1 | 4.5:1 | pass |
| dark | text on the primary action (send, CTA) | `oklch(0.148 0.014 262)` | `oklch(0.74 0.115 205)` | 8.93:1 | 4.5:1 | pass |
| dark | text on the destructive fill | `oklch(0.148 0.014 262)` | `oklch(0.66 0.19 25)` | 5.80:1 | 4.5:1 | pass |
| dark | success text over its toast tint (bg-success/20 over ground) | `oklch(0.72 0.15 158)` | `oklch(0.72 0.15 158) @ 20% over --background` | 6.18:1 | 4.5:1 | pass |
| dark | warning text over its toast tint | `oklch(0.8 0.14 75)` | `oklch(0.8 0.14 75) @ 20% over --background` | 7.20:1 | 4.5:1 | pass |
| dark | info text over its toast tint | `oklch(0.7 0.15 252)` | `oklch(0.7 0.15 252) @ 20% over --background` | 5.53:1 | 4.5:1 | pass |
| dark | danger text over its toast tint | `oklch(0.66 0.19 25)` | `oklch(0.66 0.19 25) @ 20% over --background` | 4.67:1 | 4.5:1 | pass |
| dark | success text over the badge tint (bg-success/15) | `oklch(0.72 0.15 158)` | `oklch(0.72 0.15 158) @ 15% over --background` | 6.84:1 | 4.5:1 | pass |
| dark | warning text over the badge tint (bg-warning/15) | `oklch(0.8 0.14 75)` | `oklch(0.8 0.14 75) @ 15% over --background` | 8.10:1 | 4.5:1 | pass |
| dark | error text over the strip tint (bg-destructive/10) | `oklch(0.66 0.19 25)` | `oklch(0.66 0.19 25) @ 10% over --background` | 5.33:1 | 4.5:1 | pass |
| dark | error text straight on the ground (inline error lines) | `oklch(0.66 0.19 25)` | `oklch(0.148 0.014 262)` | 5.80:1 | 4.5:1 | pass |
| dark | error text on cards (inspector error lines) | `oklch(0.66 0.19 25)` | `oklch(0.183 0.015 262)` | 5.50:1 | 4.5:1 | pass |
| dark | sidebar text on the sidebar ground | `oklch(0.955 0.004 250)` | `oklch(0.172 0.015 262)` | 16.73:1 | 4.5:1 | pass |
| dark | muted sidebar text on the sidebar ground | `oklch(0.68 0.02 255)` | `oklch(0.172 0.015 262)` | 6.62:1 | 4.5:1 | pass |
| dark | display headline on the ground (≥24px bold: 3.0 applies) | `oklch(0.955 0.004 250)` | `oklch(0.148 0.014 262)` | 17.31:1 | 3.0:1 | pass |
| dark | control boundary (border) on the ground | `oklch(1 0 0 / 9%) @ 9% over --background` | `oklch(0.148 0.014 262)` | 1.22:1 | 3.0:1 | exception (documented) |
| dark | control boundary on cards | `oklch(1 0 0 / 9%) @ 9% over --background` | `oklch(0.183 0.015 262)` | 1.16:1 | 3.0:1 | exception (documented) |
| dark | input boundary on cards | `oklch(1 0 0 / 13%) @ 13% over --background` | `oklch(0.183 0.015 262)` | 1.31:1 | 3.0:1 | exception (documented) |
| dark | focus ring against the ground | `oklch(0.74 0.115 205 / 60%) @ 60% over --background` | `oklch(0.148 0.014 262)` | 3.79:1 | 3.0:1 | pass |
| dark | primary against the ground (filled buttons, active indicators) | `oklch(0.74 0.115 205)` | `oklch(0.148 0.014 262)` | 8.93:1 | 3.0:1 | pass |
| dark | success indicator against the ground (status dots) | `oklch(0.72 0.15 158)` | `oklch(0.148 0.014 262)` | 8.48:1 | 3.0:1 | pass |
| dark | warning indicator against the ground | `oklch(0.8 0.14 75)` | `oklch(0.148 0.014 262)` | 10.36:1 | 3.0:1 | pass |
| dark | info indicator against the ground | `oklch(0.7 0.15 252)` | `oklch(0.148 0.014 262)` | 7.39:1 | 3.0:1 | pass |
| dark | destructive indicator against the ground | `oklch(0.66 0.19 25)` | `oklch(0.148 0.014 262)` | 5.80:1 | 3.0:1 | pass |
| dark | sidebar focus ring on the sidebar ground | `oklch(0.74 0.115 205 / 60%) @ 60% over --background` | `oklch(0.172 0.015 262)` | 3.66:1 | 3.0:1 | pass |
| dark | disabled send control: foreground on primary at 50 % | `oklch(0.148 0.014 262)` | `oklch(0.74 0.115 205) @ 50% over --background` | 2.96:1 | 4.5:1 | exempt |
| dark | disabled muted text at 50 % on the ground | `oklch(0.68 0.02 255) @ 50% over --background` | `oklch(0.148 0.014 262)` | 2.50:1 | 4.5:1 | exempt |

## Documented exceptions

- **light** control boundary (border) on the ground — measured 1.29:1 against 3.0:1. Rationale: The 1px hairline is decorative separation, not the component's identification: cards and toolbars are identified by their fill against the ground and their shadow, and every interactive control inside them is named, focusable, and separately measured. WCAG 1.4.11 applies to visual information *required to identify* a component or state; the focus ring (the state indicator) is measured separately and passes 3:1 in both themes.
- **light** control boundary on cards — measured 1.41:1 against 3.0:1. Rationale: Same rationale as the boundary row above: hairline separation over a near-identical card fill.
- **light** input boundary on cards — measured 1.41:1 against 3.0:1. Rationale: Input fields carry persistent visible labels (every field is labelled — see the a11y behavior report), so the box's identification does not rest on the 1px boundary. The focus state replaces the boundary with the ring, which passes 3:1.
- **dark** control boundary (border) on the ground — measured 1.22:1 against 3.0:1. Rationale: The 1px hairline is decorative separation, not the component's identification: cards and toolbars are identified by their fill against the ground and their shadow, and every interactive control inside them is named, focusable, and separately measured. WCAG 1.4.11 applies to visual information *required to identify* a component or state; the focus ring (the state indicator) is measured separately and passes 3:1 in both themes.
- **dark** control boundary on cards — measured 1.16:1 against 3.0:1. Rationale: Same rationale as the boundary row above: hairline separation over a near-identical card fill.
- **dark** input boundary on cards — measured 1.31:1 against 3.0:1. Rationale: Input fields carry persistent visible labels (every field is labelled — see the a11y behavior report), so the box's identification does not rest on the 1px boundary. The focus state replaces the boundary with the ring, which passes 3:1.

## Limitations

- This matrix is computed from the theme's tokens and the documented composites, not
  sampled from a live browser screenshot; the token values are exactly what the browser
  resolves (Tailwind v4 maps `bg-*`/`text-*` utilities straight onto these variables),
  but a component that hard-codes a color outside the tokens would be missed.
- Screen-reader behaviour, focus visibility and live-region announcements are separate
  evidence (`docs/evidence/a11y-behavior-report.md`); contrast alone is not conformance.
