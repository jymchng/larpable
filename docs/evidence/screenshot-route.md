# `browser_screenshot` (PRD 07 P5): why it cannot be built in the app window

Three sessions recorded screenshot as "blocked: no rasterisation path from the app window". That is a
claim about the browser's capabilities, and in this repository such claims have a bad history — the
`pid` comment and the `allow-downloads` rationale were both assertions nobody had checked. So it was
measured.

**`scripts/probe-screenshot-route.mjs`** — real Chromium, a real sandboxed iframe using the app's own
policy (`allow-scripts allow-same-origin`), a canvas inside the frame so a lost canvas is detectable.

## Result

```json
{
  "directElementCapture": false,
  "getDisplayMedia": false,
  "paintWorklet": false,
  "foreignObjectImageLoads": true,
  "pixelsDrawn": 0,
  "totalPixels": 20000,
  "frameCanvasReadable": true
}

CONFIRMED: the foreignObject route loads and draws NOTHING (0 of 20000 pixels). A screenshot built this
way would silently return a blank image.
Frame canvases are readable from the parent (true), so the blocker is compositing, not same-origin access.
```

## The trap this documents

The obvious "no library needed" recipe is: serialise the frame's DOM, wrap it in
`<svg><foreignObject>`, load that as a data-URL image, `drawImage` it onto a canvas. Chromium
**succeeds at every step** — `onload` fires, `drawImage` does not throw — and the canvas is **entirely
blank**. Against a black base layer, all 20,000 pixels were untouched.

A naive implementation would therefore report success and hand back a blank PNG. That is worse than
having no tool at all: a model told "here is the page" would describe a picture that does not exist.
This is the same failure mode as the vacuous probe that reported PASS on a blank page — success
reported for a measurement that measured nothing.

## Why the other routes are out

| Route | Status |
|---|---|
| `Element.prototype.captureStream` | absent in Chromium |
| `navigator.mediaDevices.getDisplayMedia` | absent here; and it needs a user gesture and a surface picker, which is not a tool call |
| `CSS.paintWorklet` | absent |
| Re-rendering (`html2canvas`, `dom-to-image`) | produces a *plausible but wrong* image — it re-parses styles rather than reading the compositor, so canvas/WebGL/cross-origin content is lost silently |
| A headless Chromium on the host | there is no host; the app *is* the browser |

## The conclusion

Chromium exposes no API that rasterises an arbitrary cross-document iframe into an image without
either the compositor's own screenshot channel (unreachable from a page) or re-rendering (untrustworthy).

The one route that would genuinely work is **capturing server-side** — a real browser on a machine we
control, fed the preview's own served bytes. That is the same "separate preview origin" work already
deferred in PRD 07 P7 for security reasons, so screenshot and that item should be done together, not as
two independent slices.

Until then the tool is refused with a reason rather than faked, and `docs/prd-queue-status.md` records
07 P5 as "everything but screenshot".

Re-run: `./.tooling/node/bin/node scripts/probe-screenshot-route.mjs` (exit 0 = still unusable,
exit 1 = the route started working and this note is obsolete).
