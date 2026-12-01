# Scope limitations and inaccessible surfaces

## Work status and audit-only boundary

This workflow is **not audit-only** (implementation may follow approval), but this planning phase itself made no application-code changes and executed no new viewport or interaction tests. The plan is not approval to implement; it proposes a sequenced scope for the approval gate. If work is later run in audit-only mode, allowed deliverables are evidence, analysis, test plans and documentation only: do not modify product code, styles, dependencies, configuration or generated application assets. Audit-only mode cannot satisfy code-fix acceptance criteria and must report them as recommendations/unresolved.

## Evidence limitations carried forward

- Live interrogation exercised Home only at unknown viewport. Other surfaces and workflows were inventoried from source, not runtime verified.
- Requested viewport matrix has not been run on current revision. Historical workspace evidence (390×844 and 844×390) is old and has a 36px painted / 44px claimed effective-target discrepancy; it does not prove current hit dispatch.
- No keyboard-only, assistive-technology, screen-reader, mobile virtual-keyboard, safe-area device, touch-boundary, dialog focus or orientation test completed in the earlier run.
- No project creation/deletion, credential entry, Linux guest boot/shutdown, build, or live preview session was exercised. Do not infer success from source inventory or successful production bundling.
- Baseline is 1,536 tests passed, 8 skipped; build succeeded; typecheck had pre-existing `src/ui/stage-switcher.tsx` missing `files`/`terminal` mappings. Guest integration files were skipped by default. Existing bundle-size warnings are documented in baseline results.

## Inaccessible / environment-dependent surfaces

The planning run has no authenticated route or user account. Project data is browser-local and no user-specific dataset was provided. Guest boot, browser device-specific virtual keyboards/safe areas, real touch hardware, provider/network-backed generation, build execution and sandboxed preview require a functioning browser/device/runtime and suitable configuration. Do not enter real provider credentials during QA. Test with disposable local data and mock/demo integrations wherever possible.

If a runner cannot reach a route/state, record the exact blocker (e.g. app server lifecycle limit, unavailable guest/runtime, missing provider setup, browser/device limitation), attempt source-level or unit-level verification only where meaningful, and label the result **inaccessible/unverified**. Do not mark the acceptance criterion passed. The standalone orphan preview URL should be tested separately from the main app if the service-worker-controlled session cannot be established.

## In-scope boundaries

All app surfaces and overlays are within scope for responsive verification; product-code changes are limited to reproducible issues plus the confirmed stage-map type defect. Preserve security sandboxing, local persistence, provider secrecy, all existing functions, and desktop quality. No new dependencies, route overhaul, navigation destination, mobile-specific theme, or broad redesign is planned without fresh evidence and approval.