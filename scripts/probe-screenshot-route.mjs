/**
 * Why `browser_screenshot` (PRD 07 P5) cannot be built inside the app — measured, not asserted.
 *
 * Three sessions recorded screenshot as "blocked: no rasterisation path from the app window". That is a
 * claim about the browser's capabilities, and like every such claim in this repo it deserved a
 * measurement rather than a repetition. This script performs it.
 *
 * ## The trap it documents
 *
 * The obvious "no library" recipe is: serialise the frame's DOM, wrap it in
 * `<svg><foreignObject>`, load it as a data-URL image, `drawImage` it onto a canvas. Chromium
 * **succeeds** at every step — `img.onload` fires, `drawImage` does not throw — and the canvas comes
 * out **completely blank**. A naive implementation would report success, return a black PNG, and the
 * tool would silently lie about what the page looks like. That is worse than having no tool.
 *
 * Exit 0 when the route is confirmed unusable (blank output); 1 if it starts producing a real image
 * (which would mean a screenshot IS implementable this way and this note is obsolete).
 */
import { chromium } from "playwright-core";

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.setContent('<body style="margin:0"><div id="host"></div></body>');

const result = await page.evaluate(async () => {
  const frame = document.createElement("iframe");
  frame.style.cssText = "width:200px;height:100px;border:0";
  // The app's real policy, minus nothing: same-origin is what the preview uses.
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  frame.srcdoc = `<body style="margin:0;background:#0088ff"><canvas id="cv" width="40" height="20"></canvas>
    <script>const c=document.getElementById("cv").getContext("2d");c.fillStyle="#ff0";c.fillRect(0,0,40,20);</script></body>`;
  document.getElementById("host").appendChild(frame);
  await new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  await new Promise((resolve) => setTimeout(resolve, 100));

  const out = {};

  // 1. Is there any direct API? (Checked first: if one existed, none of the above matters.)
  out.directElementCapture = typeof Element.prototype.captureStream === "function";
  out.getDisplayMedia = typeof navigator.mediaDevices?.getDisplayMedia === "function";
  out.paintWorklet = typeof CSS?.paintWorklet !== "undefined";

  // 2. The foreignObject recipe: does it load, and does it draw anything?
  const doc = frame.contentDocument;
  const html = new XMLSerializer().serializeToString(doc.documentElement);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><foreignObject width="200" height="100">${html}</foreignObject></svg>`;
  const img = new Image();
  const loaded = await new Promise((resolve) => {
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
  out.foreignObjectImageLoads = loaded;

  if (loaded) {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const context = canvas.getContext("2d");
    // Black base: "nothing drawn" is then unambiguous rather than transparent-looking-fine.
    context.fillStyle = "#000";
    context.fillRect(0, 0, 200, 100);
    context.drawImage(img, 0, 0);
    const data = context.getImageData(0, 0, 200, 100).data;
    let drawn = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index] !== 0 || data[index + 1] !== 0 || data[index + 2] !== 0) drawn += 1;
    }
    out.pixelsDrawn = drawn;
    out.totalPixels = data.length / 4;
  }

  // 3. A same-origin frame's own canvas IS readable — proving the blocker is rasterising the
  //    *composited page*, not reaching into the frame at all.
  const probe = doc.createElement("canvas");
  probe.width = 10;
  probe.height = 10;
  probe.getContext("2d").fillRect(0, 0, 10, 10);
  out.frameCanvasReadable = probe.toDataURL().startsWith("data:image/png");

  return out;
});

console.log(JSON.stringify(result, null, 2));

const blank = result.pixelsDrawn === 0;
console.log("");
if (result.directElementCapture || result.getDisplayMedia) {
  console.log("NOTE: a direct capture API is now present — revisit PRD 07 P5.");
}
console.log(
  blank
    ? "CONFIRMED: the foreignObject route loads and draws NOTHING (0 of " +
      String(result.totalPixels) +
      " pixels). A screenshot built this way would silently return a blank image."
    : "CHANGED: the route now draws " + String(result.pixelsDrawn) + " pixels — revisit PRD 07 P5.",
);
console.log(
  "Frame canvases are readable from the parent (" +
    String(result.frameCanvasReadable) +
    "), so the blocker is compositing, not same-origin access.",
);
await browser.close();
process.exit(blank ? 0 : 1);
