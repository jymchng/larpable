// @vitest-environment jsdom
/**
 * The sign-in screen and the workspace gate.
 *
 * "The workspace shows the sign-in screen when signed out" is the whole feature, so it is
 * asserted by rendering the gate with each of the four account states and looking at what is in
 * the document — not by reading `App.tsx`. `App` itself cannot be rendered here (it boots a
 * kernel, as `tests/app-wiring.test.ts` documents), so the gate is a component with the
 * decision inside it and `App`'s only part in it is one line, asserted at the end of this file
 * against the source.
 *
 * The sign-in screen's disabled state is checked with a real `disabled` attribute and a real
 * explanation, because "a button that leads to a JSON error page" is the failure it exists to
 * prevent.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppShell } from "@/ui/app-shell";
import { SignIn, WorkspaceGate, googleAvailability, signInUnavailableFor, type WorkspaceGateAuth } from "@/ui/sign-in";
import type { AuthState, ProviderState } from "@/ui/use-auth";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const root = resolve(import.meta.dirname, "../..");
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

function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  mounted = createRoot(container);
  act(() => {
    mounted!.render(node);
  });
}

const READY: ProviderState = {
  status: "ready",
  configured: true,
  providers: [
    { id: "google", label: "Google", available: true },
    { id: "github", label: "GitHub", available: false },
  ],
};

const NOT_CONFIGURED: ProviderState = {
  status: "ready",
  configured: false,
  providers: [
    { id: "google", label: "Google", available: false },
    { id: "github", label: "GitHub", available: false },
  ],
};

const LOADING: ProviderState = { status: "loading" };
const LOAD_FAILED: ProviderState = { status: "failed", message: "The app could not reach the account service." };

function renderSignIn(overrides: Partial<React.ComponentProps<typeof SignIn>> = {}): string {
  return renderToStaticMarkup(
    <SignIn providers={READY} error={null} onSignIn={() => undefined} {...overrides} />,
  );
}

describe("the sign-in screen", () => {
  it("is a surface with a heading that says why it is there, not a coy prompt", () => {
    const html = renderSignIn();
    expect(html).toContain('data-testid="sign-in"');
    expect(html).toMatch(/<h1[^>]*>Sign in to use the workspace<\/h1>/);
    // The sentence has to name the account, because "sign in" alone is not a reason.
    expect(html).toMatch(/account/);
  });

  it("offers a real button that says the provider's name", () => {
    const html = renderSignIn();
    expect(html).toContain('data-testid="sign-in-google"');
    expect(html).toMatch(/<button[^>]*data-testid="sign-in-google"/);
    expect(html).toContain("Continue with Google");
    expect(html).not.toContain('disabled=""');
  });

  it("advertises GitHub as coming soon, disabled, because the service lists it", () => {
    const html = renderSignIn();
    expect(html).toContain('data-testid="sign-in-github"');
    expect(html).toContain("coming soon");
    expect(html).not.toContain('data-testid="sign-in-github-button"');
  });

  it("disables the Google button and explains it when the deployment has no credentials", () => {
    const html = renderSignIn({ providers: NOT_CONFIGURED });
    expect(html).toMatch(/data-testid="sign-in-google"[^>]*disabled/);
    expect(html).toContain('data-testid="sign-in-unavailable"');
    expect(html).toContain("not set up on this deployment yet");
    // The disabled button is described by that paragraph, so the reason is announced with it.
    expect(html).toContain('aria-describedby="sign-in-unavailable"');
  });

  it("does not claim a failure while it is still checking", () => {
    const html = renderSignIn({ providers: LOADING });
    expect(html).toMatch(/data-testid="sign-in-google"[^>]*disabled/);
    expect(html).toContain("Checking which sign-in methods");
    expect(html).not.toContain("not set up");
  });

  it("offers to read the provider list again after a failed read, instead of guessing", () => {
    const onRefresh = vi.fn();
    mount(<SignIn providers={LOAD_FAILED} error={null} onSignIn={() => undefined} onRefreshProviders={onRefresh} />);
    expect(container!.textContent).toContain("could not reach the account service");
    expect(container!.textContent).not.toContain("not set up");
    const retry = container!.querySelector<HTMLButtonElement>('[data-testid="sign-in-retry-providers"]')!;
    act(() => retry.click());
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows a refused sign-in in a live region, and nothing at all when there is none", () => {
    const html = renderSignIn({ error: "That sign-in has already been used or has expired." });
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('data-testid="sign-in-error"');
    expect(html).toContain("already been used or has expired");

    // The region exists with no error, so a refusal later has somewhere already announced.
    expect(renderSignIn()).toContain('aria-live="polite"');
    expect(renderSignIn()).not.toContain('data-testid="sign-in-error"');
  });

  it("fires the sign-in action from the button", () => {
    const onSignIn = vi.fn();
    mount(<SignIn providers={READY} error={null} onSignIn={onSignIn} />);
    const button = container!.querySelector<HTMLButtonElement>('[data-testid="sign-in-google"]')!;
    act(() => button.click());
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it("does not fire while busy, and says what is happening", () => {
    const onSignIn = vi.fn();
    mount(<SignIn providers={READY} error={null} busy onSignIn={onSignIn} />);
    const button = container!.querySelector<HTMLButtonElement>('[data-testid="sign-in-google"]')!;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.textContent).toContain("Signing in");
    act(() => button.click());
    expect(onSignIn).not.toHaveBeenCalled();
  });

  it("keeps the app's focus ring on the one control that matters", () => {
    // The house ring — every page control carries it, and this is the first control a locked-out
    // visitor can reach with a keyboard.
    const html = renderSignIn();
    expect(html).toMatch(/focus-visible:ring-\[3px\]/);
  });
});

describe("googleAvailability", () => {
  it("distinguishes 'not offered' from 'offered but not configured'", () => {
    expect(googleAvailability(READY).kind).toBe("available");
    expect(googleAvailability(NOT_CONFIGURED).kind).toBe("unavailable");
    expect(
      googleAvailability({
        status: "ready",
        configured: true,
        providers: [{ id: "github", label: "GitHub", available: false }],
      }).kind,
    ).toBe("not-advertised");
  });
});

describe("the sidebar's hint", () => {
  it("is null when sign-in can start, and a sentence naming the fix when it cannot", () => {
    expect(signInUnavailableFor(READY)).toBeNull();
    expect(signInUnavailableFor(NOT_CONFIGURED)).toMatch(/not configured on this deployment/i);
    // A hint, not the page: short enough for a tooltip, and it never claims the visitor can fix it.
    expect(signInUnavailableFor(LOAD_FAILED)).toMatch(/could not reach/i);
    expect(
      signInUnavailableFor({ status: "ready", configured: true, providers: [] }),
    ).toMatch(/no sign-in method/i);
  });
});

/* ------------------------------------------------------------------ the gate */

