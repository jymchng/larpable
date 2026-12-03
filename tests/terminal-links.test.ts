import type { ILink } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";

import {
  createLocalUrlLinkProvider,
  createWorkspacePathLinkProvider,
  localUrlTarget,
  type LinkTerminalLike,
} from "../src/ui/terminal-links";

/** A fake terminal: `rows[i]` is buffer row i; `wrapped` marks rows that continue the previous one. */
function fakeTerminal(rows: string[], cols = 80, wrapped: number[] = []): LinkTerminalLike {
  return {
    cols,
    buffer: {
      active: {
        getLine(y) {
          const text = rows[y];
          if (text === undefined) return undefined;
          return {
            isWrapped: wrapped.includes(y),
            translateToString: (trimRight?: boolean) => (trimRight ? text.trimEnd() : text),
          };
        },
      },
    },
  };
}

function linksFor(terminal: LinkTerminalLike, line: number, onOpen = vi.fn()) {
  let result: ILink[] | undefined | "not called" = "not called";
  createLocalUrlLinkProvider(terminal, onOpen).provideLinks(line, (links) => {
    result = links;
  });
  return result as ILink[] | undefined | "not called";
}

describe("createLocalUrlLinkProvider", () => {
  it("returns 1-based inclusive ranges on the requested row", () => {
    const terminal = fakeTerminal(["$ npm run dev", "  Local:   http://localhost:5173/   "]);
    const links = linksFor(terminal, 2);
    expect(links).toHaveLength(1);
    const [link] = links as ILink[];
    expect(link?.text).toBe("http://localhost:5173/");
    expect(link?.range).toEqual({ start: { x: 12, y: 2 }, end: { x: 33, y: 2 } });
    expect(link?.decorations).toEqual({ underline: true, pointerCursor: true });
  });

  it("finds several URLs on one line and ignores external ones", () => {
    const terminal = fakeTerminal([
      "http://127.0.0.1:3000 https://example.com http://0.0.0.0:8080/api, http://[::1]:4000",
    ], 120);
    const links = linksFor(terminal, 1) as ILink[];
    expect(links.map((link) => link.text)).toEqual([
      "http://127.0.0.1:3000",
      "http://0.0.0.0:8080/api",
      "http://[::1]:4000",
    ]);
    expect(links.map((link) => [link.range.start.x, link.range.end.x])).toEqual([
      [1, 21],
      [43, 65],
      [68, 84],
    ]);
  });

  it("answers undefined for a line with only external URLs", () => {
    expect(linksFor(fakeTerminal(["see https://example.com/docs"]), 1)).toBeUndefined();
  });

  it("activate opens the target with port and path including the query", () => {
    const onOpen = vi.fn();
    const terminal = fakeTerminal(["open http://localhost:8080/dashboard?tab=users#top now"]);
    const [link] = linksFor(terminal, 1, onOpen) as ILink[];
    link?.activate({} as MouseEvent, link.text);
    expect(onOpen).toHaveBeenCalledWith({
      url: "http://localhost:8080/dashboard?tab=users#top",
      port: 8080,
      path: "/dashboard?tab=users#top",
    });
  });

  it("calls back with undefined when the line does not exist", () => {
    expect(linksFor(fakeTerminal(["http://localhost:3000"]), 5)).toBeUndefined();
  });

  it("joins wrapped rows so a URL split across them keeps its whole port", () => {
    // 20 columns: "server: http://localhost:3000/x" wraps after "server: http://local".
    const terminal = fakeTerminal(["server: http://local", "host:3000/x"], 20, [1]);
    for (const line of [1, 2]) {
      const links = linksFor(terminal, line) as ILink[];
      expect(links).toHaveLength(1);
      expect(links[0]?.text).toBe("http://localhost:3000/x");
      expect(links[0]?.range).toEqual({ start: { x: 9, y: 1 }, end: { x: 11, y: 2 } });
    }
  });
});

