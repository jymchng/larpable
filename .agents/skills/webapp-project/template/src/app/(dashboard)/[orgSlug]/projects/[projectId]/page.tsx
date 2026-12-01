import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { and, eq } from "drizzle-orm";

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
import { Separator } from "@/components/ui/separator";
import { db } from "@/db";
import { organisations, projects } from "@/db/schema";

export const metadata: Metadata = {
  title: "Project",
};

/**
 * Project detail.
 *
 * The id comes from the URL, so the lookup is filtered by *both* the project id
 * and the organisation id resolved from the slug. A valid id from another tenant
 * therefore returns a 404 rather than that tenant's data.
 */
export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ orgSlug: string; projectId: string }>;
}) {
  const { orgSlug, projectId } = await params;

  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      status: projects.status,
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt,
      organisationSlug: organisations.slug,
    })
    .from(projects)
    .innerJoin(organisations, eq(organisations.id, projects.organisationId))
    .where(and(eq(projects.id, projectId), eq(organisations.slug, orgSlug)))
    .limit(1);

  const project = rows[0];
  if (!project) {
    notFound();
  }

  const dateFormatter = new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const base = `/${project.organisationSlug}/projects`;

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href={base}>
            <ArrowLeft className="size-4" aria-hidden="true" />
            Projects
          </Link>
        </Button>
        <PageHeader title={project.name} description={project.description ?? undefined} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary" className="capitalize">
          {project.status}
        </Badge>
        <span className="text-sm text-muted-foreground">
          Created {dateFormatter.format(project.createdAt)}
        </span>
        <span aria-hidden="true" className="text-muted-foreground">
          ·
        </span>
        <span className="text-sm text-muted-foreground">
          Updated {dateFormatter.format(project.updatedAt)}
        </span>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Details</CardTitle>
          <CardDescription>
            Identifiers shown here are only meaningful inside this organisation.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Separator />
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">Project id</dt>
              <dd className="mt-1 break-all font-mono text-sm">{project.id}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">Organisation</dt>
              <dd className="mt-1 font-mono text-sm">/{project.organisationSlug}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">Description</dt>
              <dd className="mt-1 whitespace-pre-line text-sm text-muted-foreground">
                {project.description ?? "No description yet."}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
