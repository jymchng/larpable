/**
 * Interaction arbitration for the preview tab (PRD 07 §9.3).
 *
 * §9.3's hard requirement is one sentence: "Never let an agent unexpectedly take over a browser tab
 * while the user is actively interacting with it." These tests pin that sentence rather than the
 * implementation — the user's input always wins, immediately, including in the middle of an action.
 */

import { describe, expect, it, vi } from "vitest";

import {
  INTERRUPTED_REFUSAL,
  NOT_GRANTED_REFUSAL,
  TabArbiter,
} from "../src/ui/tab-arbiter";

describe("a freshly opened tab", () => {
  it("belongs to the user", () => {
    // The default matters: the failure mode §9.3 forbids is an agent that acts without being asked,
    // so ownership has to start on the user's side and be granted, not revoked.
    const tab = new TabArbiter();
    expect(tab.ownership).toEqual({ owner: "user", grantedFor: null, inFlight: 0 });
    expect(tab.canAct()).toBe(false);
  });

  it("refuses an agent action with a message that says what to do", () => {
    const tab = new TabArbiter();
    const result = tab.beginAction();
    expect("refusal" in result).toBe(true);
    if (!("refusal" in result)) return;
    expect(result.refusal).toEqual(NOT_GRANTED_REFUSAL);
    expect(result.refusal.message).toContain("user");
  });
});

describe("after the user grants the tab", () => {
  it("lets the agent act, and records why it has the tab", () => {
    const tab = new TabArbiter();
    tab.grant("fill the login form");
    expect(tab.canAct()).toBe(true);
    expect(tab.ownership).toEqual({ owner: "agent", grantedFor: "fill the login form", inFlight: 0 });
    const result = tab.beginAction();
    expect("token" in result).toBe(true);
  });

  it("releases back to the user when the agent is done", () => {
    const tab = new TabArbiter();
    tab.grant("inspect");
    tab.release();
    expect(tab.ownership).toEqual({ owner: "user", grantedFor: null, inFlight: 0 });
  });

  it("will not release mid-action, so a running tool is not robbed of the tab", () => {
    // Releasing here and then re-granting would let an executing tool believe it still holds a tab
    // it no longer has — a silent takeover in the other direction.
    const tab = new TabArbiter();
    tab.grant("type into the form");
    tab.beginAction();
    tab.release();
    expect(tab.ownership.owner).toBe("agent");
  });

  it("releases once the action ends, even after the refused release", () => {
    const tab = new TabArbiter();
    tab.grant("type");
    tab.beginAction();
    tab.release();
    tab.endAction();
    tab.release();
    expect(tab.ownership.owner).toBe("user");
  });
});

describe("the user's input always wins (§9.3)", () => {
  it("revokes ownership the moment the user touches the page", () => {
    const tab = new TabArbiter();
    tab.grant("fill the form");
    tab.interrupt();
    expect(tab.ownership).toEqual({ owner: "user", grantedFor: null, inFlight: 0 });
    expect(tab.canAct()).toBe(false);
  });

  it("invalidates an action that is already running", () => {
    // This is the case the whole token design exists for: the tool checked, started, and the user
    // grabbed the tab in between. The token must go false so the tool can abandon and say so.
    const tab = new TabArbiter();
    tab.grant("fill the form");
    const result = tab.beginAction();
    if (!("token" in result)) throw new Error("expected a token");
    expect(result.token.valid).toBe(true);
    tab.interrupt();
    expect(result.token.valid).toBe(false);
  });

  it("does not let a stale token validate against a later grant", () => {
    // Minted under grant A, invalidated by an interruption, then the user grants again (grant B).
    // The old token describes a grant that no longer exists.
    const tab = new TabArbiter();
    tab.grant("A");
    const result = tab.beginAction();
    if (!("token" in result)) throw new Error("expected a token");
    tab.interrupt();
    tab.grant("B");
    expect(result.token.valid).toBe(false);
    expect(tab.canAct()).toBe(true);
  });

  it("refuses the next action after an interruption", () => {
    const tab = new TabArbiter();
    tab.grant("A");
    tab.interrupt();
    const result = tab.beginAction();
    expect("refusal" in result).toBe(true);
  });

  it("is cheap to call repeatedly, which it will be on every keystroke", () => {
    const tab = new TabArbiter();
    const listener = vi.fn();
    tab.subscribe(listener);
    tab.interrupt();
    tab.interrupt();
    tab.interrupt();
    // Already user-owned: no state change, so no notification storm from a scroll.
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("notifications", () => {
  it("tells subscribers about every ownership change", () => {
    const tab = new TabArbiter();
    const seen: string[] = [];
    tab.subscribe((ownership) => seen.push(ownership.owner));
    tab.grant("x");
    tab.release();
    tab.interrupt();
    expect(seen).toEqual(["agent", "user"]);
  });

  it("stops after unsubscribing", () => {
    const tab = new TabArbiter();
    const listener = vi.fn();
    const off = tab.subscribe(listener);
    off();
    tab.grant("x");
    expect(listener).not.toHaveBeenCalled();
  });

  it("hands listeners a frozen snapshot, so a listener cannot mutate arbitration state", () => {
    // The snapshot is shared with every subscriber *and* returned by `ownership`, so a writable one
    // would let any listener change what the next `beginAction` sees.
    const tab = new TabArbiter();
    let delivered: unknown = null;
    tab.subscribe((ownership) => {
      delivered = ownership;
    });
    tab.grant("x");
    expect(Object.isFrozen(delivered)).toBe(true);
    expect(() => {
      (delivered as { owner: string }).owner = "user";
    }).toThrow(TypeError);
    expect(tab.ownership.owner).toBe("agent");
  });

  it("returns the same snapshot object while nothing has changed, so subscribing is safe", () => {
    // `useSyncExternalStore` compares by identity; a fresh object per call is an infinite render loop.
    const tab = new TabArbiter();
    expect(tab.ownership).toBe(tab.ownership);
  });
});

describe("the refusals", () => {
  it("distinguish 'you were never granted it' from 'it was taken mid-action'", () => {
    // A tool reading one of these has to know whether asking again would help. They are different
    // situations and the wording says so.
    expect(INTERRUPTED_REFUSAL.code).not.toBe(NOT_GRANTED_REFUSAL.code);
    expect(INTERRUPTED_REFUSAL.message).toContain("took the tab back");
    expect(NOT_GRANTED_REFUSAL.message).toContain("belongs to the user");
  });

  it("neither claims the action succeeded", () => {
    for (const refusal of [INTERRUPTED_REFUSAL, NOT_GRANTED_REFUSAL]) {
      expect(refusal.message).not.toMatch(/\b(success|done|complete)\b/i);
    }
  });
});
