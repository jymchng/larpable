// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import type { PortResolution } from "../src/ports/access";
import { beginBrowserTabs, browserTabsReducer, currentSession } from "../src/ui/browser-tabs";
import type { WorkspacePort } from "../src/ports/registry";
import {
  guestBuildId,
  guestPreviewState,
  splitGuestPath,
  usePortBrowser,
  viewAfterResolution,
  type GuestView,
  type PortBrowserControl,
} from "../src/ui/port-browser";
import { PreviewPane } from "../src/ui/preview-pane";
import type { PortGatewayState } from "../src/ui/use-workspace-ports";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listed: WorkspacePort = { id: "w:3000", workspaceId: "w", port: 3000, protocol: "http", status: "ready", detectedAt: 0 };
const open: PortResolution = { kind: "open", port: listed };
const closed: PortResolution = { kind: "closed", port: 3999, listed: null };
const ready: PortGatewayState = { kind: "ready" };

describe("splitGuestPath", () => {
  it("keeps the query for the gateway and the fragment for the browser", () => {
    expect(splitGuestPath("/page?q=1#frag")).toEqual({ path: "/page", search: "?q=1", hash: "#frag" });
    expect(splitGuestPath("")).toEqual({ path: "/", search: "", hash: "" });
    expect(splitGuestPath("/a/b/?x=1&y=2")).toEqual({ path: "/a/b", search: "?x=1&y=2", hash: "" });
    expect(splitGuestPath("/#top")).toEqual({ path: "/", search: "", hash: "#top" });
  });
});

describe("viewAfterResolution", () => {
  it("opens a listed port", () => {
    expect(viewAfterResolution(3000, "/", open, ready, 7)).toEqual({ kind: "open", port: 3000, path: "/", nonce: 7 });
  });

  it("says nothing listens on a closed port, in the PRD's words", () => {
    expect(viewAfterResolution(3999, "/", closed, ready, 1)).toMatchObject({
      kind: "unreachable",
      title: "Unable to connect to localhost:3999",
      detail: "No service is currently listening on port 3999 in this workspace.",
    });
  });

  it("names a failed or missing gateway instead of opening a page that cannot load", () => {
    expect(viewAfterResolution(3000, "/", open, { kind: "failed", message: "no worker" }, 1)).toMatchObject({
      kind: "unreachable",
      detail: "no worker",
    });
    expect(viewAfterResolution(3000, "/", open, { kind: "idle" }, 1)).toMatchObject({ kind: "unreachable" });
  });

  it("opens while the gateway is still installing (its listener is attached first)", () => {
    expect(viewAfterResolution(3000, "/", open, { kind: "installing" }, 1).kind).toBe("open");
  });
});

describe("guestPreviewState", () => {
  it("maps an open port onto the port route, with the user's address", () => {
    expect(guestPreviewState({ kind: "open", port: 3000, path: "/", nonce: 1 })).toEqual({
      kind: "ready",
      buildId: "port-3000",
      title: "localhost:3000",
      forwarded: { port: 3000 },
    });
    expect(guestBuildId(8080)).toBe("port-8080");
  });

  it("maps connecting and unreachable onto pane states that carry the address", () => {
    expect(guestPreviewState({ kind: "connecting", port: 3000, path: "/a?b=1" })).toEqual({
      kind: "connecting",
      address: "localhost:3000/a?b=1",
    });
    expect(
      guestPreviewState({ kind: "unreachable", port: 3999, path: "/", title: "T", detail: "D" }),
    ).toEqual({ kind: "error", status: null, title: "T", message: "D", address: "localhost:3999/" });
  });
});

/** A browser whose one tab shows `view`, built with the tab model's own operations. */
function browserShowing(view: GuestView): PortBrowserControl {
  let tabs = beginBrowserTabs("w");
  const tabId = currentSession(tabs).activeTabId;
  tabs = browserTabsReducer(tabs, {
    type: "showPort",
    tabId,
    port: view.port,
    path: view.path,
    view: { kind: "connecting", port: view.port, path: view.path },
  });
  tabs = browserTabsReducer(tabs, { type: "guest", tabId, view });
  return {
    view,
    session: currentSession(tabs),
    tabs,
    open: () => Promise.resolve(view),
    openInTab: () => Promise.resolve(view),
    close: () => undefined,
    stop: () => undefined,
    dispatch: () => undefined,
  };
}

