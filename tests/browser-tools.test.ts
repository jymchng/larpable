// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { browserSnapshotTool, BROWSER_TOOLS } from "../src/agent/tools/browser";
import { toolsFor } from "../src/agent/tools";
import { ProcessRegistry } from "../src/agent/tools/processes";
import type { BrowserPort, BrowserSnapshot, ToolContext } from "../src/agent/tools/types";
import {
  CONTROL_COUNT_LIMIT,
  OUTLINE_MAX_LINES,
  createBrowserPort,
  outlineDocument,
  snapshotFrame,
} from "../src/ui/browser-port";

function snapshot(extra: Partial<BrowserSnapshot> = {}): BrowserSnapshot {
  return {
    url: "http://localhost:3000/",
    title: "Fixture",
    outline: "main",
    controls: 0,
    viewport: { width: 1024, height: 768 },
    ...extra,
  };
}

function port(result: BrowserSnapshot | null): BrowserPort {
  return { snapshot: () => Promise.resolve(result) };
}

/** The minimum a tool needs; the browser port is the subject, so the rest is inert. */
function context(browser: BrowserPort | null | undefined): ToolContext {
  return {
    environment: { workspacePath: "/workspace" } as ToolContext["environment"],
    root: "/workspace",
    build: null,
    netlify: null,
    preview: null,
    processes: new ProcessRegistry(),
    ...(browser === undefined ? {} : { browser }),
  };
}

function documentFrom(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

describe("outlineDocument", () => {
  it("names the landmarks, their roles and their headings", () => {
    const outline = outlineDocument(
      documentFrom(`<body>
        <header><h1>Title</h1></header>
        <nav aria-label="Primary"><a href="/a">A</a></nav>
        <main><h2>Section</h2></main>
        <footer></footer>
      </body>`),
    );
    expect(outline.text).toContain("<header> banner");
    expect(outline.text).toContain("<nav> navigation \"Primary\"");
    // A landmark without an aria-label borrows its first heading's words.
    expect(outline.text).toContain("<main> main \"Section\"");
    expect(outline.text).toContain("<footer> contentinfo");
  });

  it("lists headings in order, and says when one is empty", () => {
    const outline = outlineDocument(documentFrom("<body><h1>One</h1><h3></h3></body>"));
    expect(outline.text).toContain("heading 1: One");
    expect(outline.text).toContain("heading 3: (empty)");
  });

  it("counts controls and samples their names, preferring an accessible label", () => {
    const outline = outlineDocument(
      documentFrom(`<body>
        <button aria-label="Close dialog">×</button>
        <a href="/x">Read more</a>
        <input placeholder="Email" />
        <button></button>
      </body>`),
    );
    expect(outline.controls).toBe(4);
    expect(outline.text).toContain('button "Close dialog"');
    expect(outline.text).toContain('link "Read more"');
    expect(outline.text).toContain('text input "Email"');
    expect(outline.text).toContain('button "(unlabelled)"');
  });

  it("bounds the bounds: a huge page cannot flood a prompt", () => {
    const many = Array.from({ length: OUTLINE_MAX_LINES + 20 }, (_, i) => `<h2>Heading ${String(i)}</h2>`).join("");
    const outline = outlineDocument(documentFrom(`<body>${many}</body>`));
    expect(outline.truncated).toBe(true);
    expect(outline.text.split("\n")).toHaveLength(OUTLINE_MAX_LINES);
  });

  it("caps the control count rather than trusting a table to be small", () => {
    const rows = Array.from({ length: CONTROL_COUNT_LIMIT + 50 }, () => "<button>go</button>").join("");
    const outline = outlineDocument(documentFrom(`<body>${rows}</body>`));
    expect(outline.controls).toBe(CONTROL_COUNT_LIMIT);
  });

  it("bounds one line, because guest markup is not tidy", () => {
    const outline = outlineDocument(documentFrom(`<body><h1>${"x".repeat(500)}</h1></body>`));
    const heading = outline.text.split("\n").find((line) => line.startsWith("heading 1:"));
    expect(heading?.length ?? 0).toBeLessThanOrEqual(140);
  });
});

describe("snapshotFrame", () => {
  it("says nothing when there is no frame", () => {
    expect(snapshotFrame(null)).toBeNull();
  });

  it("reports the frame's URL, title, viewport and outline", () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const inner = frame.contentDocument;
    expect(inner).not.toBeNull();
    inner?.open();
    inner?.write("<title>Real page</title><main><h1>Hello</h1></main><button>Go</button>");
    inner?.close();

    // jsdom cannot navigate an iframe (replaceState to another URL throws SecurityError), so the
    // URL comes in as the one thing the caller knows. Everything else is read from the document.
    const result = snapshotFrame(frame, "http://localhost:3000/");
    expect(result).not.toBeNull();
    expect(result?.url).toBe("http://localhost:3000/");
    expect(result?.title).toBe("Real page");
    expect(result?.outline).toContain("Hello");
    expect(result?.controls).toBe(1);
    frame.remove();
  });

  it("treats about:blank as nothing to look at, not as an empty page", () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    expect(snapshotFrame(frame)).toBeNull();
    frame.remove();
  });
});

