/**
 * Public billing API.
 *
 * Routes import from here and nowhere else: this module wires the validated
 * environment, the Stripe provider, the plan catalogue and the database
 * repository together, and keeps the DB shape private to the server.
 */

import { eq } from "drizzle-orm";

import { db } from "@/db";
import { organisations, subscriptions, subscriptionStatus } from "@/db/schema";
import { env } from "@/lib/env";

import { requireRole } from "@/server/auth/authorisation";

import {
  getPlan,
  isPaidPlanId,
  isPlanId,
  paidPlanIds,
  planForPriceId,
  planIds,
  plans,
  priceIdForPlan,
  type PaidPlanId,
  type PlanId,
} from "./plans";
import {
  createStripeBillingProvider,
  requirePriceIdForPlan,
  stripePricesFromEnv,
  StripeBillingProvider,
} from "./stripe";
import {
  handleBillingWebhook,
  type BillingOutcome,
  type BillingRepository,
  type OrganisationRecord,
} from "./webhook";
import {
  BillingConfigurationError,
  BillingProviderError,
  type BillingProvider,
  type CheckoutSessionRequest,
  type PortalSessionRequest,
  type SubscriptionSnapshot,
} from "./provider";

export {
  plans,
  planIds,
  paidPlanIds,
  planForPriceId,
  priceIdForPlan,
  getPlan,
  isPlanId,
  isPaidPlanId,
};
export type { PaidPlanId, PlanId };
export {
  BillingConfigurationError,
  BillingProviderError,
  BillingSignatureError,
  BillingError,
} from "./provider";
export type {
  BillingEvent,
  BillingProvider,
  SubscriptionSnapshot,
} from "./provider";
export type { BillingOutcome, BillingRepository } from "./webhook";
export { billingStatuses } from "./provider";
export { StripeBillingProvider };
export { StripeBillingProvider as StripeBilling };

/** The status type our subscriptions table accepts. */
type SubscriptionStatus = (typeof subscriptionStatus.enumValues)[number];

/**
 * Maps a processor status onto the database enum.
 *
 * The two are kept in step, but a processor status we have not migrated yet
 * must never grant access, so anything unknown is stored as `incomplete`.
 */
function toSubscriptionStatus(
  status: SubscriptionSnapshot["status"],
): SubscriptionStatus {
  const known: readonly string[] = subscriptionStatus.enumValues;
  if (known.includes(status)) {
    return status as SubscriptionStatus;
  }
  const fallback = subscriptionStatus.enumValues[0];
  return (fallback ?? status) as SubscriptionStatus;
}

function subscriptionValues(
  organisationId: string,
  snapshot: SubscriptionSnapshot,
): typeof subscriptions.$inferInsert {
  return {
    organisationId,
    stripeSubscriptionId: snapshot.subscriptionId,
    stripePriceId: snapshot.priceId,
    status: toSubscriptionStatus(snapshot.status),
    currentPeriodStart: snapshot.currentPeriodStart,
    currentPeriodEnd: snapshot.currentPeriodEnd,
    cancelAtPeriodEnd: snapshot.cancelAtPeriodEnd,
  };
}

export interface BillingRepositoryOptions {
  /** Defaults to the application's database client. */
  readonly database?: typeof db;
}

/**
 * Database-backed {@link BillingRepository}.
 *
 * Writes go through a single `INSERT ... ON CONFLICT (organisation_id) DO
 * UPDATE`, so the repository relies on the UNIQUE constraint the schema
 * declares instead of a read-then-write round trip.
 */
export function createBillingRepository({
  database = db,
}: BillingRepositoryOptions = {}): BillingRepository {
  async function writeSubscription(
    organisationId: string,
    snapshot: SubscriptionSnapshot,
  ): Promise<void> {
    const values = subscriptionValues(organisationId, snapshot);

    // `organisationId` is UNIQUE, so a single statement covers both the first
    // write (insert) and every later webhook replay (update).
    await database
      .insert(subscriptions)
      .values(values)
      .onConflictDoUpdate({
        target: subscriptions.organisationId,
        set: {
          stripeSubscriptionId: values.stripeSubscriptionId,
          stripePriceId: values.stripePriceId,
          status: values.status,
          currentPeriodStart: values.currentPeriodStart,
          currentPeriodEnd: values.currentPeriodEnd,
          cancelAtPeriodEnd: values.cancelAtPeriodEnd,
        },
      });
  }

  return {
    async findOrganisationById(
      organisationId: string,
    ): Promise<OrganisationRecord | null> {
      const [organisation] = await database
        .select({
          id: organisations.id,
          stripeCustomerId: organisations.stripeCustomerId,
        })
        .from(organisations)
        .where(eq(organisations.id, organisationId))
        .limit(1);

      return organisation ?? null;
    },

    async findOrganisationByCustomerId(
      customerId: string,
    ): Promise<OrganisationRecord | null> {
      const [organisation] = await database
        .select({
          id: organisations.id,
          stripeCustomerId: organisations.stripeCustomerId,
        })
        .from(organisations)
        .where(eq(organisations.stripeCustomerId, customerId))
        .limit(1);

      return organisation ?? null;
    },

    async setCustomerId(
      organisationId: string,
      customerId: string,
    ): Promise<void> {
      await database
        .update(organisations)
        .set({ stripeCustomerId: customerId })
        .where(eq(organisations.id, organisationId));
    },

    async findOrganisationIdBySubscription(
      subscriptionId: string,
    ): Promise<string | null> {
      const [subscription] = await database
        .select({ organisationId: subscriptions.organisationId })
        .from(subscriptions)
        .where(eq(subscriptions.stripeSubscriptionId, subscriptionId))
        .limit(1);

      return subscription?.organisationId ?? null;
    },

    async saveSubscription(
      organisationId: string,
      snapshot: SubscriptionSnapshot,
    ): Promise<void> {
      await writeSubscription(organisationId, snapshot);
    },

    async cancelSubscription(
      organisationId: string,
      snapshot: SubscriptionSnapshot,
    ): Promise<void> {
      await writeSubscription(organisationId, {
        ...snapshot,
        status: "canceled",
      });
    },
  };
}

