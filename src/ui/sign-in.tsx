/**
 * The workspace's sign-in screen — a whole surface, not a modal.
 *
 * WHY IT IS A SURFACE
 * -------------------
 * The workspace is gated (the landing page, Projects and Connectors stay public), and a gate
 * that opens over a page the visitor cannot use is a gate that says "you are missing something"
 * while showing them the thing they are missing. So the workspace surface *is* this screen
 * until an account exists: one heading, one paragraph that says why they are here, one button.
 *
 * WHY THE BUTTON CAN BE DISABLED
 * ------------------------------
 * The service reports which providers it can actually start (`GET /auth/providers`), and a
 * fresh deployment answers `available: false` for Google until its credentials exist. An enabled
 * button in that state navigates to `503 google_not_configured` in the browser and the visitor
 * sees a JSON error from a service they did not know existed. So the button is disabled *with
 * the reason in words* (`sign-in-unavailable`), and the page says who can fix it. That is not a
 * worse experience than a button that fails — it is the same information, before the trip.
 *
 * Provider availability is not cached against the service's opinion: if the list could not be
 * read at all the page says so and offers to read it again, rather than guessing either way.
 *
 * ACCESSIBILITY
 * -------------
 * This is the first thing a locked-out visitor sees, so: a real `<h1>`, a real `<button>` (not a
 * link styled as one — there is no address to link to until the service answers), the error in
 * an `aria-live="polite"` region so a screen reader hears a refused attempt without the page
 * having to move focus, and the app's own ring (`focus-visible:ring-[3px] ring-ring/50`, the same
 * one `Button` and every page control use).
 */

import type { ReactNode } from "react";

import { Button } from "@/ui/components/button";
import { cn } from "@/lib/utils";
import type { AuthState, ProviderState } from "@/ui/use-auth";

export interface SignInProps {
  /** What the service says it can offer; `loading` and `failed` both have their own copy. */
  providers: ProviderState;
  /** The last failure, in words — a refused callback, an expired code, an unreachable service. */
  error: string | null;
  /** True while a sign-in is in flight (the exchange or the redirect), to stop a double press. */
  busy?: boolean;
  onSignIn: () => void;
  /** Re-read the provider list after a failed read. */
  onRefreshProviders?: () => void;
  /** Shown when the visitor is signed in but looking at this screen anyway; unused by the gate. */
  signedInAs?: string | null;
  className?: string;
}

/** The Google mark, drawn rather than fetched: the page must render with no network at all. */
function GoogleMark(): ReactNode {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true" focusable="false" className="size-4">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.81.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"
      />
      <path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z" />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59C13.46.89 11.42 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"
      />
    </svg>
  );
}

/** The GitHub mark, for the row that says "coming soon". */
function GithubMark(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" className="size-4">
      <path
        fill="currentColor"
        d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.93-.89-1.18-.89-1.18-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.23 1.88.88 2.34.67.07-.52.28-.88.5-1.08-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.03 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.55.74.55 1.5v2.22c0 .21.14.46.55.38A8 8 0 0 0 8 0Z"
      />
    </svg>
  );
}

/** The GitHub row, advertised by the service and not usable yet. */
function ComingSoon(): ReactNode {
  return (
    <p data-testid="sign-in-github" className="text-muted-foreground flex items-center gap-2 text-[12.5px]">
      <GithubMark />
      <span>Sign in with GitHub</span>
      <span className="border-border rounded-full border px-1.5 py-0.5 text-[10.5px] tracking-wide uppercase">
        coming soon
      </span>
    </p>
  );
}

/**
 * Whether the Google row can be pressed, and which words say why not.
 *
 * Returns a discriminated value rather than a boolean plus a message: a `disabled` button with
 * no explanation is the state this whole module exists to avoid, so the reason is not optional.
 */
export type GoogleAvailability =
  | { kind: "available" }
  | { kind: "unavailable"; reason: string }
  | { kind: "not-advertised" };

export function googleAvailability(providers: ProviderState): GoogleAvailability {
  if (providers.status === "loading") return { kind: "unavailable", reason: "Checking which sign-in methods this deployment offers…" };
  if (providers.status === "failed") return { kind: "unavailable", reason: providers.message };
  const google = providers.providers.find((provider) => provider.id === "google");
  if (google === undefined) {
    return {
      kind: "not-advertised",
    };
  }
  if (google.available) return { kind: "available" };
  return {
    kind: "unavailable",
    reason:
      "Google sign-in is not set up on this deployment yet, so no account can be used here. Whoever runs this site has to add Google credentials.",
  };
}

/**
 * The one sentence the sidebar's Login row shows while sign-in cannot start, or null when it
 * can.
 *
 * Deliberately shorter than the sign-in screen's paragraph: a sidebar row's hint is a tooltip,
 * not a page. It still names who can fix it, because the visitor cannot — a disabled row that
 * says only "unavailable" reads as a bug in the app.
 */
export function signInUnavailableFor(providers: ProviderState): string | null {
  const availability = googleAvailability(providers);
  if (availability.kind === "available") return null;
  if (availability.kind === "not-advertised") return "The account service offers no sign-in method.";
  if (providers.status === "loading") return "Checking whether sign-in is available…";
  if (providers.status === "failed") return providers.message;
  return "Google sign-in is not configured on this deployment yet.";
}

