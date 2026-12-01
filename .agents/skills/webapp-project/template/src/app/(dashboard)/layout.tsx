import Link from "next/link";
import { eq } from "drizzle-orm";

import { OrgSwitcher } from "@/components/layout/org-switcher";
import { UserNav } from "@/components/layout/user-nav";
import { db } from "@/db";
import { memberships, organisations } from "@/db/schema";
import { requireSession } from "@/server/auth/session";
import type { SessionUser } from "@/types";

/**
 * Chrome for every signed-in route.
 *
 * The layout — not each page — proves there is a session, and it loads the
 * organisation list once so the switcher never has to fetch it client-side.
 * Organisation-scoped navigation lives in `[orgSlug]/layout.tsx`, because only
 * that segment knows which tenant is active.
 */
export default async function DashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Redirects to the sign-in page when there is no valid session.
  const session = await requireSession();

  const organisationOptions = await db
    .select({
      id: organisations.id,
      name: organisations.name,
      slug: organisations.slug,
    })
    .from(memberships)
    .innerJoin(organisations, eq(organisations.id, memberships.organisationId))
    .where(eq(memberships.userId, session.user.id))
    .orderBy(organisations.name);

  const user: SessionUser = {
    id: session.user.id,
    name: session.user.name,
    email: session.user.email,
    image: session.user.image ?? null,
  };

  return (
    <div className="flex min-h-dvh flex-col bg-muted/20">
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-7xl items-center gap-3 px-4 sm:px-6">
          <Link href="/dashboard" className="flex items-center gap-2 font-semibold tracking-tight">
            <span
              aria-hidden="true"
              className="grid size-8 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-foreground"
            >
              A
            </span>
            <span className="hidden sm:inline">Acme</span>
          </Link>

          <span aria-hidden="true" className="mx-1 h-6 w-px bg-border" />

          <OrgSwitcher organisations={organisationOptions} />

          <div className="ml-auto flex items-center gap-2">
            <UserNav user={user} />
          </div>
        </div>
      </header>

      <main className="flex-1">{children}</main>
    </div>
  );
}