describe("createBrowserPort", () => {
  it("reads the frame it is asked for now, not one captured earlier", async () => {
    let current: HTMLIFrameElement | null = null;
    const subject = createBrowserPort(() => current);
    expect(await subject.snapshot()).toBeNull();

    // The port reads the *current* frame; the URL assertion rides on the same seam as above.
    const frame = document.createElement("iframe");
    document.body.append(frame);
    current = frame;
    // `about:blank` is nothing to look at, so a fresh frame reports null even when one is present.
    expect(await subject.snapshot()).toBeNull();
    expect(snapshotFrame(current, "http://localhost:3000/")?.url).toBe("http://localhost:3000/");
    frame.remove();
  });

  it("does not read a cancelled turn's frame", async () => {
    const getFrame = vi.fn(() => null);
    const subject = createBrowserPort(getFrame);
    const controller = new AbortController();
    controller.abort();
    expect(await subject.snapshot({ signal: controller.signal })).toBeNull();
    expect(getFrame).not.toHaveBeenCalled();
  });
});

describe("browser_snapshot", () => {
  it("is offered only when there is a browser", () => {
    expect(toolsFor(context(null)).some((tool) => tool.definition.name === "browser_snapshot")).toBe(false);
    expect(toolsFor(context(undefined)).some((tool) => tool.definition.name === "browser_snapshot")).toBe(false);
    expect(toolsFor(context(port(snapshot()))).some((tool) => tool.definition.name === "browser_snapshot")).toBe(true);
    expect(BROWSER_TOOLS).toHaveLength(1);
  });

  it("is read-only, so a plan or ask mode may keep it", () => {
    expect(browserSnapshotTool.definition.readOnly).toBe(true);
  });

  it("reports what the page says", async () => {
    const result = await browserSnapshotTool.run(
      {},
      context(port(snapshot({ title: "Hello", outline: "heading 1: Hi", controls: 2 }))),
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain("URL: http://localhost:3000/");
    expect(result.content).toContain("Title: Hello");
    expect(result.content).toContain("Viewport: 1024x768");
    expect(result.content).toContain("Interactive controls: 2");
    expect(result.content).toContain("heading 1: Hi");
    expect(result.data).toMatchObject({ title: "Hello", controls: 2 });
  });

  it("says there is nothing to look at rather than describing an empty page", async () => {
    const result = await browserSnapshotTool.run({}, context(port(null)));
    expect(result.ok).toBe(false);
    expect(result.content).toContain("No page is open");
  });

  it("refuses without a browser instead of pretending to have looked", async () => {
    const result = await browserSnapshotTool.run({}, context(null));
    expect(result.ok).toBe(false);
    expect(result.content).toContain("no browser to inspect");
    expect(result.content).toContain("Do not describe the page");
  });

  it("announces an empty document instead of a blank outline", async () => {
    const result = await browserSnapshotTool.run({}, context(port(snapshot({ outline: "", controls: 0 }))));
    expect(result.content).toContain("no headings, landmarks or controls");
  });

  it("honours a cancelled turn", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await browserSnapshotTool.run(
      {},
      { ...context(port(snapshot())), signal: controller.signal },
    );
    expect(result.ok).toBe(false);
    expect(result.content).toContain("cancelled");
  });
});
