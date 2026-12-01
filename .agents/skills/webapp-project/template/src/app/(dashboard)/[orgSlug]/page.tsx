import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, FolderKanban, Plus } from "lucide-react";
import { and, count, desc, eq } from "drizzle-orm";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { db } from "@/db";
import { memberships, organisations, projects } from "@/db/schema";
import { requireSession } from "@/server/auth/session";

export const metadata: Metadata = {
  title: "Overview",
};

/**
 * Organisation overview: a read-only summary built from four scoped queries.
 * Every query filters on the organisation id resolved from the slug — nothing is
 * loaded and then filtered in memory.
 */
export default async function OrganisationOverviewPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;
  const session = await requireSession();

  const organisationRows = await db
    .select({
      id: organisations.id,
      name: organisations.name,
      slug: organisations.slug,
      createdAt: organisations.createdAt,
    })
    .from(organisations)
    .where(eq(organisations.slug, orgSlug))
    .limit(1);

  const organisation = organisationRows[0];
  if (!organisation) {
    notFound();
  }

  const [roleRows, statusRows, memberRows, recentProjects] = await Promise.all([
    db
      .select({ role: memberships.role })
      .from(memberships)
      .where(
        and(
          eq(memberships.organisationId, organisation.id),
          eq(memberships.userId, session.user.id),
        ),
      )
      .limit(1),
    db
      .select({ status: projects.status, value: count() })
      .from(projects)
      .where(eq(projects.organisationId, organisation.id))
      .groupBy(projects.status),
    db
      .select({ value: count() })
      .from(memberships)
      .where(eq(memberships.organisationId, organisation.id)),
    db
      .select({
        id: projects.id,
        name: projects.name,
        status: projects.status,
        updatedAt: projects.updatedAt,
      })
      .from(projects)
      .where(eq(projects.organisationId, organisation.id))
      .orderBy(desc(projects.updatedAt))
      .limit(5),
  ]);

  const role = roleRows[0]?.role;
  const projectCount = statusRows.reduce((total, row) => total + row.value, 0);
  const memberCount = memberRows[0]?.value ?? 0;
  const base = `/${organisation.slug}`;

  const dateFormatter = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

  return (
    <div className="space-y-8">
      <PageHeader
        title={organisation.name}
        description={`Workspace created ${dateFormatter.format(organisation.createdAt)}. Everything below is scoped to this organisation.`}
      />

      <section aria-label="Summary" className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Projects</CardDescription>
            <CardTitle className="text-3xl tabular-nums">{projectCount}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Members</CardDescription>
            <CardTitle className="text-3xl tabular-nums">{memberCount}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Your role</CardDescription>
            <CardTitle className="text-3xl capitalize">{role ?? "member"}</CardTitle>
          </CardHeader>
        </Card>
      </section>

      {statusRows.length > 0 ? (
        <section aria-labelledby="status-heading" className="space-y-3">
          <h2 id="status-heading" className="text-sm font-medium text-muted-foreground">
            Projects by status
          </h2>
          <ul className="flex flex-wrap gap-2">
            {statusRows.map((row) => (
              <li key={row.status}>
                <Badge variant="outline" className="gap-2 capitalize">
                  {row.status}
                  <span className="tabular-nums text-muted-foreground">{row.value}</span>
                </Badge>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="recent-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="recent-heading" className="text-sm font-medium text-muted-foreground">
            Recently updated
          </h2>
          <Button asChild variant="ghost" size="sm">
            <Link href={`${base}/projects`}>
              All projects
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </Button>
        </div>

        {recentProjects.length === 0 ? (
          <EmptyState
            icon={<FolderKanban className="size-6" aria-hidden="true" />}
            title="No projects yet"
            description="Projects are how work is grouped inside this organisation. Create the first one to get started."
            action={
              <Button asChild>
                <Link href={`${base}/projects/new`}>
                  <Plus className="size-4" aria-hidden="true" />
                  New project
                </Link>
              </Button>
            }
          />
        ) : (
          <Card>
            <CardContent className="divide-y divide-border p-0">
              {recentProjects.map((project) => (
                <Link
                  key={project.id}
                  href={`${base}/projects/${project.id}`}
                  className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:outline-none"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium">{project.name}</p>
                    <p className="text-xs text-muted-foreground">
                      Updated {dateFormatter.format(project.updatedAt)}
                    </p>
                  </div>
                  <Badge variant="secondary" className="shrink-0 capitalize">
                    {project.status}
                  </Badge>
                </Link>
              ))}
            </CardContent>
          </Card>
        )}
      </section>
    </div>
  );
}
