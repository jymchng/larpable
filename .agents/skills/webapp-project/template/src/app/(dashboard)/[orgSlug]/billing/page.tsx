import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CreditCard, Info, Sparkles } from "lucide-react";
import { and, eq } from "drizzle-orm";

import { PageHeader } from "@/components/layout/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { db } from "@/db";
import { MemberRole, memberships, organisations } from "@/db/schema";
import { isBillingConfigured } from "@/server/billing";
import { openBillingPortal, startCheckout } from "@/server/billing/checkout";
import { PLANS } from "@/server/billing/plans";
import { requireSession } from "@/server/auth/session";

export const metadata: Metadata = {
  title: "Billing",
};

/** Only owners and admins may start a checkout or open the customer portal. */
const BILLING_ROLES: readonly string[] = [MemberRole.owner, MemberRole.admin];

/**
 * Billing for one organisation.
 *
 * The page never trusts the client about *which* organisation is paying: the
 * slug is resolved server-side and the checkout session is created for that
 * organisation's customer record.
 */
export default async function BillingPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;
  const session = await requireSession();

  const organisationRows = await db
    .select({ id: organisations.id, name: organisations.name, slug: organisations.slug })
    .from(organisations)
    .where(eq(organisations.slug, orgSlug))
    .limit(1);

  const organisation = organisationRows[0];
  if (!organisation) {
    notFound();
  }

  const roleRows = await db
    .select({ role: memberships.role })
    .from(memberships)
    .where(
      and(
        eq(memberships.organisationId, organisation.id),
        eq(memberships.userId, session.user.id),
      ),
    )
    .limit(1);

  const role = roleRows[0]?.role;
  const canManageBilling = role !== undefined && BILLING_ROLES.includes(role);
  const billingReady = isBillingConfigured();

  return (
    <div className="space-y-6">
      <PageHeader
        title="Billing"
        description={`Subscription and invoices for ${organisation.name}. Billing is per organisation, never per user.`}
      />

      {!billingReady ? (
        <Alert>
          <Info className="size-4" aria-hidden="true" />
          <AlertTitle>Billing is not configured</AlertTitle>
          <AlertDescription>
            Stripe keys are missing from this environment, so checkout is disabled. Add the Stripe
            environment variables to enable upgrades.
          </AlertDescription>
        </Alert>
      ) : null}

      {!canManageBilling ? (
        <Alert>
          <Info className="size-4" aria-hidden="true" />
          <AlertTitle>Only owners and admins can change the plan</AlertTitle>
          <AlertDescription>
            You can view the available plans, but someone with an admin role needs to start the
            checkout.
          </AlertDescription>
        </Alert>
      ) : null}

      <section aria-labelledby="plans-heading" className="space-y-3">
        <h2 id="plans-heading" className="text-sm font-medium text-muted-foreground">
          Available plans
        </h2>

        <ul className="grid gap-4 lg:grid-cols-3">
          {PLANS.map((plan) => (
            <li key={plan.id}>
              <Card className="flex h-full flex-col">
                <CardHeader>
                  <div className="flex items-center justify-between gap-3">
                    <CardTitle className="flex items-center gap-2 text-base">
                      <Sparkles className="size-4 text-primary" aria-hidden="true" />
                      {plan.name}
                    </CardTitle>
                    <Badge variant="outline" className="font-mono text-xs">
                      {plan.id}
                    </Badge>
                  </div>
                  <CardDescription>
                    Billed through Stripe for this organisation only.
                  </CardDescription>
                </CardHeader>
                <CardContent className="mt-auto">
                  <form
                    action={async () => {
                      "use server";
                      await startCheckout({ orgSlug: organisation.slug, planId: plan.id });
                    }}
                  >
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={!billingReady || !canManageBilling}
                    >
                      <CreditCard className="size-4" aria-hidden="true" />
                      Upgrade to {plan.name}
                    </Button>
                  </form>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      </section>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Manage subscription</CardTitle>
          <CardDescription>
            Update payment details, download invoices or cancel the current plan.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            action={async () => {
              "use server";
              await openBillingPortal({ orgSlug: organisation.slug });
            }}
          >
            <Button
              type="submit"
              variant="outline"
              disabled={!billingReady || !canManageBilling}
            >
              Open billing portal
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
