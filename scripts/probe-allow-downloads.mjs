// Measure, don't trust: does a sandboxed srcdoc frame with `allow-downloads` actually lose its
// downloads when the token is removed? And does its presence change anything a preview needs?
import { chromium } from "playwright-core";

const sandbox = process.argv[2];
const browser = await chromium.launch({
  executablePath: (await import("node:fs")).existsSync("/root/.cache/ms-playwright/chromium-1255/chrome-linux/chrome")
    ? "/root/.cache/ms-playwright/chromium-1255/chrome-linux/chrome" : undefined,
  args: ["--no-sandbox"],
});
const page = await browser.newPage();
await page.setContent("<body><div id=host></div></body>");
const result = await page.evaluate(async (sandbox) => {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", sandbox);
  // A download triggered inside the frame: a blob URL assigned to an <a download>.
  frame.srcdoc = `<script>
    window.__dl = async () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob(["hello"], {type: "text/plain"}));
      a.download = "probe.txt";
      document.body.appendChild(a);
      a.click();
      return true;
    };
  <\/script><body>ready</body>`;
  document.getElementById("host").appendChild(frame);
  await new Promise((r) => frame.addEventListener("load", r, { once: true }));
  return { hasFn: typeof frame.contentWindow.__dl === "function" };
}, sandbox);

// Try to observe a download event from the top-level page.
const downloads = [];
page.on("download", (d) => downloads.push(d.suggestedFilename()));
try {
  await page.evaluate(() => document.querySelector("iframe").contentWindow.__dl());
} catch (error) {
  result.triggerError = String(error).slice(0, 120);
}
await new Promise((r) => setTimeout(r, 700));
result.downloads = downloads;
console.log(JSON.stringify({ sandbox, ...result }, null, 2));
await browser.close();
