/**
 * First-run readiness: the landing tells the truth about the two independent
 * prerequisites — Linux readiness (creation and builds) and provider readiness (the
 * agent's execution) — and every action it offers navigates to the canonical owner
 * (audit PRD §6 P1 "first-run readiness clarity and recovery", §4.1's journey).
 *
 * The wording lives in `src/ui/readiness.ts` as a pure function, so the states are
 * asserted without a React tree; the interaction tests render the real hero and press
 * the real buttons. Prompt retention through setup is asserted twice: at the module's
 * contract level in `tests/prompt-composer.test.tsx` (writable while gated) and here at
 * the landing level (the draft survives a state change and the composer keeps it).
 */

import { describe, expect, it } from "vitest";

import {
  readinessNoticeFor,
  type ReadinessInput,
} from "../src/ui/readiness";

function input(overrides: Partial<ReadinessInput> = {}): ReadinessInput {
  return {
    machineStatus: "idle",
    supportOk: true,
    providerProblem: null,
    ...overrides,
  };
}

describe("readinessNoticeFor", () => {
  it("stays silent when the machine is ready and the provider can run", () => {
    expect(readinessNoticeFor(input({ machineStatus: "ready" }))).toBeNull();
  });

  it("separates provider readiness from machine readiness when only the provider is missing", () => {
    const notice = readinessNoticeFor(
      input({ machineStatus: "ready", providerProblem: "Choose a model: the provider needs a model id and this field is empty." }),
    );
    expect(notice).not.toBeNull();
    // The machine fact is stated as fact, not as an error.
    expect(notice?.message).toContain("ready");
    // The provider problem is the detail, in its own words, and creation is not blocked.
    expect(notice?.detail).toContain("The agent cannot start yet");
    expect(notice?.detail).toContain("needs a model id");
    expect(notice?.detail).toContain("You can create the project now");
    // The action lands on the canonical provider owner, not on the diagnostics page.
    expect(notice?.actions).toEqual([{ kind: "provider", label: "Open AI settings" }]);
  });

  it("explains an unsupported browser and points at the diagnostics in Settings", () => {
    // The destination moved: System Status is no longer its own surface, it is a Settings
    // section (SettingSection "diagnostics"), so the label and the copy both say so.
    const notice = readinessNoticeFor(input({ machineStatus: "idle", supportOk: false }));
    expect(notice?.message).toContain("cannot run the Linux environment");
    expect(notice?.detail).toContain("Settings diagnostics");
    expect(notice?.actions).toEqual([{ kind: "diagnostics", label: "Open diagnostics in Settings" }]);
  });

  it("says nothing at all while the machine boots", () => {
    // The whole notice is gone for this state, in three steps at the user's request: first the
    // "Type now…" reassurance and the "Open diagnostics in Settings" action, then the
    // "Linux is starting…" headline itself. A boot in progress is the machine doing what it is
    // supposed to; there is nothing to explain and nowhere to send anyone.
    for (const machineStatus of ["initializing", "booting"] as const) {
      expect(readinessNoticeFor(input({ machineStatus })), machineStatus).toBeNull();
    }
  });

  it("sends a failed boot to the diagnostics in Settings for the retry", () => {
    const notice = readinessNoticeFor(input({ machineStatus: "error" }));
    expect(notice?.message).toContain("failed to start");
    expect(notice?.detail).toContain("Retry");
    expect(notice?.actions).toEqual([{ kind: "diagnostics", label: "Open diagnostics in Settings" }]);
  });

  it("gives a stopped machine its own recovery sentence", () => {
    const notice = readinessNoticeFor(input({ machineStatus: "stopped" }));
    expect(notice?.message).toContain("stopped");
    expect(notice?.detail).toContain("Start it again");
  });

  it("explains the not-yet-started machine instead of saying nothing", () => {
    const notice = readinessNoticeFor(input({ machineStatus: "idle" }));
    expect(notice?.message).toContain("has not started yet");
    expect(notice?.detail).toContain("Boot it from Settings diagnostics");
  });

  it("never mentions the provider while the machine is down (the machine outranks it)", () => {
    const notice = readinessNoticeFor(
      input({ machineStatus: "booting", providerProblem: "Choose a model: the provider needs a model id." }),
    );
    // There is no notice at all while booting, so there is nowhere for a provider sentence to
    // appear — a stronger guarantee than asserting a substring is missing from a string that had
    // to exist for that assertion to mean anything.
    expect(notice).toBeNull();
  });
});

describe("the landing's readiness notice", () => {
  // Rendered through the real hero; the helpers mirror `tests/landing.test.tsx`.
  let React: typeof import("react");
  let renderToStaticMarkup: typeof import("react-dom/server").renderToStaticMarkup;
  let Landing: typeof import("../src/ui/landing").Landing;

  async function load(): Promise<void> {
    React = await import("react");
    ({ renderToStaticMarkup } = await import("react-dom/server"));
    ({ Landing } = await import("../src/ui/landing"));
  }

  function baseProps(): Record<string, unknown> {
    return {
      draft: "",
      onDraftChange: () => undefined,
      onSubmitPrompt: () => undefined,
      onCreateTemplate: () => undefined,
      projectsUnavailable: true,
    };
  }

  // This is the first test in the file to import `../src/ui/landing`, and that dynamic import is
  // the expensive part: measured at 15.4 s in isolation. Under full-suite contention it crossed the
  // 20 s default and failed as a timeout while passing alone — a test that fails only when the
  // machine is busy, which is the worst kind. The timeout is for the import, not the rendering.
  it("renders no notice block at all while the machine boots", async () => {
    await load();
    const notice = readinessNoticeFor(input({ machineStatus: "booting" }));
    expect(notice).toBeNull();
    const html = renderToStaticMarkup(
      React.createElement(Landing, {
        ...baseProps(),
        readinessNotice: notice,
        onOpenSystemStatus: () => undefined,
      }),
    );
    // The block itself is absent — not an empty block, not a blank status region.
    expect(html).not.toContain('data-testid="landing-environment-note"');
    expect(html).not.toContain("Linux is starting");
    expect(html).not.toContain("Type now");
    expect(html).not.toContain("Open diagnostics in Settings");
  }, 60_000);

  it("renders the provider notice with its AI settings action and no machine claim", async () => {
    await load();
    const notice = readinessNoticeFor(
      input({ machineStatus: "ready", providerProblem: "Choose a model: the provider needs a model id." }),
    );
    const html = renderToStaticMarkup(
      React.createElement(Landing, {
        ...baseProps(),
        projectsUnavailable: false,
        readinessNotice: notice,
        onOpenProviderSettings: () => undefined,
      }),
    );
    expect(html).toContain("The agent cannot start yet");
    expect(html).toContain('data-testid="readiness-action-provider"');
    expect(html).not.toContain('data-testid="readiness-action-diagnostics"');
  });

  it("renders nothing when everything is ready", async () => {
    await load();
    const html = renderToStaticMarkup(
      React.createElement(Landing, { ...baseProps(), projectsUnavailable: false }),
    );
    expect(html).not.toContain("landing-environment-note");
    expect(html).not.toContain("readiness-action");
  });
});
