/** Real-browser proof that MCP HTTP is executed in the dedicated worker, not window.fetch.
 * Run with `bun run acceptance:mcp-worker`; set LARPABLE_CHROMIUM to a Chromium binary if
 * the Playwright cache is unavailable. Uses a local fake MCP server, no external service.
 */
import { createServer as createHttpServer } from "node:http";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer as createViteServer } from "vite";

function chromiumPath(): string {
  const explicit = process.env.LARPABLE_CHROMIUM?.trim();
  if (explicit && existsSync(explicit)) return explicit;
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) throw new Error("Chromium unavailable; set LARPABLE_CHROMIUM");
  const revisions = readdirSync(cache).filter((name) => name.startsWith("chromium-")).sort().reverse();
  for (const revision of revisions) for (const layout of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
    const path = join(cache, revision, layout); if (existsSync(path)) return path;
  }
  throw new Error("No cached Chromium executable; set LARPABLE_CHROMIUM");
}

const methods: string[] = [];
const mcpServer = createHttpServer((request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "content-type, accept, mcp-session-id, mcp-protocol-version");
  response.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
  if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
  let body = ""; request.setEncoding("utf8"); request.on("data", (part: string) => { body += part; });
  request.on("end", () => {
    const rpc = JSON.parse(body) as { id?: number; method: string };
    methods.push(rpc.method);
    if (rpc.method === "notifications/initialized") { response.writeHead(202).end(); return; }
    const result = rpc.method === "initialize" ? { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } }
      : rpc.method === "tools/list" ? { tools: [{ name: "hello", description: "test tool", inputSchema: { type: "object", properties: {} } }] }
      : rpc.method === "tools/call" ? { content: [{ type: "text", text: "worker-called" }] } : {};
    response.setHeader("Content-Type", "application/json");
    if (rpc.method === "initialize") { response.setHeader("Mcp-Session-Id", "browser-test-session"); }
    response.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
});

let vite: Awaited<ReturnType<typeof createViteServer>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await new Promise<void>((resolve) => mcpServer.listen(0, "127.0.0.1", resolve));
  const mcpAddress = mcpServer.address(); if (!mcpAddress || typeof mcpAddress === "string") throw new Error("MCP test server failed to bind");
  vite = await createViteServer({ configFile: "vite.config.ts", server: { host: "127.0.0.1", port: 4177, strictPort: true } });
  await vite.listen();
  const viteAddress = vite.httpServer?.address(); if (!viteAddress || typeof viteAddress === "string") throw new Error("Vite failed to bind");
  browser = await chromium.launch({ executablePath: chromiumPath(), headless: true, args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${viteAddress.port}/`, { waitUntil: "domcontentloaded" });
  const result = await page.evaluate(async ({ mcpUrl }) => {
    let mainFetchCalls = 0;
    const mcpEndpoint = new URL(mcpUrl).origin;
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (String(input).startsWith(mcpEndpoint)) { mainFetchCalls += 1; throw new Error("MCP fetch ran on the main thread"); }
      return originalFetch(input, init);
    };
    const { McpClient } = await import("/src/agent/mcp/client.ts");
    const client = new McpClient();
    try {
      await client.connect(mcpUrl);
      const tools = await client.list() as { tools?: unknown[] };
      const call = await client.call("hello", {}) as { content?: Array<{ text?: string }> };
      return { mainFetchCalls, tools: tools.tools?.length ?? 0, text: call.content?.[0]?.text ?? "" };
    } finally { client.disconnect(); }
  }, { mcpUrl: `http://127.0.0.1:${mcpAddress.port}/mcp` });
  if (result.mainFetchCalls !== 0 || result.tools !== 1 || result.text !== "worker-called") throw new Error(`Worker isolation assertion failed: ${JSON.stringify(result)}`);
  if (!methods.includes("initialize") || !methods.includes("tools/list") || !methods.includes("tools/call")) throw new Error(`MCP server did not observe protocol methods: ${methods.join(", ")}`);
  console.log(`PASS: dedicated worker completed initialize/list/call; window.fetch calls=${result.mainFetchCalls}; methods=${methods.join(",")}`);
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error)); process.exitCode = 1;
} finally {
  await browser?.close(); await vite?.close(); await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
}
