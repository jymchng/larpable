// @vitest-environment jsdom
/**
 * The Subagents panel's registration as an *inspector tab* (PRD 09 §14).
 *
 * The panel itself is tested in `tests/subagents-panel.test.tsx`; what nothing covered is the
 * wiring that makes it reachable: the `agents` preference, the tab entry in `INSPECTOR_TABS`,
 * and the body `App` supplies. Those three are separate seams and each one can break silently:
 *
 * - drop `"agents"` from preferences' `TABS` and `parsePreferences` quietly rewrites a stored
 *   `agents` selection to `"files"` — the tab exists but never survives a reload;
 * - drop the `INSPECTOR_TABS` entry and the panel is unreachable, while the bodies record still
 *   type-checks (nothing iterates it for tabs);
 * - drop the body from `App` (or render `null` there) and the tab is a blank column.
 *
 * So each is asserted against the thing that would actually have to be wrong, and each has a
 * contrasting case: a retired tab still falls back to `files`, so "agents parses as agents" is
 * not just "everything parses as agents".
 *
 * `App` cannot be rendered here — it boots a kernel, as `tests/app-wiring.test.ts` documents —
 * so its body map is asserted the way `tests/autoboot.test.ts` asserts the autoboot call: by
 * reading the source, which is the only observable seam between the shell and its children that
 * a non-browser test has. That limitation is stated rather than papered over.
 *
 * Components are driven with `createRoot` + `act`, like every other component test here: the
 * repo has no testing-library.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import type { RegistryTask } from "../src/agent/task-registry";
import { InspectorPanel, INSPECTOR_TABS } from "../src/ui/inspector-panel";
import {
  DEFAULT_PREFERENCES,
  parsePreferences,
  serializePreferences,
  type InspectorTabKind,
  type WorkspacePreferences,
} from "../src/ui/preferences";
import { SubagentsPanel } from "../src/ui/subagents-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const root = resolve(import.meta.dirname, "..");
const appSource = readFileSync(resolve(root, "src/ui/App.tsx"), "utf8");

let mounted: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    mounted?.unmount();
  });
  container?.remove();
  mounted = null;
  container = null;
});

function mount(node: React.ReactNode): HTMLElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  mounted = createRoot(container);
  act(() => {
    mounted!.render(node);
  });
  return container;
}

function one(host: HTMLElement, testId: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

/**
 * The direct child of the tabpanel that holds `node` — the wrapper the inspector shows or
 * hides. Every body stays mounted, so "the panel is in the DOM" is not the same as "the panel
 * is what you are looking at"; this is what tells the two apart.
 */
function wrapperOf(node: HTMLElement): HTMLElement | null {
  const panel = node.closest('[role="tabpanel"]');
  if (panel === null) return null;
  let element: HTMLElement | null = node;
  while (element.parentElement !== null && element.parentElement !== panel) {
    element = element.parentElement;
  }
  return element;
}

function preferences(overrides: Partial<WorkspacePreferences> = {}): WorkspacePreferences {
  return { ...DEFAULT_PREFERENCES, subagents: { ...DEFAULT_PREFERENCES.subagents }, ...overrides };
}

function task(overrides: Partial<RegistryTask> & { id: string }): RegistryTask {
  return {
    prompt: "Do the thing",
    parentId: null,
    status: "queued",
    result: null,
    lastProblem: null,
    ...overrides,
  } as RegistryTask;
}

/**
 * Every body per tab, with the agents body being the real panel.
 *
 * `Record<InspectorTabKind, ReactNode>` is the panel's own contract: if a kind were missing the
 * type would fail, so this helper being valid *is* part of the assertion — the union still has
 * exactly the four tabs the inspector renders.
 */
function bodies(agents: React.ReactNode) {
  return {
    files: <p>files-body</p>,
    changes: <p>changes-body</p>,
    console: <p>console-body</p>,
    agents,
  };
}

describe("the agents tab is a persisted inspector tab (preferences)", () => {
  it("keeps a selected agents tab through serialize and parse", () => {
    // The type-level half: "agents" must be assignable to InspectorTabKind. If it were removed
    // from the union this line stops compiling (tsconfig.node.json does not include *.tsx, so
    // the runtime assertion below is what CI's typecheck cannot silently absorb).
    const kind: InspectorTabKind = "agents";
    const stored = serializePreferences(preferences({ inspectorTab: kind }));
    expect(stored).toContain('"inspectorTab":"agents"');
    expect(parsePreferences(stored).inspectorTab).toBe("agents");
  });

  it("reads a hand-written stored agents value as agents rather than falling back to files", () => {
    // Not routed through serialize: this is what an older/edited localStorage blob looks like,
    // and it is the case where a missing `TABS` entry is invisible — the parse silently yields
    // the default `files` and the selection is lost on every reload.
    const parsed = parsePreferences(JSON.stringify({ inspectorTab: "agents" }));
    expect(parsed.inspectorTab).toBe("agents");
    // The contrast that makes the assertion mean something: a *retired* tab still falls back.
    expect(parsePreferences(JSON.stringify({ inspectorTab: "diagnostics" })).inspectorTab).toBe("files");
    // …and an unknown value does too, so "agents" is in the allowed list rather than accepted
    // because nothing is validated.
    expect(parsePreferences(JSON.stringify({ inspectorTab: "nope" })).inspectorTab).toBe("files");
  });
});

