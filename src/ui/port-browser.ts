/**
 * What the preview shows when the user opens a workspace port (PRD 07 §6.2): the address bar's
 * `localhost:3000`, the Ports panel's "Open in Browser", a terminal link, the new-port notice.
 *
 * All four go through `open(port, path)`, which follows the PRD's steps in order: recognise the
 * port (the caller did), check it against the workspace's discovered ports (re-polling once, so
 * a server started a second ago counts), then either point the frame at the gateway route or
 * say — in the pane, not a blank frame and never the device's own localhost — that nothing
 * listens there.
 *
 * The state is a value (`GuestView`) so the pane's rendering is a pure mapping
 * (`guestPreviewState`) and the decisions are testable without a DOM.
 */

import { useCallback, useRef, useState } from "react";

import type { PortResolution } from "@/ports/access";
import { unableToConnectMessage } from "@/ports/access";
import { normalisePath } from "@/ui/preview-browser";
import type { PreviewState } from "@/ui/preview-frame";
import type { PortGatewayState } from "@/ui/use-workspace-ports";

export type GuestView =
  /** Checking the port before the frame is pointed at it. */
  | { kind: "connecting"; port: number; path: string }
  /** The frame shows the port. `nonce` changes on every open, so re-opening reloads. */
  | { kind: "open"; port: number; path: string; nonce: number }
  /** The port cannot be shown, with the sentence to show instead. */
  | { kind: "unreachable"; port: number; path: string; title: string; detail: string };

/** The route id the frame's URL carries: `/__preview__/port-3000/`. */
export function guestBuildId(port: number): string {
  return `port-${String(port)}`;
}

/**
 * Split a typed path into what the frame loads and what stays in the browser.
 *
 * The fragment never reaches the gateway (PRD §4.1), but it stays on the frame's URL: the
 * browser keeps it client-side, which is what a page's anchor or hash router needs.
 */
export function splitGuestPath(path: string): { path: string; search: string; hash: string } {
  const hashAt = path.indexOf("#");
  const beforeHash = hashAt === -1 ? path : path.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : path.slice(hashAt);
  const queryAt = beforeHash.indexOf("?");
  const pathname = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);
  const search = queryAt === -1 ? "" : beforeHash.slice(queryAt);
  return { path: normalisePath(pathname), search, hash };
}

/** The pane state for a guest view. */
export function guestPreviewState(view: GuestView): PreviewState {
  const address = `localhost:${String(view.port)}`;
  switch (view.kind) {
    case "connecting":
      return { kind: "connecting", address: `${address}${view.path === "/" ? "/" : view.path}` };
    case "open":
      return { kind: "ready", buildId: guestBuildId(view.port), title: address, forwarded: { port: view.port } };
    case "unreachable":
      return {
        kind: "error",
        status: null,
        title: view.title,
        message: view.detail,
        address: `${address}${view.path === "/" ? "/" : view.path}`,
      };
  }
}

/** The view after a port check. Pure, so the rule is tested without a machine. */
export function viewAfterResolution(
  port: number,
  path: string,
  resolution: PortResolution,
  gateway: PortGatewayState,
  nonce: number,
): GuestView {
  if (gateway.kind === "failed") {
    return {
      kind: "unreachable",
      port,
      path,
      title: `Unable to connect to localhost:${String(port)}`,
      detail: gateway.message,
    };
  }
  if (gateway.kind === "idle") {
    return {
      kind: "unreachable",
      port,
      path,
      title: `Unable to connect to localhost:${String(port)}`,
      detail: "The workspace's port gateway is not running: start the Linux machine, then try again.",
    };
  }
  if (resolution.kind === "closed") {
    const message = unableToConnectMessage(port);
    return { kind: "unreachable", port, path, title: message.title, detail: message.detail };
  }
  return { kind: "open", port, path, nonce };
}

export interface PortBrowserControl {
  view: GuestView | null;
  open: (port: number, path?: string) => Promise<GuestView>;
  close: () => void;
}

export interface UsePortBrowserOptions {
  resolve: (port: number) => Promise<PortResolution>;
  gateway: PortGatewayState;
  /** No machine: every open is refused with this sentence. */
  unavailableReason?: string | null;
}

export function usePortBrowser(options: UsePortBrowserOptions): PortBrowserControl {
  const [view, setView] = useState<GuestView | null>(null);
  const sequence = useRef(0);
  const latest = useRef(options);
  latest.current = options;

  const open = useCallback(async (port: number, rawPath = "/"): Promise<GuestView> => {
    sequence.current += 1;
    const mine = sequence.current;
    const split = splitGuestPath(rawPath);
    const path = `${split.path}${split.search}${split.hash}`;
    setView({ kind: "connecting", port, path });
    const { resolve, gateway, unavailableReason } = latest.current;
    let next: GuestView;
    if (unavailableReason !== undefined && unavailableReason !== null) {
      next = {
        kind: "unreachable",
        port,
        path,
        title: `Unable to connect to localhost:${String(port)}`,
        detail: unavailableReason,
      };
    } else {
      const resolution = await resolve(port).catch(
        (): PortResolution => ({ kind: "closed", port, listed: null }),
      );
      next = viewAfterResolution(port, path, resolution, latest.current.gateway ?? gateway, mine);
    }
    // A newer open (or a close) won: this answer is about a page nobody is waiting for.
    if (mine === sequence.current) setView(next);
    return next;
  }, []);

  const close = useCallback(() => {
    sequence.current += 1;
    setView(null);
  }, []);

  return { view, open, close };
}
