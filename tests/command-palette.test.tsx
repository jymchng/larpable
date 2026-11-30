// @vitest-environment jsdom
/**
 * The command palette: real commands, filtered, keyboard-driven, and closed by Escape.
 */

import { act, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { CommandPalette, type CommandDef } from "../src/ui/command-palette";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
});

function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
}

const commands: CommandDef[] = [
  { id: "new-project", label: "New project", group: "Create", run: () => undefined },
  { id: "go-settings", label: "Go to Settings", group: "Navigate", run: () => undefined },
  { id: "toggle-theme", label: "Switch to the light theme", group: "View", shortcut: "Ctrl+K", run: () => undefined },
  { id: "unavailable", label: "Impossible thing", group: "View", available: false, run: () => undefined },
];

function type(query: string): void {
  act(() => {
    const input = container!.querySelector('[data-testid="command-palette-input"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("CommandPalette", () => {
  it("renders nothing when closed", () => {
    expect(renderToStaticMarkup(<CommandPalette open={false} onClose={() => undefined} commands={commands} />)).toBe("");
  });

  it("lists the available commands, grouped, and hides the unavailable ones", () => {
    mount(<CommandPalette open onClose={() => undefined} commands={commands} />);
    const options = container!.querySelectorAll('[role="option"]');
    expect(options.length).toBe(3);
    expect(container!.textContent).not.toContain("Impossible thing");
  });

  it("filters by label", () => {
    mount(<CommandPalette open onClose={() => undefined} commands={commands} />);
    type("theme");
    const options = container!.querySelectorAll('[role="option"]');
    expect(options.length).toBe(1);
    expect(options[0]!.id).toContain("toggle-theme");
  });

  it("runs the active command on Enter and closes first", () => {
    const events: string[] = [];
    function Palette() {
      const [open, setOpen] = useState(true);
      return (
        <CommandPalette
          open={open}
          onClose={() => {
            events.push("close");
            setOpen(false);
          }}
          commands={[
            { id: "a", label: "First", group: "G", run: () => events.push("first") },
            { id: "b", label: "Second", group: "G", run: () => events.push("second") },
          ]}
        />
      );
    }
    mount(<Palette />);
    type("second");
    act(() => {
      const input = container!.querySelector('[data-testid="command-palette-input"]') as HTMLInputElement;
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(events).toEqual(["close", "second"]);
    expect(container!.querySelector('[data-testid="command-palette"]')).toBeNull();
  });

  it("moves the selection with the arrow keys", () => {
    mount(
      <CommandPalette
        open
        onClose={() => undefined}
        commands={[
          { id: "a", label: "First", group: "G", run: () => undefined },
          { id: "b", label: "Second", group: "G", run: () => undefined },
        ]}
      />,
    );
    const input = container!.querySelector('[data-testid="command-palette-input"]') as HTMLInputElement;
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    expect(input.getAttribute("aria-activedescendant")).toContain("command-option-b");
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    });
    expect(input.getAttribute("aria-activedescendant")).toContain("command-option-a");
  });

  it("closes on Escape", () => {
    const events: string[] = [];
    mount(<CommandPalette open onClose={() => events.push("close")} commands={commands} />);
    act(() => {
      const input = container!.querySelector('[data-testid="command-palette-input"]') as HTMLInputElement;
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(events).toEqual(["close"]);
  });

  it("says when nothing matches instead of an empty list", () => {
    mount(<CommandPalette open onClose={() => undefined} commands={commands} />);
    type("zzz-nothing");
    expect(container!.textContent).toContain("No command matches");
  });
});
