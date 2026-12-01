import type { Metadata } from "next";
import Link from "next/link";
import { SearchX } from "lucide-react";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export const metadata: Metadata = {
  title: "Page not found",
  // A missing route must never be indexed.
  robots: { index: false, follow: false },
};

/**
 * Rendered whenever a route segment calls `notFound()`. It deliberately leaks no
 * information about whether the missing thing exists in another tenant.
 */
export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center px-4 py-16">
      <EmptyState
        icon={<SearchX className="size-6" aria-hidden="true" />}
        title="We couldn't find that page"
        description="The link may be broken, or the workspace you're looking for may have been removed or renamed."
        action={
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button asChild>
              <Link href="/dashboard">Back to dashboard</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/">Go home</Link>
            </Button>
          </div>
        }
      />
    </main>
  );
}