describe("the inspector lists the agents tab", () => {
  it("has an Agents entry, appended after the three existing tabs in their order", () => {
    expect(INSPECTOR_TABS.map((entry) => entry.kind)).toEqual(["files", "changes", "console", "agents"]);
    expect(INSPECTOR_TABS.map((entry) => entry.label)).toEqual(["Files", "Changes", "Console", "Agents"]);
    expect(INSPECTOR_TABS.find((entry) => entry.kind === "agents")?.label).toBe("Agents");
  });
});

describe("selecting the agents tab renders the subagents body", () => {
  it("marks the agents tab selected, points it at the agents panel, and shows that body only", () => {
    const html = renderToStaticMarkup(
      <InspectorPanel tab="agents" onTabChange={() => undefined} bodies={bodies(<p>agents-body</p>)} />,
    );

    // The tab exists, is the selected one, and is wired to the panel it controls.
    expect(html).toContain('data-testid="inspector-tab-agents"');
    expect(html).toMatch(/id="inspector-tab-agents"[^>]*aria-selected="true"/);
    expect(html).toContain('aria-controls="inspector-panel-agents"');
    expect(html).toContain('id="inspector-panel-agents"');
    expect(html).toContain('aria-labelledby="inspector-tab-agents"');

    // The agents body is rendered; the others are mounted but hidden.
    expect(html).toMatch(/<div class="min-h-0 flex-1 flex-col flex">[^]*agents-body/);
    expect(html).toMatch(/<div class="min-h-0 flex-1 flex-col hidden">[^]*files-body/);
    // The agents tab is not the Files tab, so the phone-width tab bar is not hidden.
    expect(html).not.toMatch(/data-testid="inspector-tabbar"[^>]*max-lg:hidden/);
  });

  it("reports a press on the agents tab as an agents selection", () => {
    const events: string[] = [];
    const host = mount(
      <InspectorPanel tab="files" onTabChange={(tab) => events.push(tab)} bodies={bodies(<p>agents-body</p>)} />,
    );
    const tab = one(host, "inspector-tab-agents");
    expect(tab).not.toBeNull();
    expect(tab?.getAttribute("aria-selected")).toBe("false");
    act(() => {
      tab!.click();
    });
    expect(events).toEqual(["agents"]);
  });
});

describe("the agents panel body is the real subagents panel", () => {
  it("explains what the tab is for when no subagent has been delegated", () => {
    // Driven through the inspector, not the panel alone: the empty explanation has to survive
    // being the agents body, which is the only way a user sees it.
    const host = mount(
      <InspectorPanel tab="agents" onTabChange={() => undefined} bodies={bodies(<SubagentsPanel tree={[]} />)} />,
    );
    const empty = one(host, "subagents-empty");
    expect(empty).not.toBeNull();
    // The panel is the *shown* body, not merely mounted: the inspector keeps every body in the
    // DOM and hides the inactive ones, so presence alone would pass even on the Files tab.
    expect(wrapperOf(empty!)?.className).toContain("flex");
    expect(wrapperOf(empty!)?.className).not.toContain("hidden");
    const filesBody = [...host.querySelectorAll("p")].find((node) => node.textContent === "files-body");
    expect(filesBody).toBeDefined();
    expect(wrapperOf(filesBody!)?.className).toContain("hidden");
    expect(empty?.textContent).toContain("No subagents yet");
    expect(empty?.textContent).toContain("When the agent delegates work");
    expect(one(host, "subagent-row")).toBeNull();
  });

  it("shows a row for a delegated task, with its status in words", () => {
    const host = mount(
      <InspectorPanel
        tab="agents"
        onTabChange={() => undefined}
        bodies={bodies(
          <SubagentsPanel
            tree={[task({ id: "a", status: "running", prompt: "Add the parser", parentId: null })]}
            worktrees={new Map([["a", { branch: "feat/parser", path: "/workspace/a" }]])}
          />,
        )}
      />,
    );
    const rows = host.querySelectorAll<HTMLElement>('[data-testid="subagent-row"]');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.dataset.status).toBe("running");
    expect(one(host, "subagent-title")?.textContent).toBe("Add the parser");
    // The word, not only the status dot: the panel's own rule, still true through the tab.
    expect(one(host, "subagent-status")?.textContent).toBe("Running");
    expect(one(host, "subagent-branch")?.textContent).toContain("feat/parser");
    // A row means the empty explanation is gone, not shown alongside it.
    expect(one(host, "subagents-empty")).toBeNull();
  });
});

