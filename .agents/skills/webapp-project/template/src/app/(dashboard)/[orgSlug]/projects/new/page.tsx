import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { eq } from "drizzle-orm";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { db } from "@/db";
import { organisations, ProjectStatus } from "@/db/schema";

import { NewProjectForm } from "./new-project-form";

export const metadata: Metadata = {
  title: "New project",
};

/**
 * Creation route. It only resolves the tenant so the form can be prefilled; the
 * Server Action repeats the authorisation check because a request body is
 * attacker-controlled.
 */
export default async function NewProjectPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;

  const organisationRows = await db
    .select({ id: organisations.id, slug: organisations.slug })
    .from(organisations)
    .where(eq(organisations.slug, orgSlug))
    .limit(1);

  const organisation = organisationRows[0];
  if (!organisation) {
    notFound();
  }

  const statuses = Object.values(ProjectStatus) as string[];

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href={`/${organisation.slug}/projects`}>
            <ArrowLeft className="size-4" aria-hidden="true" />
            Projects
          </Link>
        </Button>
        <PageHeader
          title="New project"
          description="Projects are scoped to this organisation and visible to every member."
        />
      </div>

      <Card className="max-w-2xl">
        <CardContent className="pt-6">
          <NewProjectForm orgSlug={organisation.slug} statuses={statuses} />
        </CardContent>
      </Card>
    </div>
  );
}
