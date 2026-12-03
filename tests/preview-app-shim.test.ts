/**
 * The proxied-app path must carry the capture shim too (PRD 07 §18.5).
 *
 * This path exists for a *running* server — a Vite dev server, Next, Express — which is precisely
 * where a user hits a console error and asks the agent to read it. Capture was injected only in
 * `port-route.ts`, so this path reported nothing at all, and "nothing" is the failure that hides
 * itself: the tool answers, it just answers empty.
 */

import { describe, expect, it } from "vitest";

import { serveAppRequest } from "../src/preview/app-preview";
import { CAPTURE_SHIM_PATH } from "../src/gateway/html-inject";

function transport(files: Record<string, { body: string; type?: string }>) {
  return {
    fetch: async (path: string) => {
      const file = files[path];
      // Explicit `Record<string, string>` on both branches: a bare `{}` infers an index signature
      // of `undefined`, which does not satisfy the transport's declared shape.
      if (file === undefined) {
        return { status: 404, headers: {} as Record<string, string>, body: new TextEncoder().encode("nope") };
      }
      const headers: Record<string, string> = { "content-type": file.type ?? "text/html; charset=utf-8" };
      return { status: 200, headers, body: new TextEncoder().encode(file.body) };
    },
  };
}

const options = (files: Record<string, { body: string; type?: string }>) => ({
  buildId: "s-1",
  port: 3000,
  transport: transport(files),
});

const decoder = new TextDecoder();

describe("serveAppRequest: the capture shim", () => {
  it("injects the shim into a proxied document", async () => {
    const answer = await serveAppRequest(
      { path: "/" },
      options({ "/": { body: "<!doctype html><html><head></head><body></body></html>" } }),
    );
    expect(decoder.decode(answer.body)).toContain("data-larpable-capture");
  });

  it("points the shim inside the preview prefix, not at the host origin", async () => {
    // The tag is injected before rebasing, so its absolute `src` is moved under the prefix. If it
    // stayed at the root, the frame would ask the app's own origin for a file the proxied app does
    // not serve.
    const answer = await serveAppRequest(
      { path: "/" },
      options({ "/": { body: "<!doctype html><html><head></head><body></body></html>" } }),
    );
    const html = decoder.decode(answer.body);
    const tag = html.match(/<script[^>]*data-larpable-capture[^>]*>/)?.[0] ?? "";
    expect(tag).toContain(CAPTURE_SHIM_PATH);
    expect(tag).toContain("/__preview__/s-1/");
  });

  it("leaves a stylesheet alone", async () => {
    const answer = await serveAppRequest(
      { path: "/style.css" },
      options({ "/style.css": { body: "body{color:red}", type: "text/css" } }),
    );
    expect(decoder.decode(answer.body)).not.toContain("data-larpable-capture");
  });

  it("leaves a module alone, so the module graph still resolves", async () => {
    // A script tag spliced into JavaScript is a syntax error, and this path exists to keep a dev
    // server's module graph intact. The assertion is that the body is *unchanged apart from
    // rebasing*, which catches an injection that rebases the tag into a different-looking string.
    const answer = await serveAppRequest(
      { path: "/main.js" },
      options({ "/main.js": { body: 'import x from "/x.js";', type: "text/javascript" } }),
    );
    const js = decoder.decode(answer.body);
    expect(js).not.toContain("data-larpable-capture");
    expect(js).not.toContain("<script");
    // Rebasing still happened, so "unchanged" is not the same as "untouched by this function".
    expect(js).toContain("/__preview__/s-1/x.js");
  });

  it("still rebases the document's own URLs", async () => {
    const answer = await serveAppRequest(
      { path: "/" },
      options({ "/": { body: '<!doctype html><html><head><link href="/a.css"></head></html>' } }),
    );
    expect(decoder.decode(answer.body)).toContain("/__preview__/s-1/a.css");
  });

  it("sends no body on a HEAD", async () => {
    const answer = await serveAppRequest(
      { path: "/", method: "HEAD" },
      options({ "/": { body: "<!doctype html><html></html>" } }),
    );
    expect(answer.body.byteLength).toBe(0);
  });
});