function gateAuth(state: AuthState, providers: ProviderState = READY): WorkspaceGateAuth {
  return { state, providers, error: state.status === "error" ? state.message : null, signIn: () => undefined, refreshProviders: () => undefined };
}

function renderGate(auth: WorkspaceGateAuth): string {
  return renderToStaticMarkup(
    <WorkspaceGate auth={auth} workspace={<div data-testid="workspace-body">the workspace</div>} />,
  );
}

describe("the workspace gate", () => {
  it("shows the sign-in screen, and not the workspace, when signed out", () => {
    const html = renderGate(gateAuth({ status: "signed-out" }));
    expect(html).toContain('data-testid="sign-in"');
    expect(html).not.toContain('data-testid="workspace-body"');
  });

  it("shows the workspace, and not the sign-in screen, when signed in", () => {
    const html = renderGate(
      gateAuth({
        status: "signed-in",
        token: "tok",
        user: { id: "u_1", email: "ada@example.com", name: "Ada", picture: null, provider: "google" },
      }),
    );
    expect(html).toContain('data-testid="workspace-body"');
    expect(html).not.toContain('data-testid="sign-in"');
  });

  it("does not claim 'signed out' while it is still deciding", () => {
    const html = renderGate(gateAuth({ status: "signing-in" }));
    expect(html).toContain('data-testid="sign-in-verifying"');
    expect(html).not.toContain('data-testid="sign-in"');
    expect(html).not.toContain('data-testid="workspace-body"');
  });

  it("shows the refusal's own sentence on the sign-in screen", () => {
    const html = renderGate(gateAuth({ status: "error", message: "You cancelled the sign-in." }));
    expect(html).toContain('data-testid="sign-in"');
    expect(html).toContain('data-testid="sign-in-error"');
    expect(html).toContain("You cancelled the sign-in.");
  });
});

describe("a ?surface=workspace visit while signed out", () => {
  it("lands on the sign-in screen inside the workspace pane, with the rest of the app intact", () => {
    // This is the whole user-visible promise: the deep link opens the workspace surface, and the
    // workspace surface is the sign-in screen. The sidebar and the public surfaces stay.
    const html = renderToStaticMarkup(
      <AppShell
        surface="workspace"
        onNavigate={() => undefined}
        sidebar={(_presentation, close) => (
          <button type="button" onClick={close}>
            Home
          </button>
        )}
        landing={<div data-testid="landing-body">landing</div>}
        projects={<div data-testid="projects-body">projects</div>}
        workspace={<WorkspaceGate auth={gateAuth({ status: "signed-out" })} workspace={<div data-testid="workspace-body" />} />}
        settings={null}
      />,
    );
    expect(html).toContain('data-surface="workspace"');
    expect(html).toContain('data-testid="sign-in"');
    expect(html).not.toContain('data-testid="workspace-body"');
    // The public surfaces are still mounted and reachable.
    expect(html).toContain('data-testid="landing-body"');
    expect(html).toContain('data-testid="projects-body"');
  });
});

describe("App mounts the gate on the workspace only", () => {
  it("passes the real useAuth() to WorkspaceGate, and gates the workspace surface with it", () => {
    // The one seam a non-browser test has with `App`: its source. Both halves are asserted, so a
    // gate added but never given real state (or a workspace passed through ungated) fails here.
    expect(appSource).toMatch(/const auth = useAuth\(\);/);
    expect(appSource).toMatch(/const workspace = <WorkspaceGate auth=\{auth\} workspace=\{workspaceSurface\} \/>;/);
    // The public surfaces are not gated: landing, projects and connectors keep their own nodes.
    expect(appSource).toMatch(/landing=\{landing\}/);
    expect(appSource).toMatch(/projects=\{projectsPage\}/);
    expect(appSource).toMatch(/connectors=\{connectorsPage\}/);
  });
});