describe("PreviewPane with a guest view", () => {
  const idle = { kind: "idle" } as const;

  it("points the frame at the gateway route and shows localhost in the bar", () => {
    const html = renderToStaticMarkup(
      <PreviewPane
        phase={idle}
        onRefresh={() => undefined}
        available
        browser={browserShowing({ kind: "open", port: 3000, path: "/", nonce: 1 })}
      />,
    );
    expect(html).toContain('data-build-id="port-3000"');
    expect(html).toContain('src="/__preview__/port-3000/"');
    expect(html).toContain('value="localhost:3000/"');
  });

  it("shows the unable-to-connect error in the pane, never a frame", () => {
    const html = renderToStaticMarkup(
      <PreviewPane
        phase={idle}
        onRefresh={() => undefined}
        available
        browser={browserShowing({
          kind: "unreachable",
          port: 3999,
          path: "/",
          title: "Unable to connect to localhost:3999",
          detail: "No service is currently listening on port 3999 in this workspace.",
        })}
      />,
    );
    expect(html).not.toContain("preview-iframe");
    expect(html).toContain('data-kind="error"');
    expect(html).toContain("Unable to connect to localhost:3999");
    expect(html).toContain("No service is currently listening on port 3999 in this workspace.");
    expect(html).toContain('value="localhost:3999/"');
  });

  it("renders the ports menu and notice slots", () => {
    const html = renderToStaticMarkup(
      <PreviewPane
        phase={idle}
        onRefresh={() => undefined}
        available
        portsMenu={<button data-testid="slot-ports">p</button>}
        notice={<div data-testid="slot-notice">n</div>}
      />,
    );
    expect(html).toContain("slot-ports");
    expect(html).toContain("slot-notice");
  });
});

describe("usePortBrowser", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
  });

  function mount(resolve: (port: number) => Promise<PortResolution>, unavailableReason: string | null = null) {
    const control: { current: PortBrowserControl | null } = { current: null };
    function Probe() {
      control.current = usePortBrowser({ resolve, gateway: ready, unavailableReason });
      return null;
    }
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<Probe />));
    return control;
  }

  it("shows connecting, then the port", async () => {
    let release: (value: PortResolution) => void = () => undefined;
    const control = mount(() => new Promise((resolve) => (release = resolve)));
    let pending: Promise<unknown> = Promise.resolve();
    act(() => {
      pending = control.current!.open(3000, "/x?y=1#z");
    });
    expect(control.current!.view).toEqual({ kind: "connecting", port: 3000, path: "/x?y=1#z" });
    await act(async () => {
      release(open);
      await pending;
    });
    expect(control.current!.view).toMatchObject({ kind: "open", port: 3000, path: "/x?y=1#z" });
  });

  it("lets the newest open win over a slower earlier one", async () => {
    const releases: Array<(value: PortResolution) => void> = [];
    const control = mount(() => new Promise((resolve) => releases.push(resolve)));
    let first: Promise<unknown> = Promise.resolve();
    let second: Promise<unknown> = Promise.resolve();
    act(() => {
      first = control.current!.open(3999);
      second = control.current!.open(3000);
    });
    await act(async () => {
      releases[1]!(open);
      await second;
      releases[0]!(closed);
      await first;
    });
    expect(control.current!.view).toMatchObject({ kind: "open", port: 3000 });
  });

  it("refuses every open without a machine, and close clears the view", async () => {
    const control = mount(() => Promise.resolve(open), "No machine.");
    await act(async () => {
      await control.current!.open(3000);
    });
    expect(control.current!.view).toMatchObject({ kind: "unreachable", detail: "No machine." });
    act(() => control.current!.close());
    expect(control.current!.view).toBeNull();
  });
});
