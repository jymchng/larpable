"use client";

import { useEffect } from "react";
import Link from "next/link";

import { ErrorState } from "@/components/shared/error-state";
import { Button } from "@/components/ui/button";

/**
 * Route-level error boundary. It must be a Client Component, and it must never
 * render the raw error message: those strings routinely contain SQL fragments,
 * tokens or other tenants' identifiers. Only the digest is safe to show.
 */
export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Unhandled route error", { digest: error.digest });
  }, [error]);

  return (
    <div className="grid min-h-dvh place-items-center px-4 py-16">
      <div className="w-full max-w-md space-y-6 text-center">
        <ErrorState
          title="Something went wrong"
          description="This page failed to load. Retrying usually helps; if it keeps happening, contact support with the reference below."
          onRetry={reset}
        />

        {error.digest ? (
          <p className="text-xs text-muted-foreground">
            Reference: <span className="font-mono">{error.digest}</span>
          </p>
        ) : null}

        <div className="flex justify-center">
          <Button asChild variant="outline">
            <Link href="/dashboard">Back to dashboard</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
