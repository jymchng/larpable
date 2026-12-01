/**
 * Stripe implementation of the {@link BillingProvider} boundary.
 *
 * The SDK is only ever touched here: configuration is resolved once, every call
 * is wrapped so failures surface as {@link BillingProviderError}, and webhook
 * payloads are verified before being normalised into {@link BillingEvent}s.
 */

import Stripe from "stripe";

import { env } from "@/lib/env";

import { priceIdForPlan, type PlanId, type StripePrices } from "./plans";
import {
  BillingConfigurationError,
  BillingProviderError,
  BillingSignatureError,
  isBillingStatus,
  type BillingEvent,
  type BillingProvider,
  type BillingStatus,
  type CheckoutSession,
  type CheckoutSessionRequest,
  type CustomerDetails,
  type PortalSession,
  type PortalSessionRequest,
  type SubscriptionSnapshot,
} from "./provider";

const MILLISECONDS_PER_SECOND = 1000;

/** Stripe price IDs for the paid plans, read from the validated environment. */
export function stripePricesFromEnv(): StripePrices {
  return {
    pro: env.STRIPE_PRICE_PRO,
    enterprise: env.STRIPE_PRICE_ENTERPRISE,
  };
}

/** The price a plan is sold at, or a configuration error naming the plan. */
export function requirePriceIdForPlan(
  plan: PlanId,
  prices: StripePrices = stripePricesFromEnv(),
): string {
  if (plan === "free") {
    throw new BillingConfigurationError("The free plan is not sold through Stripe.");
  }

  const priceId = priceIdForPlan(plan, prices);
  if (priceId === null) {
    throw new BillingConfigurationError(
      `No Stripe price is configured for the ${plan} plan. Set STRIPE_PRICE_${plan.toUpperCase()}.`,
    );
  }
  return priceId;
}

function requireSecretKey(): string {
  const secretKey = env.STRIPE_SECRET_KEY;
  if (typeof secretKey !== "string" || secretKey.length === 0) {
    throw new BillingConfigurationError(
      "STRIPE_SECRET_KEY is not configured. Billing is unavailable in this deployment.",
    );
  }
  return secretKey;
}

function requireWebhookSecret(): string {
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET;
  if (typeof webhookSecret !== "string" || webhookSecret.length === 0) {
    throw new BillingConfigurationError(
      "STRIPE_WEBHOOK_SECRET is not configured, so webhook deliveries cannot be verified.",
    );
  }
  return webhookSecret;
}

/** Reads a Stripe ID that may be expanded into an object. */
function idOf(value: string | { id: string } | null): string | null {
  if (value === null) {
    return null;
  }
  return typeof value === "string" ? value : value.id;
}

function metadataOrganisationId(metadata: Stripe.Metadata | null): string | null {
  const organisationId = metadata?.["organisationId"];
  return typeof organisationId === "string" && organisationId.length > 0 ? organisationId : null;
}

function toDate(seconds: unknown): Date | null {
  return typeof seconds === "number" && Number.isFinite(seconds)
    ? new Date(seconds * MILLISECONDS_PER_SECOND)
    : null;
}

function toBillingStatus(status: string): BillingStatus {
  // A status we do not recognise is treated as incomplete: it grants no access
  // and is overwritten by the next webhook that carries a known status.
  return isBillingStatus(status) ? status : "incomplete";
}

/**
 * Reads the billing period.
 *
 * Stripe moved `current_period_start` / `current_period_end` from the
 * subscription onto each subscription item, and the SDK types follow the
 * account's API version. Reading both shapes keeps the mapping working
 * regardless of which version this account is pinned to.
 */
function readPeriod(subscription: Stripe.Subscription): { start: Date | null; end: Date | null } {
  const [firstItem] = subscription.items.data;
  const subscriptionFields = subscription as unknown as Record<string, unknown>;
  const itemFields = (firstItem ?? {}) as unknown as Record<string, unknown>;

  const start = toDate(
    subscriptionFields["current_period_start"] ?? itemFields["current_period_start"],
  );
  const end = toDate(subscriptionFields["current_period_end"] ?? itemFields["current_period_end"]);
  return { start, end };
}