export function SignIn({
  providers,
  error,
  busy = false,
  onSignIn,
  onRefreshProviders,
  signedInAs = null,
  className,
}: SignInProps): ReactNode {
  const availability = googleAvailability(providers);
  const disabled = availability.kind !== "available" || busy;
  // Ids are stable strings, not `useId`: the page is one per document, and a test asserting the
  // `aria-describedby` link is worth more than support for two of them side by side.
  const unavailableId = "sign-in-unavailable";
  const descriptionId = availability.kind === "available" ? undefined : unavailableId;

  return (
    <div
      data-testid="sign-in"
      aria-label="Sign in"
      className={cn("min-h-0 flex-1 overflow-y-auto", className)}
    >
      <div className="mx-auto flex w-full max-w-md flex-col px-4 pt-10 pb-16 max-lg:pt-6">
        <h1 className="d-display text-foreground text-[1.55rem]">Sign in to use the workspace</h1>
        <p className="text-muted-foreground mt-2 max-w-[46ch] text-[13px]">
          The workspace runs a Linux machine and an agent on it, and it keeps your projects in an
          account rather than in this browser. Browsing the landing page, Projects and Connectors
          needs no account.
        </p>

        <div className="border-border mt-6 rounded-xl border p-4">
          {signedInAs === null ? null : (
            <p className="text-muted-foreground mb-3 text-[12.5px]">
              Signed in as <span className="text-foreground font-medium">{signedInAs}</span>.
            </p>
          )}

          <Button
            type="button"
            data-testid="sign-in-google"
            variant="default"
            size="lg"
            onClick={onSignIn}
            disabled={disabled}
            aria-busy={busy}
            {...(descriptionId === undefined ? {} : { "aria-describedby": descriptionId })}
            className="w-full justify-center gap-2"
          >
            <GoogleMark />
            {busy ? "Signing in…" : "Continue with Google"}
          </Button>

          {availability.kind === "available" ? null : (
            <p
              id={unavailableId}
              data-testid="sign-in-unavailable"
              className="text-muted-foreground mt-2.5 text-[12.5px]"
            >
              {availability.kind === "not-advertised"
                ? "The account service does not offer Google sign-in, so there is no way in from this page."
                : availability.reason}
            </p>
          )}

          {availability.kind === "unavailable" && providers.status === "failed" && onRefreshProviders !== undefined ? (
            <Button
              type="button"
              data-testid="sign-in-retry-providers"
              variant="outline"
              size="sm"
              onClick={onRefreshProviders}
              className="mt-2.5"
            >
              Check again
            </Button>
          ) : null}

          <div className="border-border mt-4 border-t pt-3">
            <ComingSoon />
          </div>
        </div>

        {/* The error region exists in every render, so a screen reader already knows where to
            listen when a refused sign-in lands. */}
        <div aria-live="polite" className="mt-3 min-h-0">
          {error === null ? null : (
            <p data-testid="sign-in-error" className="text-destructive text-[12.5px]">
              {error}
            </p>
          )}
        </div>

        <p className="text-muted-foreground mt-6 text-[11.5px]">
          Signing in shares your name, email address and profile picture from Google with this
          app. The session is kept in this browser, and signing out on any device ends it there.
        </p>
      </div>
    </div>
  );
}

/**
 * The workspace's gate: the one place the account state decides what the workspace surface is.
 *
 * It is a component rather than an `if` inside `App` for one reason that matters more than
 * tidiness: `App` boots a Linux kernel and cannot be rendered in a test (see
 * `tests/app-wiring.test.ts`), so a decision written inside it is a decision nothing checks.
 * As a component taking its whole input as props, the four states are asserted directly, and
 * `App`'s only remaining job is the one line that passes `useAuth()` in.
 *
 * The public surfaces are deliberately *not* gated: the landing page, Projects and Connectors
 * are reachable signed out, and this component is only ever mounted for `surface=workspace`.
 *
 * **Nothing that boots is behind this gate.** The machine opt-in sits above it — the landing
 * page's project creation writes into the guest's `/workspace`, so the machine is already
 * running by the time anyone presses "Continue with Google". What the gate does prevent is the
 * workspace *surface* being shown to someone with no account.
 */
/** The parts of `useAuth()` this decision reads; the rest of the hook is not its business. */
export interface WorkspaceGateAuth {
  state: AuthState;
  providers: ProviderState;
  error: string | null;
  signIn(): void;
  refreshProviders(): void;
}

export interface WorkspaceGateProps {
  auth: WorkspaceGateAuth;
  /** What to render once there is an account. */
  workspace: ReactNode;
}

export function WorkspaceGate({ auth, workspace }: WorkspaceGateProps): ReactNode {
  const { state } = auth;
  if (state.status === "signed-in") return workspace;
  if (state.status === "signing-in") {
    // Verification of a stored token, or the moment before the redirect. A blank pane here
    // would read as a broken page; a sign-in screen with a disabled button would read as "you
    // are not signed in", which is exactly what has not been decided yet.
    return (
      <div data-testid="sign-in-verifying" aria-live="polite" className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-md px-4 pt-10">
          <p className="text-muted-foreground text-[13px]">Checking your session…</p>
        </div>
      </div>
    );
  }
  return (
    <SignIn
      providers={auth.providers}
      error={auth.error}
      onSignIn={auth.signIn}
      onRefreshProviders={auth.refreshProviders}
    />
  );
}
