// @vitest-environment jsdom
/**
 * The modal layer contract, driven through the real components (audit PRD §6 P1: "modal
 * means modal").
 *
 * `tests/workspace-sheet.test.tsx` proves the sheet's own behaviour (entry/return,
 * dismissal). This file proves the *containment* half that file's first version lacked:
 * Tab stays inside the dialog, the background is actually `inert` while a layer is open,
 * stacked overlays arbitrate, the global shortcuts stand down, and the non-modal popover
 * stays non-modal. jsdom applies the `inert` *attribute* but not its behaviour, and it does
 * not traverse focus on a native Tab — so the wrap and entry cases asserted here are the
 * ones the trap decides explicitly, and the browser-level proof (real traversal, real
 * hit-testing under `inert`) is `scripts/a11y-evidence.ts`. The two claims are kept
 * separate on purpose: an attribute is not a behaviour.
 */

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Sheet } from "../src/ui/components/sheet";
import { Popover } from "../src/ui/components/popover";
import { CommandPalette, type CommandDef } from "../src/ui/command-palette";
import {
  focusableElementsIn,
  hasOpenModalLayer,
  MODAL_INERT_EXEMPT,
  MODAL_LAYER_ROOT,
} from "../src/ui/modal-layer";
import { useKeyboardShortcuts } from "../src/ui/use-shortcuts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  container = null;
  root = null;
  // Nothing may leak from one test into the next: a layer left on the stack here would
  // silently change every other overlay test's behaviour.
  expect(hasOpenModalLayer()).toBe(false);
});

function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(node);
  });
}

function press(key: string, init: KeyboardEventInit = {}): void {
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
}

function pointerDownAt(target: Element): void {
  act(() => {
    // jsdom predates PointerEvent; a MouseEvent with the pointerdown type exercises the
    // same listener mouse, touch and pen all reach in a real browser.
    target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, composed: true }));
  });
}

function surface(): HTMLElement {
  const el = document.querySelector<HTMLElement>("[data-testid=sheet]");
  if (el === null) throw new Error("sheet surface missing");
  return el;
}