describe("App supplies the agents body", () => {
  it("builds an agents body from the SubagentsPanel over the chat's own tree", () => {
    // `App` boots a kernel and cannot be rendered here (see tests/app-wiring.test.ts); reading
    // the body map is the observable seam it has. Stated plainly: this proves the wiring is
    // written, not that React rendered it.
    const agentsBody = /agents:\s*\(\s*<SubagentsPanel\b([^]*?)\/>\s*\)\s*,/.exec(appSource);
    expect(agentsBody).not.toBeNull();
    const props = agentsBody?.[1] ?? "";
    // The tree is the host's snapshot, not a local copy or a placeholder array.
    expect(props).toMatch(/tree=\{chat\.subagentTree\}/);
    expect(props).toMatch(/worktrees=\{chat\.subagentWorktrees\}/);
    // §14.2/§14.3 need the events themselves: a tree alone can only ever show a count.
    expect(props).toMatch(/activity=\{chat\.subagentActivity\}/);
    expect(props).toMatch(/capacity=\{chat\.subagentCounts\}/);
    // §14's unavailable notice is still driven by the delegation preference, not hard-coded.
    expect(props).toMatch(/unavailableReason=\{/);
    // …and the reason appears only when delegation is *off*: `delegationEnabled ? null : "…"`.
    // Asserting only that the prop is wired would let an inverted ternary (a notice shown while
    // delegation works, and none when it is off) pass, which is the mistake worth catching.
    expect(props).toMatch(/delegationEnabled\s*\?\s*null\s*:\s*"Delegation is switched off/);

    // And the map is the one the inspector renders, with the tab read from (and written back
    // to) the preferences — otherwise the body exists and is never shown, or its selection is
    // never persisted.
    expect(appSource).toMatch(/bodies=\{inspectorBodies\}/);
    expect(appSource).toMatch(/tab=\{preferences\.inspectorTab\}/);
    expect(appSource).toMatch(/updatePreferences\(\{ inspectorTab: tab \}\)/);
    // `inspectorBodies` is a single object literal whose keys are the tab kinds; if the agents
    // key were missing the inspector would render an empty wrapper for that tab.
    expect(/const inspectorBodies = \{([^]*?)\n  \};/.exec(appSource)?.[1] ?? "").toContain("agents:");
  });

  it("hides cancel until a session host exists, so the button is never offered with nothing behind it", () => {
    const agentsBody = /agents:\s*\(\s*<SubagentsPanel\b([^]*?)\/>\s*\)\s*,/.exec(appSource);
    const props = agentsBody?.[1] ?? "";
    // `chat.subagents` is null until the first turn builds the session's host. Offering cancel
    // then would be a button that does nothing; the guard is the ternary below.
    expect(props).toMatch(/onCancel=\{\s*chat\.subagents === null\s*\?\s*undefined\s*:/);
    expect(props).toContain("void chat.subagents?.cancel(taskId)");
  });
});

describe("App supplies the instruct control (§14.5)", () => {
  it("wires onInstruct through the host, omitted on the same null-session guard as cancel", () => {
    const props = /agents:\s*\(\s*<SubagentsPanel\b([^]*?)\/>\s*\)\s*,/.exec(appSource)?.[1] ?? "";
    // The guard is the same ternary, in the same direction: an inverted one would offer instruct with no
    // host (a control that always fails) and hide it whenever a host exists.
    expect(props).toMatch(/onInstruct=\{\s*chat\.subagents === null\s*\?\s*undefined\s*:/);
    // …and it calls the host's own `instruct`, not a local copy of the rule.
    expect(props).toContain("chat.subagents?.instruct(taskId, instruction)");
    // The refusal reason is reported, so the panel can display it: a swallowed refusal would be
    // indistinguishable from a delivered instruction.
    expect(props).toMatch(/if \(!outcome\.ok\) return \{ ok: false as const, reason: outcome\.reason \};/);
    // An acceptance is now a real delivery, so it carries no notice. Asserting the *absence* is the point:
    // the previous version required a "Nothing delivers it yet" notice, which `feat/prd09-instruction-delivery`
    // made false. A stale sentence would be worse than none, so a regression that re-adds one fails here.
    expect(props).toContain("return { ok: true as const };");
    expect(props).not.toContain("Nothing delivers it");
  });
});
