"use client";

import { useState } from "react";

import { authErrorMessage, readAuthError, signInWithProvider } from "@/server/auth/client";
import type { SocialProviderId, SocialProviderSummary } from "@/server/auth/providers";

import { ProviderIcon } from "./provider-icon";

export interface SocialButtonsProps {
  /**
   * Providers enabled in the current environment. Passed in by a server
   * component: the browser must never decide which secrets are configured.
   */
  providers: readonly SocialProviderSummary[];
  /** Where to land after a successful callback. */
  callbackURL?: string;
  /** Where to land when the provider returns an error. */
  errorCallbackURL?: string;
  /** Disable every button (e.g. while the page is submitting). */
  disabled?: boolean;
  className?: string;
}

/**
 * "Continue with …" buttons for every configured social provider.
 *
 * The buttons are deliberately boring: they start an OAuth redirect and hand
 * control to the provider. Session creation happens in the `/api/auth` callback,
 * never here, so there is nothing useful for a hostile script to forge.
 */
export function SocialButtons({
  providers,
  callbackURL = "/dashboard",
  errorCallbackURL = "/sign-in",
  disabled = false,
  className,
}: SocialButtonsProps) {
  const [pending, setPending] = useState<SocialProviderId | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (providers.length === 0) return null;

  async function handleSignIn(provider: SocialProviderId): Promise<void> {
    setError(null);
    setPending(provider);

    try {
      const result = await signInWithProvider(provider, {
        callbackURL,
        errorCallbackURL,
      });

      const authError = readAuthError(result);
      if (authError) {
        setError(authErrorMessage(authError));
        setPending(null);
      }
      // On success the browser is already navigating to the provider, so the
      // button intentionally stays in its pending state.
    } catch (cause) {
      setError(authErrorMessage(cause));
      setPending(null);
    }
  }

  return (
    <div className={className}>
      <div
        role="group"
        aria-label="Continue with a social account"
        aria-busy={pending !== null}
        className="grid gap-2 sm:grid-cols-2"
      >
        {providers.map((provider) => {
          const isPending = pending === provider.id;

          return (
            <button
              key={provider.id}
              type="button"
              onClick={() => void handleSignIn(provider.id)}
              disabled={disabled || pending !== null}
              aria-label={`Continue with ${provider.label}`}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md border border-input bg-background px-3 text-sm font-medium shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isPending ? (
                <span
                  aria-hidden="true"
                  className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent"
                />
              ) : (
                <ProviderIcon provider={provider.id} label={provider.label} />
              )}
              <span>{provider.label}</span>
            </button>
          );
        })}
      </div>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
