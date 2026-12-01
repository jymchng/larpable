import { describe, expect, it } from "vitest";
import { discoverModelIds, MODEL_IDS } from "../src/llm/settings";

describe("backend model discovery", () => {
  it("queries the backend model endpoint and exposes distinct syntactically valid IDs", async () => {
    const requests: string[] = [];
    const ids = await discoverModelIds(async (input) => {
      requests.push(String(input));
      return new Response(JSON.stringify({ data: [
        { id: "openrouter/free" },
        { id: "provider/model-v2" },
        { id: "provider/model-v2" },
        { id: "bad model id" },
        { id: "x".repeat(129) },
        null,
      ] }), { status: 200 });
    }, "/api/openrouter/");
    expect(requests).toEqual(["/api/openrouter/models"]);
    expect(ids).toEqual(["openrouter/free", "provider/model-v2"]);
  });

  it("falls back to the fixed set when the endpoint is unavailable or malformed", async () => {
    expect(await discoverModelIds(async () => new Response("", { status: 503 }))).toEqual(MODEL_IDS);
    expect(await discoverModelIds(async () => new Response("{}", { status: 200 }))).toEqual(MODEL_IDS);
    expect(await discoverModelIds(async () => { throw new Error("offline"); })).toEqual(MODEL_IDS);
  });
});
