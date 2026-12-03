// @vitest-environment jsdom

/**
 * The preview's ownership strip (PRD 07 §9.3).
 *
 * §9.3 requires that an agent never *unexpectedly* takes the tab over, and that ownership be made
 * explicit. Those are claims about the rendered UI, so the real `OwnershipStrip` is rendered here
 * rather than a copy of it: a harness that mirrors the markup would keep passing after the real
 * component drifted away from it.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OwnershipStrip, type PreviewOwnership } from "../src/ui/preview-pane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function ownership(overrides: Partial<PreviewOwnership> = {}): PreviewOwnership {
  return {
    owner: "user",
    grantedFor: null,
    onGrant: vi.fn(),
    onRelease: vi.fn(),
    onUserInput: vi.fn(),
    ...overrides,
  };
}

function mount(ownershipProps: PreviewOwnership): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(<OwnershipStrip ownership={ownershipProps} />);
  });
}

const toggle = () => container!.querySelector<HTMLButtonElement>('[data-testid="preview-ownership-toggle"]');
const strip = () => container!.querySelector('[data-testid="preview-ownership"]');

beforeEach(() => {
  container = null;
  root = null;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe("the ownership strip", () => {
  it("says the user has the tab when they do", () => {
    mount(ownership());
    expect(strip()?.getAttribute("data-owner")).toBe("user");
    expect(strip()?.textContent).toContain("You have this tab");
    expect(toggle()?.textContent).toBe("Let the agent use it");
  });

  it("says the agent can read but not act, which is the §9.3 promise", () => {
    // The user must be able to tell the difference between "the agent is looking" and "the agent is
    // driving", because only the second one can lose them their work.
    mount(ownership());
    expect(strip()?.textContent).toContain("read");
    expect(strip()?.textContent).toContain("until you hand it over");
  });

  it("asks to hand the tab over rather than taking it", () => {
    const onGrant = vi.fn();
    mount(ownership({ onGrant }));
    act(() => {
      toggle()!.click();
    });
    expect(onGrant).toHaveBeenCalledTimes(1);
  });

  it("renders the agent's ownership, naming what it is for", () => {
    mount(ownership({ owner: "agent", grantedFor: "fill the login form" }));
    expect(strip()?.getAttribute("data-owner")).toBe("agent");
    expect(strip()?.textContent).toContain("fill the login form");
    expect(toggle()?.textContent).toBe("Take back");
  });

  it("warns that typing on the page takes it back", () => {
    // This is how the user learns the escape hatch exists without being told.
    mount(ownership({ owner: "agent", grantedFor: "test" }));
    expect(strip()?.textContent).toContain("takes it back");
  });

  it("takes the tab back when the user says so", () => {
    const onRelease = vi.fn();
    mount(ownership({ owner: "agent", grantedFor: "test", onRelease }));
    act(() => {
      toggle()!.click();
    });
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it("is assertive while the agent holds the tab, polite otherwise", () => {
    // Interrupting a screen reader for "the agent has your tab" is right; for "you have it" is noise.
    mount(ownership());
    expect(strip()?.getAttribute("aria-live")).toBe("polite");

    act(() => {
      root!.unmount();
    });
    container!.remove();
    mount(ownership({ owner: "agent", grantedFor: "test" }));
    expect(strip()?.getAttribute("aria-live")).toBe("assertive");
  });
});
