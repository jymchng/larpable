import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FolderKanban, Plus } from "lucide-react";
import { and, count, desc, eq } from "drizzle-orm";

import { PageHeader } from "@/components/layout/page-header";
import { ProjectCard } from "@/components/projects/project-card";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { db } from "@/db";
import { organisations, projects, ProjectStatus } from "@/db/schema";

export const metadata: Metadata = {
  title: "Projects",
};

const PAGE_SIZE = 9;

/** The union of the values the `project_status` enum actually allows. */
type ProjectStatusValue = (typeof ProjectStatus)[keyof typeof ProjectStatus];

type ProjectsPageProps = {
  params: Promise<{ orgSlug: string }>;
  // Next 15: search params are async too.
  searchParams: Promise<{ status?: string; page?: string }>;
};

/**
 * Tenant-scoped project list.
 *
 * Filters come from the URL but are validated against the enum before they reach
 * the query, so an arbitrary `?status=` value can never widen the result set or
 * produce a database error.
 */
export default async function ProjectsPage({ params, searchParams }: ProjectsPageProps) {
  const [{ orgSlug }, query] = await Promise.all([params, searchParams]);

  const organisationRows = await db
    .select({ id: organisations.id, slug: organisations.slug })
    .from(organisations)
    .where(eq(organisations.slug, orgSlug))
    .limit(1);

  const organisation = organisationRows[0];
  if (!organisation) {
    notFound();
  }

  const allowedStatuses = Object.values(ProjectStatus) as ProjectStatusValue[];
  const requestedStatus = typeof query.status === "string" ? query.status : undefined;
  const status =
    requestedStatus && allowedStatuses.includes(requestedStatus as ProjectStatusValue)
      ? (requestedStatus as ProjectStatusValue)
      : undefined;

  const requestedPage = Number.parseInt(query.page ?? "1", 10);
  const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;

  const scoped = eq(projects.organisationId, organisation.id);
  const filter = status ? and(scoped, eq(projects.status, status)) : scoped;

  const [rows, totalRows] = await Promise.all([
    db
      .select({
        id: projects.id,
        name: projects.name,
        description: projects.description,
        status: projects.status,
        createdAt: projects.createdAt,
        updatedAt: projects.updatedAt,
      })
      .from(projects)
      .where(filter)
      .orderBy(desc(projects.updatedAt))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ value: count() }).from(projects).where(filter),
  ]);

  const total = totalRows[0]?.value ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const base = `/${organisation.slug}/projects`;

  const filterHref = (value?: string) => (value ? `${base}?status=${value}` : base);
  const pageHref = (value: number) => {
    const search = new URLSearchParams();
    if (status) search.set("status", status);
    if (value > 1) search.set("page", String(value));
    const suffix = search.toString();
    return suffix ? `${base}?${suffix}` : base;
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <PageHeader
          title="Projects"
          description="Every project belongs to this organisation, so listing one is never a cross-tenant read."
        />
        <Button asChild>
          <Link href={`${base}/new`}>
            <Plus className="size-4" aria-hidden="true" />
            New project
          </Link>
        </Button>
      </div>

      <nav aria-label="Filter by status" className="flex flex-wrap gap-2">
        <Button asChild size="sm" variant={status ? "outline" : "secondary"}>
          <Link href={filterHref()}>All</Link>
        </Button>
        {allowedStatuses.map((value) => (
          <Button
            key={value}
            asChild
            size="sm"
            variant={status === value ? "secondary" : "outline"}
          >
            <Link href={filterHref(value)} className="capitalize">
              {value}
            </Link>
          </Button>
        ))}
      </nav>

      {rows.length === 0 ? (
        <EmptyState
          icon={<FolderKanban className="size-6" aria-hidden="true" />}
          title={status ? `No ${status} projects` : "No projects yet"}
          description={
            status
              ? "Nothing matches this filter. Try a different status or create a project."
              : "Create your first project to start tracking work inside this organisation."
          }
          action={
            <Button asChild>
              <Link href={`${base}/new`}>
                <Plus className="size-4" aria-hidden="true" />
                New project
              </Link>
            </Button>
          }
        />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((project) => (
            <li key={project.id}>
              <ProjectCard project={project} />
            </li>
          ))}
        </ul>
      )}

      {totalPages > 1 ? (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-3 pt-2">
          <p className="text-sm text-muted-foreground">
            Page {page} of {totalPages} · {total} project{total === 1 ? "" : "s"}
          </p>
          <div className="flex items-center gap-2">
            {page > 1 ? (
              <Button asChild variant="outline" size="sm">
                <Link href={pageHref(page - 1)} rel="prev">
                  Previous
                </Link>
              </Button>
            ) : null}
            {page < totalPages ? (
              <Button asChild variant="outline" size="sm">
                <Link href={pageHref(page + 1)} rel="next">
                  Next
                </Link>
              </Button>
            ) : null}
          </div>
        </nav>
      ) : null}
    </div>
  );
}
