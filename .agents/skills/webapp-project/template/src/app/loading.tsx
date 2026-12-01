import { LoadingState } from "@/components/shared/loading-state";

/**
 * Root-level suspense fallback. Route groups override this with their own
 * skeleton so the page never flashes a full-screen spinner after hydration.
 */
export default function RootLoading() {
  return (
    <div className="grid min-h-dvh place-items-center px-4 py-16" role="status" aria-live="polite">
      <LoadingState label="Loading…" />
    </div>
  );
}