/** Flattens a Stripe subscription into the processor-neutral snapshot. */
function toSubscriptionSnapshot(subscription: Stripe.Subscription): SubscriptionSnapshot | null {
  const customerId = idOf(subscription.customer);
  const [firstItem] = subscription.items.data;
  const priceId = firstItem?.price?.id ?? "";
  const period = readPeriod(subscription);

  if (customerId === null || priceId.length === 0 || period.start === null || period.end === null) {
    return null;
  }

  return {
    subscriptionId: subscription.id,
    customerId,
    priceId,
    status: toBillingStatus(subscription.status),
    currentPeriodStart: period.start,
    currentPeriodEnd: period.end,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    organisationId: metadataOrganisationId(subscription.metadata),
  };
}

/** Maps a verified Stripe event onto our normalised event. */
export function mapStripeEvent(event: Stripe.Event): BillingEvent {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      return {
        kind: "checkout.completed",
        organisationId: metadataOrganisationId(session.metadata),
        customerId: idOf(session.customer) ?? "",
        subscriptionId: idOf(session.subscription),
      };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated": {
      const subscription = toSubscriptionSnapshot(event.data.object as Stripe.Subscription);
      return subscription === null
        ? { kind: "unhandled", eventType: event.type }
        : { kind: "subscription.upsert", subscription };
    }
    case "customer.subscription.deleted": {
      const subscription = toSubscriptionSnapshot(event.data.object as Stripe.Subscription);
      return subscription === null
        ? { kind: "unhandled", eventType: event.type }
        : { kind: "subscription.deleted", subscription };
    }
    default:
      return { kind: "unhandled", eventType: event.type };
  }
}

export interface StripeBillingOptions {
  /** Reuse an existing client (tests, or a client with custom transport). */
  readonly client?: Stripe;
  /** Defaults to `STRIPE_WEBHOOK_SECRET`. */
  readonly webhookSecret?: string | undefined;
}

/** Stripe-backed {@link BillingProvider}. */
export class StripeBillingProvider implements BillingProvider {
  readonly name = "stripe";

  private readonly client: Stripe;
  private readonly webhookSecret: string;

  constructor(options: StripeBillingOptions = {}) {
    this.client = options.client ?? new Stripe(requireSecretKey());
    this.webhookSecret = options.webhookSecret ?? requireWebhookSecret();
  }

  async createCustomer(details: CustomerDetails): Promise<string> {
    try {
      const customer = await this.client.customers.create({
        name: details.name,
        email: details.email,
        metadata: { organisationId: details.organisationId },
      });
      return customer.id;
    } catch (error) {
      throw new BillingProviderError("Stripe could not create a customer.", { cause: error });
    }
  }

  async createCheckoutSession(request: CheckoutSessionRequest): Promise<CheckoutSession> {
    try {
      const session = await this.client.checkout.sessions.create({
        mode: "subscription",
        customer: request.customerId,
        client_reference_id: request.organisationId,
        line_items: [{ price: request.priceId, quantity: 1 }],
        success_url: request.successUrl,
        cancel_url: request.cancelUrl,
        allow_promotion_codes: true,
        // Both copies of the metadata are needed: the session metadata is
        // available on checkout events, the subscription metadata on the
        // subscription events that follow.
        metadata: { organisationId: request.organisationId },
        subscription_data: {
          metadata: { organisationId: request.organisationId },
          ...(typeof request.trialDays === "number" && request.trialDays > 0
            ? { trial_period_days: request.trialDays }
            : {}),
        },
      });

      if (session.url === null) {
        throw new BillingProviderError("Stripe returned a checkout session without a URL.");
      }

      return { id: session.id, url: session.url };
    } catch (error) {
      if (error instanceof BillingProviderError) {
        throw error;
      }
      throw new BillingProviderError("Stripe could not create a checkout session.", {
        cause: error,
      });
    }
  }

  async createPortalSession(request: PortalSessionRequest): Promise<PortalSession> {
    try {
      const session = await this.client.billingPortal.sessions.create({
        customer: request.customerId,
        return_url: request.returnUrl,
      });
      return { url: session.url };
    } catch (error) {
      throw new BillingProviderError("Stripe could not create a billing portal session.", {
        cause: error,
      });
    }
  }

  parseEvent(payload: string, signature: string): BillingEvent {
    let event: Stripe.Event;
    try {
      event = this.client.webhooks.constructEvent(payload, signature, this.webhookSecret);
    } catch (error) {
      throw new BillingSignatureError("The Stripe webhook signature could not be verified.", {
        cause: error,
      });
    }
    return mapStripeEvent(event);
  }
}

/** Builds the Stripe provider from the validated environment. */
export function createStripeBillingProvider(options: StripeBillingOptions = {}): BillingProvider {
  return new StripeBillingProvider(options);
}
