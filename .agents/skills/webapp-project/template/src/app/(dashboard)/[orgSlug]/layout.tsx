import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";

import { AppSidebar } from "@/components/layout/app-sidebar";
import { db } from "@/db";
import { organisations } from "@/db/schema";
import { requireOrganisationAccess } from "@/server/auth/authorisation";
import { requireSession } from "@/server/auth/session";
import type { NavItem } from "@/types";

export type OrganisationLayoutProps = {
  children: React.ReactNode;
  // Next 15: dynamic route params are async.
  params: Promise<{ orgSlug: string }>;
};

/**
 * Tenant boundary for every `/[orgSlug]/**` route.
 *
 * `requireOrganisationAccess` is called here so a signed-in user can never reach
 * a page for an organisation they do not belong to — even if a page forgets to
 * scope its own query. A missing organisation is a 404, not a 403: confirming
 * that a slug exists in another tenant is itself a leak.
 */
export default async function OrganisationLayout({
  children,
  params,
}: OrganisationLayoutProps) {
  const { orgSlug } = await params;

  // Redirects to sign-in when there is no valid session…
  await requireSession();
  // …and 404s for a slug this user has no membership in, before any tenant
  // data is read.
  await requireOrganisationAccess(orgSlug);

  const rows = await db
    .select({ slug: organisations.slug })
    .from(organisations)
    .where(eq(organisations.slug, orgSlug))
    .limit(1);

  const organisation = rows[0];
  if (!organisation) {
    notFound();
  }

  const base = `/${organisation.slug}`;
  const navItems: NavItem[] = [
    { href: base, label: "Overview", icon: "LayoutDashboard", exact: true },
    { href: `${base}/projects`, label: "Projects", icon: "FolderKanban" },
    { href: `${base}/settings`, label: "Settings", icon: "Settings" },
    { href: `${base}/billing`, label: "Billing", icon: "CreditCard" },
  ];

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row lg:gap-10 lg:py-10">
      <AppSidebar items={navItems} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
