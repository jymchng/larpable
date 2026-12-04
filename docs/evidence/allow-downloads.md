# `allow-downloads`: is the omission load-bearing? (measured 7d321d4)

`src/preview/sandbox.ts` omits `allow-downloads` from the preview iframe with a written rationale.
A comment explaining an absence is not evidence of the absence — this repository has already been burned
once by exactly that (a comment claiming the backend "does not report a pid" when it did). So the claim
was re-measured rather than re-read.

## The question

Two separate claims hide in one comment, and only one of them is testable by reading:

1. Omitting the token **prevents downloads** from a previewed site.
2. Nothing a preview *needs* depends on the token (i.e. the refusal costs nothing).

## Method

`scripts/probe-allow-downloads.mjs` — real Chromium (playwright-core, cached `chromium-1255`), a real
`<iframe sandbox>` in a real top-level page. The frame's script creates a Blob, assigns it to an
`<a download>` and clicks it. The top-level page listens for Playwright's `download` event. Run once
with the token and once without; only the sandbox string differs.

## Result

```
=== sandbox: allow-scripts allow-forms allow-same-origin ===
{
  "sandbox": "allow-scripts allow-forms allow-same-origin",
  "hasFn": true,
  "downloads": []
}
=== sandbox: allow-scripts allow-forms allow-same-origin allow-downloads ===
{
  "sandbox": "allow-scripts allow-forms allow-same-origin allow-downloads",
  "hasFn": true,
  "downloads": [
    "probe.txt"
  ]
}
```

## What this establishes

- **Claim 1 holds, and is not merely theoretical: the download is dropped silently.** Note *silently* —
  `downloads` is empty rather than the click throwing. A previewed site cannot even tell it was blocked.
  That is the desired behaviour for guest code, and it is exactly why the token must not be added
  casually: adding it is a one-word change with no visible signal that it opened a channel.
- **Claim 2 also holds.** `hasFn: true` in both runs: the frame's scripts execute identically either way.
  `allow-downloads` gates downloads and nothing else a preview uses, so the refusal costs no feature.
- Nothing in the codebase requires it. A grep for `allow-downloads`/`allowDownloads` across `src/`
  finds only the refusals and their documentation in `src/preview/sandbox.ts`,
  `src/ui/preview-frame.tsx`, `docs/preview.md` and `docs/security.md`. There is no
  `adjustable-iframe-sandbox`-style feature that would break without it.

## Decision

**The refusal stands, verified rather than inherited.** PRD 07 P6 lists "downloads through the gateway"
as outstanding work; that is a *gateway* concern (`content-disposition` handling), and it needs a
deliberate product decision about whether a previewed site may save files to the user's disk — which is
a question for the user, not for this probe. The token stays out until that decision is made, and this
file is the evidence a later reader needs to judge it instead of trusting a comment.

Re-run: `./.tooling/node/bin/node scripts/probe-allow-downloads.mjs "<sandbox string>"`