describe("the modal layer's focus containment", () => {
  it("wraps Tab forward from the last focusable to the first", () => {
    mount(
      <Sheet title="Trap" open onClose={() => undefined}>
        <button type="button" data-testid="first">First</button>
        <button type="button" data-testid="second">Second</button>
      </Sheet>,
    );
    // The dialog's real tab order: the sheet's own close button leads, then the children.
    const focusables = focusableElementsIn(surface());
    expect(focusables.length).toBeGreaterThanOrEqual(3);
    const first = focusables[0] as HTMLElement;
    const last = focusables[focusables.length - 1] as HTMLElement;
    act(() => {
      last.focus();
    });
    press("Tab");
    expect(document.activeElement).toBe(first);
  });

  it("wraps Shift+Tab backward from the first focusable to the last", () => {
    mount(
      <Sheet title="Trap" open onClose={() => undefined}>
        <button type="button" data-testid="first">First</button>
        <button type="button" data-testid="second">Second</button>
      </Sheet>,
    );
    const focusables = focusableElementsIn(surface());
    const first = focusables[0] as HTMLElement;
    const last = focusables[focusables.length - 1] as HTMLElement;
    act(() => {
      first.focus();
    });
    press("Tab", { shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it("pulls a Tab aimed from outside the dialog into the dialog's first control", () => {
    mount(
      <Sheet title="Entry" open onClose={() => undefined}>
        <button type="button" data-testid="first">First</button>
        <button type="button" data-testid="second">Second</button>
      </Sheet>,
    );
    const focusables = focusableElementsIn(surface());
    // Focus loose on body: a plain Tab must enter the dialog, not the inert background.
    press("Tab");
    expect(document.activeElement).toBe(focusables[0]);
    press("Tab", { shiftKey: true });
    expect(document.activeElement).toBe(focusables[focusables.length - 1]);
  });

  it("pins focus to the surface when the dialog has nothing left to focus", () => {
    mount(
      <Sheet title="Empty" open onClose={() => undefined}>
        <p>words only</p>
      </Sheet>,
    );
    // The freshly opened sheet holds the close button and the surface itself.
    expect(focusableElementsIn(surface()).length).toBeGreaterThanOrEqual(1);
    act(() => {
      const close = document.querySelector<HTMLElement>("[data-testid=sheet-close]");
      close?.setAttribute("aria-hidden", "true");
      surface().focus();
    });
    press("Tab");
    expect(document.activeElement).toBe(surface());
    press("Tab", { shiftKey: true });
    expect(document.activeElement).toBe(surface());
  });

  it("traps the command palette's Tab at both ends of its combobox", () => {
    const commands: CommandDef[] = [
      { id: "a", label: "First", group: "G", run: () => undefined },
      { id: "b", label: "Second", group: "G", run: () => undefined },
    ];
    mount(<CommandPalette open onClose={() => undefined} commands={commands} />);
    // DOM order inside the dialog: the input, then the two options. Tab off the last
    // option wraps to the input; Shift+Tab off the input wraps to the last option.
    const last = document.getElementById("command-option-b");
    act(() => {
      last?.focus();
    });
    press("Tab");
    expect(document.activeElement?.getAttribute("data-testid")).toBe("command-palette-input");
    press("Tab", { shiftKey: true });
    expect(document.activeElement?.id).toBe("command-option-b");
  });
});

describe("the modal layer's background inertness", () => {
  it("marks the app root inert while open and releases it on close", () => {
    function Stateful(): React.ReactNode {
      const [open, setOpen] = useState(true);
      return (
        <Sheet title="Inert sheet" open={open} onClose={() => setOpen(false)}>
          <p>content</p>
        </Sheet>
      );
    }
    mount(<Stateful />);
    // The React mount container stands in for the app root: it is a body child, outside
    // the layer root, so the sync must have marked it.
    expect(container?.hasAttribute("inert")).toBe(true);
    // The layer's own root never goes inert, or the sheet would be unreachable.
    const backdrop = document.querySelector<HTMLElement>("[data-testid=sheet-backdrop]");
    expect(backdrop?.hasAttribute(MODAL_LAYER_ROOT)).toBe(true);
    expect(backdrop?.hasAttribute("inert")).toBe(false);
    act(() => {
      document.querySelector<HTMLButtonElement>("[data-testid=sheet-close]")?.click();
    });
    expect(container?.hasAttribute("inert")).toBe(false);
  });

  it("spares the exempt notification host, so toasts keep announcing under a modal", () => {
    const host = document.createElement("div");
    host.setAttribute(MODAL_INERT_EXEMPT, "");
    document.body.appendChild(host);
    mount(
      <Sheet title="Toast sheet" open onClose={() => undefined}>
        <p>content</p>
      </Sheet>,
    );
    expect(host.hasAttribute("inert")).toBe(false);
    expect(container?.hasAttribute("inert")).toBe(true);
  });

  it("never inerts another layer's root when two overlays are stacked", () => {
    mount(<TwoSheets />);
    const backdrops = document.querySelectorAll<HTMLElement>("[data-testid=sheet-backdrop]");
    expect(backdrops.length).toBe(2);
    expect(backdrops[0]?.hasAttribute("inert")).toBe(false);
    expect(backdrops[1]?.hasAttribute("inert")).toBe(false);
    expect(container?.hasAttribute("inert")).toBe(true);
  });
});

describe("the modal layer's stacked-overlay arbitration", () => {
  it("closes the topmost sheet on Escape and leaves the one beneath open", () => {
    mount(<TwoSheets />);
    press("Escape");
    expect(document.querySelectorAll("[data-testid=sheet-backdrop]")).toHaveLength(1);
    expect(hasOpenModalLayer()).toBe(true);
    press("Escape");
    expect(document.querySelectorAll("[data-testid=sheet-backdrop]")).toHaveLength(0);
  });

  it("gives the topmost sheet's backdrop the press, not the one beneath", () => {
    let firstCloses = 0;
    let secondCloses = 0;
    mount(
      <TwoSheets
        onFirstClose={() => {
          firstCloses += 1;
        }}
        onSecondClose={() => {
          secondCloses += 1;
        }}
      />,
    );
    const backdrops = document.querySelectorAll("[data-testid=sheet-backdrop]");
    pointerDownAt(backdrops[0] as Element); // the lower sheet's backdrop, covered by the top one
    expect(firstCloses).toBe(0);
    expect(secondCloses).toBe(1);
  });

  it("keeps Escape and the chords from leaking while sheets are stacked", () => {
    const log: string[] = [];
    function Covered(): React.ReactNode {
      useKeyboardShortcuts({
        onPalette: () => log.push("palette"),
        onToggleSidebar: () => log.push("sidebar"),
        onToggleBottomPanel: () => log.push("panel"),
      });
      return <TwoSheets />;
    }
    mount(<Covered />);
    press("Escape"); // closes the second sheet only
    expect(document.querySelectorAll("[data-testid=sheet-backdrop]")).toHaveLength(1);
    press("Escape"); // closes the first sheet
    expect(document.querySelectorAll("[data-testid=sheet-backdrop]")).toHaveLength(0);
    expect(log).toEqual([]); // no shortcut answered a modal-covered Escape
    press("b", { ctrlKey: true }); // the layer is gone: the chord is back in business
    expect(log).toEqual(["sidebar"]);
  });
});

describe("the modal layer's focus return", () => {
  it("returns focus to the trigger on Escape and on the close button, across re-opens", () => {
    const anchor = document.createElement("div");
    anchor.innerHTML = '<button type="button">Trigger</button>';
    document.body.appendChild(anchor);
    const trigger = anchor.querySelector("button");

    function Reopenable(): React.ReactNode {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" data-testid="opener" onClick={() => setOpen(true)}>Open</button>
          <Sheet title="Return" open={open} onClose={() => setOpen(false)} anchorRef={{ current: anchor }}>
            <button type="button" data-testid="inside">Inside</button>
          </Sheet>
        </>
      );
    }
    mount(<Reopenable />);

    // 1. Open from the trigger, dismiss with Escape: focus lands back on the trigger.
    act(() => {
      document.querySelector<HTMLButtonElement>("[data-testid=opener]")?.click();
    });
    expect(document.activeElement).toBe(surface());
    press("Escape");
    expect(document.activeElement).toBe(trigger);
    expect(hasOpenModalLayer()).toBe(false);

    // 2. Open again, dismiss with the close button: the same contract, the other path.
    act(() => {
      document.querySelector<HTMLButtonElement>("[data-testid=opener]")?.click();
    });
    expect(document.activeElement).toBe(surface());
    act(() => {
      document.querySelector<HTMLButtonElement>("[data-testid=sheet-close]")?.click();
    });
    expect(document.activeElement).toBe(trigger);
    expect(hasOpenModalLayer()).toBe(false);
  });

  it("falls back to the browser default when the trigger is gone, without throwing", () => {
    const anchor = document.createElement("div");
    anchor.innerHTML = '<button type="button">Doomed trigger</button>';
    document.body.appendChild(anchor);
    function Doomed(): React.ReactNode {
      const [open, setOpen] = useState(true);
      return (
        <Sheet title="Doomed" open={open} onClose={() => setOpen(false)} anchorRef={{ current: anchor }}>
          <button type="button" data-testid="inside">Inside</button>
        </Sheet>
      );
    }
    mount(<Doomed />);
    act(() => {
      document.querySelector<HTMLButtonElement>("[data-testid=inside]")?.focus();
      anchor.querySelector("button")?.remove(); // the trigger dies before the dismissal
      document.querySelector<HTMLButtonElement>("[data-testid=sheet-close]")?.click();
    });
    expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
    expect(hasOpenModalLayer()).toBe(false);
  });

  it("restores command-palette focus to the control that opened it", () => {
    function Palleted(): React.ReactNode {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" data-testid="opener" onClick={() => setOpen(true)}>Open</button>
          <CommandPalette open={open} onClose={() => setOpen(false)} commands={[]} />
        </>
      );
    }
    mount(<Palleted />);
    act(() => {
      const opener = document.querySelector<HTMLButtonElement>("[data-testid=opener]");
      // jsdom does not focus on click the way a browser does, so the opener is focused
      // the way a real click would leave it before the palette opens.
      opener?.focus();
      opener?.click();
    });
    // The palette took focus (its input); Escape must hand it back to the opener.
    expect(document.activeElement).toBe(document.querySelector("[data-testid=command-palette-input]"));
    press("Escape");
    expect(document.activeElement).toBe(document.querySelector("[data-testid=opener]"));
  });
});

describe("the modal layer's pointer dismissal", () => {
  it("dismisses on a pointer press on the backdrop and not on a press inside", () => {
    function Stateful(): React.ReactNode {
      const [open, setOpen] = useState(true);
      return (
        <Sheet title="Pointer" open={open} onClose={() => setOpen(false)}>
          <button type="button" data-testid="inside">Inside</button>
        </Sheet>
      );
    }
    mount(<Stateful />);
    pointerDownAt(document.querySelector("[data-testid=sheet-backdrop]") as Element);
    expect(document.querySelector("[data-testid=sheet-backdrop]")).toBeNull();
    expect(hasOpenModalLayer()).toBe(false);
  });

  it("leaves a press on the exempt notification host for the toast, not the modal", () => {
    const host = document.createElement("div");
    host.setAttribute(MODAL_INERT_EXEMPT, "");
    host.innerHTML = '<button type="button">Dismiss toast</button>';
    document.body.appendChild(host);
    let closes = 0;
    mount(
      <Sheet title="Toast" open onClose={() => { closes += 1; }}>
        <p>content</p>
      </Sheet>,
    );
    pointerDownAt(host.querySelector("button") as Element);
    expect(closes).toBe(0);
    expect(hasOpenModalLayer()).toBe(true);
  });

  it("dismisses the command palette on a pointerdown on its overlay, and not inside the dialog", () => {
    function Palleted(): React.ReactNode {
      const [open, setOpen] = useState(true);
      return (
        <CommandPalette
          open={open}
          onClose={() => setOpen(false)}
          commands={[{ id: "a", label: "First", group: "G", run: () => undefined }]}
        />
      );
    }
    mount(<Palleted />);
    // A press inside the dialog is the user's (a click on a row, a selection) — no dismissal.
    pointerDownAt(document.querySelector("[data-testid=command-palette]") as Element);
    expect(document.querySelector("[data-testid=command-palette]")).not.toBeNull();
    // A press on the overlay — mouse, touch or pen — is one dismissal.
    pointerDownAt(document.querySelector("[data-testid=command-palette-overlay]") as Element);
    expect(document.querySelector("[data-testid=command-palette]")).toBeNull();
  });
});

describe("the global shortcuts' standing-down rules", () => {
  function ShortcutsHarness(props: { log: string[] }): React.ReactNode {
    useKeyboardShortcuts({
      onPalette: () => props.log.push("palette"),
      onToggleSidebar: () => props.log.push("sidebar"),
      onToggleBottomPanel: () => props.log.push("panel"),
    });
    return <p>chrome</p>;
  }

  it("fire when no modal is open", () => {
    const log: string[] = [];
    mount(<ShortcutsHarness log={log} />);
    press("b", { ctrlKey: true });
    press("j", { ctrlKey: true });
    expect(log).toEqual(["sidebar", "panel"]);
  });

  it("stand down while a modal layer owns the keyboard", () => {
    const log: string[] = [];
    function Covered(): React.ReactNode {
      useKeyboardShortcuts({
        onPalette: () => log.push("palette"),
        onToggleSidebar: () => log.push("sidebar"),
        onToggleBottomPanel: () => log.push("panel"),
      });
      return (
        <Sheet title="Covered" open onClose={() => undefined}>
          <p>content</p>
        </Sheet>
      );
    }
    mount(<Covered />);
    press("b", { ctrlKey: true });
    press("j", { ctrlKey: true });
    press("k", { ctrlKey: true });
    expect(log).toEqual([]);
  });

  it("ignore a chord fired while an input method is composing", () => {
    const log: string[] = [];
    mount(<ShortcutsHarness log={log} />);
    press("b", { ctrlKey: true, isComposing: true });
    expect(log).toEqual([]);
  });
});

describe("the non-modal popover stays non-modal", () => {
  it("registers no layer, declares aria-modal=false, and leaves the background alone", () => {
    const anchor = document.createElement("div");
    anchor.innerHTML = '<button type="button">Provider</button>';
    document.body.appendChild(anchor);
    mount(
      <Popover id="provider-popover" title="Provider" open onClose={() => undefined} anchorRef={{ current: anchor }}>
        <p>fields</p>
      </Popover>,
    );
    expect(hasOpenModalLayer()).toBe(false);
    const panel = document.querySelector<HTMLElement>("#provider-popover");
    expect(panel?.getAttribute("aria-modal")).toBe("false");
    expect(container?.hasAttribute("inert")).toBe(false);
    // No layer root in the tree: nothing here opted the page into modal semantics.
    expect(document.querySelector(`[${MODAL_LAYER_ROOT}]`)).toBeNull();
  });
});

/* ------------------------------------------------------------------ harness */

function TwoSheets(props: { onFirstClose?: () => void; onSecondClose?: () => void } = {}): React.ReactNode {
  const [firstOpen, setFirstOpen] = useState(true);
  const [secondOpen, setSecondOpen] = useState(true);
  const closeFirst = (): void => {
    props.onFirstClose?.();
    setFirstOpen(false);
  };
  const closeSecond = (): void => {
    props.onSecondClose?.();
    setSecondOpen(false);
  };
  return (
    <>
      <Sheet title="First" open={firstOpen} onClose={closeFirst} side="start">
        <p>first</p>
      </Sheet>
      <Sheet title="Second" open={secondOpen} onClose={closeSecond}>
        <p>second</p>
      </Sheet>
    </>
  );
}