describe("localUrlTarget", () => {
  it("maps local hosts to port and path", () => {
    expect(localUrlTarget("http://localhost:3000")).toEqual({ port: 3000, path: "/" });
    expect(localUrlTarget("http://0.0.0.0:3000/a?b=1")).toEqual({ port: 3000, path: "/a?b=1" });
    expect(localUrlTarget("http://[::1]:5173/")).toEqual({ port: 5173, path: "/" });
    expect(localUrlTarget("http://127.0.0.2:9000/x#y")).toEqual({ port: 9000, path: "/x#y" });
    expect(localUrlTarget("http://localhost:80/")).toEqual({ port: 80, path: "/" });
  });

  it("rejects remote hosts, other schemes and garbage", () => {
    expect(localUrlTarget("https://example.com:3000/")).toBeNull();
    expect(localUrlTarget("ftp://localhost:21/")).toBeNull();
    expect(localUrlTarget("not a url")).toBeNull();
  });
});

describe("createWorkspacePathLinkProvider (PRD 08 §8)", () => {
  /** The same helpers as above, wired to the path provider. */
  function pathsFor(terminal: LinkTerminalLike, line: number, directories = new Set(["src", "docs"]), onOpen = vi.fn()) {
    let result: ILink[] | undefined | "not called" = "not called";
    createWorkspacePathLinkProvider(terminal, onOpen, directories).provideLinks(line, (links) => {
      result = links;
    });
    return { links: result as ILink[] | undefined | "not called", onOpen };
  }

  it("links a path with a 1-based inclusive range on the requested row", () => {
    const terminal = fakeTerminal(["wrote ./src/App.tsx"]);
    const { links } = pathsFor(terminal, 1);
    expect(links).toHaveLength(1);
    const [link] = links as ILink[];
    expect(link?.text).toBe("src/App.tsx");
    // "wrote " is 6 characters, so the token starts at cell 7.
    expect(link?.range.start).toEqual({ x: 7, y: 1 });
    expect(link?.decorations).toEqual({ underline: true, pointerCursor: true });
  });

  it("opens the workspace-relative path, not the token as printed", () => {
    // The Explorer needs a workspace path; `/workspace/docs/x.md` and `./docs/x.md` must both
    // arrive as `docs/x.md`.
    const terminal = fakeTerminal(["wrote /workspace/docs/x.md and ./docs/y.md"]);
    const { links, onOpen } = pathsFor(terminal, 1);
    expect((links as ILink[]).length).toBe(2);
    (links as ILink[])[0]!.activate({} as never, {} as never);
    (links as ILink[])[1]!.activate({} as never, {} as never);
    expect(onOpen.mock.calls.map((call) => call[0])).toEqual(["docs/x.md", "docs/y.md"]);
  });

  it("offers no links when there is nothing reliably identifiable", () => {
    // Plain prose, a URL and a host path must all stay plain text.
    const terminal = fakeTerminal(["see and/or http://localhost:3000/src/x.ts and /etc/passwd"]);
    expect(pathsFor(terminal, 1).links).toBeUndefined();
  });

  it("only answers for the row a wrapped link touches", () => {
    // A path split across two rows is one link, reported on both rows it covers.
    const terminal = fakeTerminal(["./src/components/Header.t", "sx"], 24, [1]);
    expect(pathsFor(terminal, 1).links).toBeDefined();
    expect(pathsFor(terminal, 2).links).toBeDefined();
  });

  it("does not report a link on a row it only passes through", () => {
    // Three wrapped rows: the path begins on row 2, so asking for row 1 must answer nothing. Without
    // the row filter the first row would claim a link whose range points at cells it does not own,
    // and clicking row 1 would open a file named from row 2's text.
    const terminal = fakeTerminal(["prefix", "  ./src/App.tsx", "suffix"], 24, [1, 2]);
    const { links } = pathsFor(terminal, 1);
    expect(links).toBeUndefined();
  });

  it("reports nothing for a row past the buffer", () => {
    const terminal = fakeTerminal(["x"]);
    expect(pathsFor(terminal, 9).links).toBeUndefined();
  });
});
