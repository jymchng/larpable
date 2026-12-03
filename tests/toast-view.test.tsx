/**
 * The toast stack as markup: what a screenshot shows and a screen reader hears.
 *
 * The four things this pins, in the order they would break: the live region exists even when
 * there is nothing to announce (a region added *with* its content is usually not announced at
 * all), each tone paints its own colour and its own glyph (so colour is never the only channel),
 * every toast is dismissible through a real named button, and the container cannot swallow a
 * press meant for the pane behind it.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ToastStack } from "../src/ui/components/toast";
import { raiseToast, type Toast, type ToastTone } from "../src/ui/toast";

function host(toasts: readonly Toast[] = []): string {
  return renderToStaticMarkup(<ToastStack toasts={toasts} onDismiss={() => undefined} />);
}

function one(tone: ToastTone, message = "Something happened."): string {
  return host(raiseToast([], { id: "build", message, tone }));
}

describe("ToastStack", () => {
  it("keeps the live region mounted when there is nothing to say", () => {
    const html = host();

    expect(html).toContain('data-testid="toast-host"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("pointer-events-none");
    // No toast, no rectangle: the stack is a region, not furniture.
    expect(html).not.toContain("data-toast-id");
  });

  it("paints each tone on the card surface, with the tone in a tinted disc and the hairline", () => {
    const tones: Record<ToastTone, string> = {
      info: "bg-info/15",
      success: "bg-success/15",
      warning: "bg-warning/20",
      danger: "bg-destructive/15",
    };

    for (const [tone, disc] of Object.entries(tones)) {
      const html = one(tone as ToastTone);
      expect(html).toContain(`data-tone="${tone}"`);
      // A card, not a coloured slab: the surface is the popover's, the sentence is foreground.
      expect(html).toContain("bg-popover/95");
      expect(html).toContain("shadow-lg");
      expect(html).toContain("backdrop-blur-xl");
      expect(html).toContain(disc);
      // The glyph is the *text* grade of its hue, for contrast on the light theme.
      expect(html).toContain(`text-${tone === "danger" ? "destructive" : tone}-text`);
    }
  });

  it("gives every tone its own pictogram, so the colour is not the only channel", () => {
    expect(one("info")).toContain("lucide-info");
    expect(one("success")).toContain("lucide-circle-check");
    expect(one("warning")).toContain("lucide-triangle-alert");
    expect(one("danger")).toContain("lucide-circle-alert");
  });

  it("announces news as a status and a warning or failure as an alert", () => {
    expect(one("info")).toContain('role="status"');
    expect(one("success")).toContain('role="status"');
    expect(one("warning")).toContain('role="alert"');
    expect(one("danger")).toContain('role="alert"');
  });

  it("clamps the sentence to two lines, keeps the full text, and offers Show more for a long one", () => {
    const long =
      "The Linux machine could not start: GET http://127.0.0.1:5202/@fs/root/node_modules/unkernel/dist/unkernel.wasm → 403 Forbidden";
    const html = one("danger", long);
    expect(html).toContain("line-clamp-2");
    expect(html).toContain("[overflow-wrap:anywhere]");
    expect(html).toContain(`title="${long}"`);
    expect(html).toContain("Show more");
    expect(one("info", "Linux is ready.")).not.toContain("Show more");
  });

  it("paints a title and an action button when asked", () => {
    const html = host(
      raiseToast([], {
        id: "machine",
        title: "Linux could not start",
        message: "The kernel image was refused.",
        tone: "danger",
        action: { label: "Retry", onClick: () => undefined },
      }),
    );
    expect(html).toContain("Linux could not start");
    expect(html).toContain('data-testid="toast-action-machine"');
    expect(html).toContain(">Retry<");
  });

  it("draws the clock as a hairline sized to the toast's lifetime", () => {
    const html = one("danger");
    expect(html).toContain('data-testid="toast-progress-build"');
    expect(html).toContain("animation-duration:8000ms");
    expect(html).toContain("motion-reduce:hidden");
  });

  it("paints at most three and collapses the oldest into +N more", () => {
    let list: readonly Toast[] = [];
    for (const id of ["a", "b", "c", "d", "e"]) list = raiseToast(list, { id, message: `Toast ${id}.` });
    const html = host(list);
    expect(html).toContain('data-testid="toast-more"');
    expect(html).toContain("+2 more");
    expect(html).not.toContain('data-toast-id="a"');
    expect(html).not.toContain('data-toast-id="b"');
    for (const id of ["c", "d", "e"]) expect(html).toContain(`data-toast-id="${id}"`);
  });

  it("dismisses through a real, named button rather than a bare pictogram", () => {
    const html = one("info", "Installing dependencies in the guest…");

    expect(html).toContain('data-testid="toast-dismiss-build"');
    expect(html).toContain('aria-label="Dismiss this message"');
    // The hit target and the focus ring come from `IconButton`, not from this file.
    expect(html).toContain("size-8");
    expect(html).toContain("focus-visible:ring");
  });

  it("lets a press reach its own close button while the stack ignores the rest", () => {
    const html = one("danger", "The build failed.");

    expect(html).toContain("w-full");
    expect(html).toContain("max-w-[min(28rem,calc(100vw-1.5rem))]");
    expect(html).toContain("rounded-xl");
    expect(html).toContain("px-3 sm:px-4");
    expect(html).toContain("text-[13px]");
    expect(html).toContain("pointer-events-auto");
    expect(html).toContain("data-testid=\"toast-build\"");
    expect(html).toContain("The build failed.");
  });

  it("stacks in order, oldest first, each with its own id", () => {
    const first = raiseToast([], { id: "machine", message: "Linux is ready.", tone: "success" });
    const both = raiseToast(first, { id: "build", message: "Installing dependencies in the guest…" });
    const html = host(both);

    expect(html.indexOf("Linux is ready.")).toBeLessThan(
      html.indexOf("Installing dependencies in the guest…"),
    );
  });
});