let cachedProvider: BillingProvider | null = null;

/** The process-wide Stripe provider, built on first use. */
export function getBillingProvider(): BillingProvider {
  cachedProvider ??= createStripeBillingProvider();
  return cachedProvider;
}

/** Dependencies a caller can replace; production always uses the defaults. */
export interface BillingDependencies {
  readonly provider?: BillingProvider | undefined;
  readonly repository?: BillingRepository | undefined;
}

export interface SubscriptionCheckoutInput {
  readonly organisationId: string;
  readonly organisationName: string;
  readonly customerEmail: string;
  readonly plan: PaidPlanId;
  /** Existing Stripe customer, when the organisation already has one. */
  readonly customerId: string | null;
  /** Absolute base URL used to build the redirect URLs. */
  readonly appUrl?: string | undefined;
  readonly successPath?: string | undefined;
  readonly cancelPath?: string | undefined;
}

export interface SubscriptionCheckoutResult {
  readonly url: string;
  readonly customerId: string;
}

const DEFAULT_SUCCESS_PATH = "/settings/billing?checkout=success";
const DEFAULT_CANCEL_PATH = "/settings/billing?checkout=cancelled";

function absoluteUrl(baseUrl: string, path: string): string {
  return new URL(path, baseUrl).toString();
}

/**
 * Starts a subscription checkout for an organisation.
 *
 * The customer is created lazily and persisted before the redirect, so a
 * customer that never finishes checkout is still attached to the organisation
 * (and can be reused by the portal, or by a retried checkout).
 */
export async function createSubscriptionCheckout(
  input: SubscriptionCheckoutInput,
  {
    provider = getBillingProvider(),
    repository = createBillingRepository(),
  }: BillingDependencies = {},
): Promise<SubscriptionCheckoutResult> {
  const appUrl = input.appUrl ?? env.NEXT_PUBLIC_APP_URL;
  if (appUrl.length === 0) {
    throw new BillingConfigurationError(
      "NEXT_PUBLIC_APP_URL is not configured, so checkout cannot redirect back.",
    );
  }

  const priceId = requirePriceIdForPlan(input.plan);

  const customerId =
    input.customerId ??
    (await provider.createCustomer({
      organisationId: input.organisationId,
      name: input.organisationName,
      email: input.customerEmail,
    }));

  if (input.customerId === null) {
    await repository.setCustomerId(input.organisationId, customerId);
  }

  const request: CheckoutSessionRequest = {
    customerId,
    organisationId: input.organisationId,
    priceId,
    successUrl: absoluteUrl(appUrl, input.successPath ?? DEFAULT_SUCCESS_PATH),
    cancelUrl: absoluteUrl(appUrl, input.cancelPath ?? DEFAULT_CANCEL_PATH),
  };

  const session = await provider.createCheckoutSession(request);
  return { url: session.url, customerId };
}

/** Opens the Stripe billing portal so a customer can manage payment details. */
export async function createBillingPortalSession(
  customerId: string,
  returnPath: string = "/settings/billing",
  {
    provider = getBillingProvider(),
  }: Pick<BillingDependencies, "provider"> = {},
): Promise<string> {
  const request: PortalSessionRequest = {
    customerId,
    returnUrl: absoluteUrl(env.NEXT_PUBLIC_APP_URL, returnPath),
  };

  const session = await provider.createPortalSession(request);
  return session.url;
}

/**
 * Verifies and applies one webhook delivery.
 *
 * @throws {BillingSignatureError} when the signature does not match.
 */
export async function handleStripeWebhook(
  payload: string,
  signature: string | null,
  {
    provider = getBillingProvider(),
    repository = createBillingRepository(),
  }: BillingDependencies = {},
): Promise<BillingOutcome> {
  return handleBillingWebhook({ payload, signature }, { provider, repository });
}

/** The plans sold as Stripe prices, with the ones this deployment offers. */
export function offeredPlans(): { plan: PlanId; priceId: string | null }[] {
  const prices = stripePricesFromEnv();
  return planIds.map((plan) => ({
    plan,
    priceId: plan === "free" ? null : priceIdForPlan(plan, prices),
  }));
}

