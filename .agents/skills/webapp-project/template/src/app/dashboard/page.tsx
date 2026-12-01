import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, Building2 } from "lucide-react";
import { eq } from "drizzle-orm";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { db } from "@/db";
import { memberships, organisations } from "@/db/schema";
import { requireSession } from "@/server/auth/session";

export const metadata: Metadata = {
  title: "Your workspaces",
};

/**
 * Landing route after sign-in.
 *
 * It is deliberately organisation-free: the tenant slug is always resolved on
 * the server from the session's memberships, never taken from user input. A user
 * with a single organisation never sees this page at all.
 */
export default async function DashboardPage() {
  const session = await requireSession();

  const workspaces = await db
    .select({
      id: organisations.id,
      name: organisations.name,
      slug: organisations.slug,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(organisations, eq(organisations.id, memberships.organisationId))
    .where(eq(memberships.userId, session.user.id))
    .orderBy(organisations.name);

  const onlyWorkspace = workspaces[0];
  if (workspaces.length === 1 && onlyWorkspace) {
    redirect(`/${onlyWorkspace.slug}`);
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 lg:py-14">
      <PageHeader
        title="Your workspaces"
        description="Pick an organisation to continue. Projects, members and billing are always scoped to one workspace."
      />

      {workspaces.length === 0 ? (
        <div className="mt-8">
          <EmptyState
            icon={<Building2 className="size-6" aria-hidden="true" />}
            title="You're not a member of any organisation yet"
            description="Ask an owner of the workspace you need to invite you. Once your invitation is accepted it will appear here."
          />
        </div>
      ) : (
        <ul className="mt-8 grid gap-4 sm:grid-cols-2">
          {workspaces.map((workspace) => (
            <li key={workspace.id}>
              <Link
                href={`/${workspace.slug}`}
                className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <Card className="h-full transition-colors group-hover:border-primary/60 group-hover:bg-accent/40">
                  <CardHeader>
                    <div className="flex items-start justify-between gap-3">
                      <CardTitle className="text-base">{workspace.name}</CardTitle>
                      <Badge variant="secondary" className="capitalize">
                        {workspace.role}
                      </Badge>
                    </div>
                    <CardDescription className="flex items-center gap-1.5">
                      <span className="truncate font-mono text-xs">/{workspace.slug}</span>
                      <ArrowRight
                        className="size-3.5 shrink-0 transition-transform group-hover:translate-x-0.5"
                        aria-hidden="true"
                      />
                    </CardDescription>
                  </CardHeader>
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
