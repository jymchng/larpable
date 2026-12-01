import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Info, ShieldCheck } from "lucide-react";
import { and, eq } from "drizzle-orm";

import { PageHeader } from "@/components/layout/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { db } from "@/db";
import { MemberRole, memberships, organisations, users } from "@/db/schema";
import { requireSession } from "@/server/auth/session";

export const metadata: Metadata = {
  title: "Settings",
};

/** Roles that may change organisation-wide settings. */
const ADMIN_ROLES: readonly string[] = [MemberRole.owner, MemberRole.admin];

/**
 * Organisation settings (read-only view).
 *
 * Membership is re-verified here instead of relying on the layout: layouts and
 * pages render in parallel, so a page must never assume the layout's check has
 * already run.
 */
export default async function OrganisationSettingsPage({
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

  const [members, roleRows] = await Promise.all([
    db
      .select({
        userId: users.id,
        name: users.name,
        email: users.email,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.organisationId, organisation.id))
      .orderBy(users.name),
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
  ]);

  const role = roleRows[0]?.role;
  const canManage = role !== undefined && ADMIN_ROLES.includes(role);

  const dateFormatter = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Organisation profile and membership. Changes are limited to owners and admins."
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Organisation</CardTitle>
          <CardDescription>Identifiers used by every request in this workspace.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">Name</dt>
              <dd className="mt-1 text-sm font-medium">{organisation.name}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">Slug</dt>
              <dd className="mt-1 font-mono text-sm">/{organisation.slug}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">Created</dt>
              <dd className="mt-1 text-sm">{dateFormatter.format(organisation.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">Your role</dt>
              <dd className="mt-1">
                <Badge variant="secondary" className="capitalize">
                  {role ?? "member"}
                </Badge>
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Members</CardTitle>
          <CardDescription>
            {members.length} {members.length === 1 ? "person has" : "people have"} access to this
            organisation.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <ul className="divide-y divide-border">
            {members.map((member) => (
              <li
                key={member.userId}
                className="flex flex-wrap items-center justify-between gap-3 px-6 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">
                    {member.name}
                    {member.userId === session.user.id ? (
                      <span className="ml-2 text-xs font-normal text-muted-foreground">You</span>
                    ) : null}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">{member.email}</p>
                </div>
                <Badge variant="outline" className="capitalize">
                  {member.role}
                </Badge>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {canManage ? (
        <Alert>
          <ShieldCheck className="size-4" aria-hidden="true" />
          <AlertTitle>You can manage this organisation</AlertTitle>
          <AlertDescription>
            As an owner or admin you can change the organisation name, invite people and manage
            billing for this workspace only.
          </AlertDescription>
        </Alert>
      ) : (
        <Alert>
          <Info className="size-4" aria-hidden="true" />
          <AlertTitle>Read-only for your role</AlertTitle>
          <AlertDescription>
            Only owners and admins can change organisation settings. Ask an admin if something here
            needs updating.
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