/** Redirect target returned by the server actions the dashboard calls. */
export interface BillingRedirect {
  readonly url: string;
}

/** A paid plan, shaped for the pricing page and the billing dashboard. */
export interface BillingPlan {
  readonly id: PaidPlanId;
  readonly name: string;
  readonly description: string;
  /** Name of the environment variable holding this plan's Stripe price id. */
  readonly priceIdEnv: string;
  readonly features: readonly string[];
}

const priceIdEnvByPlan: Readonly<Record<PaidPlanId, string>> = {
  pro: "STRIPE_PRICE_PRO",
  enterprise: "STRIPE_PRICE_ENTERPRISE",
};

/** The purchasable plans, cheapest first. */
export const PLANS: readonly BillingPlan[] = paidPlanIds.map((id) => ({
  id,
  name: plans[id].name,
  description: plans[id].description,
  priceIdEnv: priceIdEnvByPlan[id],
  features: plans[id].features,
}));

/**
 * Whether this deployment can talk to Stripe at all.
 *
 * A secret key plus at least one configured price is the minimum for a
 * checkout to succeed; without both, the UI should fall back to a "billing is
 * not configured" notice instead of calling into Stripe.
 */
export function isBillingConfigured(): boolean {
  if (env.STRIPE_SECRET_KEY === undefined) {
    return false;
  }
  return (
    env.STRIPE_PRICE_PRO !== undefined ||
    env.STRIPE_PRICE_ENTERPRISE !== undefined
  );
}

/** A billing action the caller may not perform. */
function billingAccessError(): Error {
  return new Error("You do not have access to this organisation's billing.");
}

/**
 * Resolves the organisation in `orgSlug` for the signed-in owner or admin.
 *
 * Authorisation happens before any database lookup: only owners and admins may
 * move money, and comparing the resolved row against the authorised
 * organisation stops a member of one organisation acting on another's slug.
 */
async function resolveBillingOrganisation(orgSlug: string): Promise<{
  readonly email: string;
  readonly organisation: {
    readonly id: string;
    readonly name: string;
    readonly stripeCustomerId: string | null;
  };
}> {
  const context = await requireRole(["owner", "admin"]);

  const [record] = await db
    .select({
      id: organisations.id,
      name: organisations.name,
      stripeCustomerId: organisations.stripeCustomerId,
    })
    .from(organisations)
    .where(eq(organisations.slug, orgSlug))
    .limit(1);

  if (record === undefined || record.id !== context.organisation.id) {
    throw billingAccessError();
  }

  return { email: context.user.email, organisation: record };
}

/** Never surface raw Stripe text to the browser. */
function toUserFacingBillingError(error: unknown): Error {
  if (error instanceof BillingConfigurationError) {
    return new Error("Billing is not configured for this deployment yet.");
  }
  if (error instanceof BillingProviderError) {
    return new Error(
      "Stripe could not complete that request. Please try again.",
    );
  }
  return error instanceof Error
    ? error
    : new Error("Billing failed unexpectedly.");
}

export interface StartCheckoutInput {
  readonly orgSlug: string;
  readonly planId: string;
}

/**
 * Starts a Stripe Checkout session for the organisation behind `orgSlug`.
 *
 * Throws for an unknown plan, an unconfigured deployment or an unauthorised
 * caller; otherwise returns the hosted checkout URL to redirect to.
 */
export async function startCheckout(
  input: StartCheckoutInput,
): Promise<BillingRedirect> {
  if (!isPlanId(input.planId) || !isPaidPlanId(input.planId)) {
    throw new Error("Choose the Pro or Enterprise plan to continue.");
  }
  if (!isBillingConfigured()) {
    throw new Error("Billing is not configured for this deployment yet.");
  }

  const { email, organisation } = await resolveBillingOrganisation(
    input.orgSlug,
  );

  try {
    const checkout = await createSubscriptionCheckout({
      organisationId: organisation.id,
      organisationName: organisation.name,
      customerEmail: email,
      plan: input.planId,
      customerId: organisation.stripeCustomerId,
    });
    return { url: checkout.url };
  } catch (error) {
    throw toUserFacingBillingError(error);
  }
}

export interface OpenBillingPortalInput {
  readonly orgSlug: string;
}

/**
 * Opens the Stripe billing portal so the organisation can change or cancel.
 *
 * Throws when the organisation has never checked out (there is no Stripe
 * customer yet) or when the caller is not an owner or admin.
 */
export async function openBillingPortal(
  input: OpenBillingPortalInput,
): Promise<BillingRedirect> {
  if (!isBillingConfigured()) {
    throw new Error("Billing is not configured for this deployment yet.");
  }

  const { organisation } = await resolveBillingOrganisation(input.orgSlug);
  if (organisation.stripeCustomerId === null) {
    throw new Error(
      "Your organisation has no billing account yet. Choose a plan first.",
    );
  }

  try {
    const url = await createBillingPortalSession(organisation.stripeCustomerId);
    return { url };
  } catch (error) {
    throw toUserFacingBillingError(error);
  }
}
