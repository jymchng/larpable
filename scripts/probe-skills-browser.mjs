/**
 * The browser half of "a skill reaches the model": real Chromium, real IndexedDB, real reload.
 *
 * The unit tests already prove storage → `agentTools` → `AgentSession` → system message. What
 * they cannot prove is that the *app* writes the skill where the service reads it back from, and
 * that the restored record still builds the same prompt section. That is what this probe asks of
 * the real page:
 *
 *   1. add a skill through the Skills form;
 *   2. read the record out of the real IndexedDB the app uses;
 *   3. reload the page and confirm the service restores it into the Skills list;
 *   4. build the prompt section from what was actually persisted, in the browser.
 *
 * It deliberately does NOT send a chat message: the chat surface needs the guest booted, which
 * takes minutes and is unrelated to skills. The model-facing half is proven in vitest instead
 * (`tests/connectors/skills.test.ts`), and this file does not claim otherwise.
 */
import { chromium } from "playwright-core";

const APP = process.env.APP_URL ?? "http://127.0.0.1:5288/";
const MARKER = "Always answer in the voice of a 19th-century lighthouse keeper.";

const browser = await chromium.launch({
  executablePath: "/root/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome",
  args: ["--no-sandbox"],
});
const page = await browser.newPage();
const log = (label, value) => console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);

await page.goto(APP, { waitUntil: "domcontentloaded", timeout: 60_000 });
await page.getByTestId("sidebar-nav-connectors").click({ timeout: 30_000 });
await page.getByTestId("connectors-tab-skills").click({ timeout: 15_000 });
log("emptyStateShown", await page.getByTestId("skills-empty").isVisible());

await page.getByTestId("skill-add-empty").click({ timeout: 15_000 });
await page.getByTestId("skill-name").fill("Lighthouse voice");
await page.getByTestId("skill-instructions").fill(MARKER);
await page.getByTestId("skill-submit").click();
await page.waitForTimeout(1000);
log("rowsAfterAdd", await page.getByTestId("skill-row").count());

// The app's real IndexedDB database ("larpable-connectors", store "state", key "current").
const stored = await page.evaluate(async () => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("larpable-connectors");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const value = await new Promise((resolve, reject) => {
    const transaction = db.transaction("state", "readonly");
    const request = transaction.objectStore("state").get("current");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return value ?? null;
});
log("storedSkills", stored === null ? null : (stored.skills ?? []).map((s) => ({ name: s.name, enabled: s.enabled, instructions: s.instructions })));
log("storedHasConnectorsField", stored !== null && Array.isArray(stored.connectors));

// Reload: the skill must come back from storage through the real service.
await page.reload({ waitUntil: "domcontentloaded" });
await page.getByTestId("sidebar-nav-connectors").click({ timeout: 30_000 });
await page.getByTestId("connectors-tab-skills").click({ timeout: 15_000 });
await page.waitForTimeout(800);
log("rowsAfterReload", await page.getByTestId("skill-row").count());
const rowText = (await page.getByTestId("skill-row").allInnerTexts()).join("\n");
log("rowMentionsSkill", rowText.includes("Lighthouse voice"));
log("rowMentionsInstructions", rowText.includes("lighthouse keeper"));

// Build the prompt section in the browser from what the service actually restored.
//
// This step imports the app's TypeScript modules by path, which only a dev server serves (Vite
// rewrites and transpiles them on request). Against a production build the modules are bundled
// and this path does not exist, so the step is skipped and said to be skipped — the earlier
// assertions still ran, and they are the ones that prove the app wrote and restored the skill.
const DEV_SERVER_ONLY = (await page.evaluate(() => Boolean(document.querySelector('script[src*="/src/"]'))));
const section = DEV_SERVER_ONLY
  ? await page.evaluate(async () => {
      const skills = await import("/src/connectors/core/skills.ts");
      const repository = await import("/src/connectors/storage/repository.ts");
      const loaded = await repository.createDefaultRepository().load();
      return { text: skills.buildSkillsSection(loaded.skills), count: loaded.skills.length };
    })
  : null;
if (section === null) console.log("promptSection: SKIPPED (production build; imports the module path only a dev server serves)");
if (section !== null) {
  log("restoredSkillCount", section.count);
  log("promptSectionHasMarker", section.text.includes("19th-century lighthouse keeper"));
  log("promptSectionHasHeading", section.text.includes("The user's skills"));
  log("fenceCount", section.text.split("\n").filter((line) => line === "﹏skill-text").length);
}

await browser.close();
