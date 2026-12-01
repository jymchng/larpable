/**
 * Webhook orchestration.
 *
 * Nothing in here talks to Stripe or the database: it consumes a normalised
 * {@link BillingEvent} and a {@link BillingRepository}. That split is what lets
 * the interesting logic — organisation resolution, idempotency, ignoring event
 * types we do not care about — be tested without either.
 */

import type { BillingEvent, BillingProvider, SubscriptionSnapshot } from "./provider";

/** The slice of an organisation billing needs. */
export interface OrganisationRecord {
  readonly id: string;
  readonly stripeCustomerId: string | null;
}

/** Everything the webhook handler needs from persistence. */
export interface BillingRepository {
  findOrganisationById(organisationId: string): Promise<OrganisationRecord | null>;
  findOrganisationByCustomerId(customerId: string): Promise<OrganisationRecord | null>;
  /** Records the organisation's Stripe customer so later events resolve. */
  setCustomerId(organisationId: string, customerId: string): Promise<void>;
  /** Fallback lookup when metadata and customer are both unknown. */
  findOrganisationIdBySubscription(subscriptionId: string): Promise<string | null>;
  /** Inserts or updates the subscription owned by `organisationId`. */
  saveSubscription(organisationId: string, snapshot: SubscriptionSnapshot): Promise<void>;
  /** Marks the subscription cancelled, keeping the row for the audit trail. */
  cancelSubscription(organisationId: string, snapshot: SubscriptionSnapshot): Promise<void>;
}

/** What the handler did, so the route can log it and answer the processor. */
export type BillingOutcome =
  | { readonly status: "processed"; readonly action: BillingAction }
  | { readonly status: "ignored"; readonly reason: string };

export type BillingAction = "customer.attached" | "subscription.saved" | "subscription.canceled";

export interface BillingEventDependencies {
  readonly repository: BillingRepository;
}

/**
 * Resolves which organisation an event belongs to.
 *
 * Metadata is authoritative but can be missing on subscriptions created outside
 * checkout, so the recorded customer (and finally the subscription row) are
 * used as fallbacks.
 */
async function resolveOrganisation(
  snapshot: SubscriptionSnapshot,
  repository: BillingRepository,
): Promise<OrganisationRecord | null> {
  if (snapshot.organisationId !== null) {
    const byMetadata = await repository.findOrganisationById(snapshot.organisationId);
    if (byMetadata !== null) {
      return byMetadata;
    }
  }

  const byCustomer = await repository.findOrganisationByCustomerId(snapshot.customerId);
  if (byCustomer !== null) {
    return byCustomer;
  }

  const bySubscription = await repository.findOrganisationIdBySubscription(snapshot.subscriptionId);
  if (bySubscription !== null) {
    return repository.findOrganisationById(bySubscription);
  }

  return null;
}

async function saveSubscription(
  event: Extract<BillingEvent, { kind: "subscription.upsert" }>,
  repository: BillingRepository,
): Promise<BillingOutcome> {
  const organisation = await resolveOrganisation(event.subscription, repository);
  if (organisation === null) {
    return { status: "ignored", reason: "no organisation for subscription" };
  }

  // A subscription can outlive a lost checkout webhook, so make sure the
  // customer mapping is present before the row is written.
  if (organisation.stripeCustomerId !== event.subscription.customerId) {
    await repository.setCustomerId(organisation.id, event.subscription.customerId);
  }

  await repository.saveSubscription(organisation.id, event.subscription);
  return { status: "processed", action: "subscription.saved" };
}

async function cancelSubscription(
  event: Extract<BillingEvent, { kind: "subscription.deleted" }>,
  repository: BillingRepository,
): Promise<BillingOutcome> {
  const organisation = await resolveOrganisation(event.subscription, repository);
  if (organisation === null) {
    return { status: "ignored", reason: "no organisation for subscription" };
  }

  await repository.cancelSubscription(organisation.id, event.subscription);
  return { status: "processed", action: "subscription.canceled" };
}

async function completeCheckout(
  event: Extract<BillingEvent, { kind: "checkout.completed" }>,
  repository: BillingRepository,
): Promise<BillingOutcome> {
  if (event.organisationId === null) {
    return { status: "ignored", reason: "checkout session without organisation metadata" };
  }

  const organisation = await repository.findOrganisationById(event.organisationId);
  if (organisation === null) {
    return { status: "ignored", reason: "no organisation for checkout session" };
  }

  if (organisation.stripeCustomerId === event.customerId) {
    return { status: "processed", action: "customer.attached" };
  }

  await repository.setCustomerId(organisation.id, event.customerId);
  return { status: "processed", action: "customer.attached" };
}

/**
 * Applies one normalised event to persistence. Idempotent by construction:
 * every branch either upserts or writes the same value again.
 */
export async function processBillingEvent(
  event: BillingEvent,
  { repository }: BillingEventDependencies,
): Promise<BillingOutcome> {
  switch (event.kind) {
    case "subscription.upsert":
      return saveSubscription(event, repository);
    case "subscription.deleted":
      return cancelSubscription(event, repository);
    case "checkout.completed":
      return completeCheckout(event, repository);
    case "unhandled":
      return { status: "ignored", reason: `unhandled event type: ${event.eventType}` };
  }
}

export interface WebhookRequest {
  /** The exact request body; signatures cover the raw bytes. */
  readonly payload: string;
  /** The `stripe-signature` header. */
  readonly signature: string | null;
}

export interface WebhookDependencies extends BillingEventDependencies {
  readonly provider: BillingProvider;
}

/**
 * Verifies and applies a webhook call.
 *
 * A missing signature is treated as an ignored delivery rather than a
 * processing failure: the route answers 400, and nothing is written.
 *
 * @throws {BillingSignatureError} when the payload fails verification.
 */
export async function handleBillingWebhook(
  request: WebhookRequest,
  { provider, repository }: WebhookDependencies,
): Promise<BillingOutcome> {
  if (request.signature === null || request.signature.length === 0) {
    return { status: "ignored", reason: "missing signature" };
  }

  const event = provider.parseEvent(request.payload, request.signature);
  return processBillingEvent(event, { repository });
}

/** Guards a `BillingOutcome` for callers that want the processed action. */
export function isProcessed(
  outcome: BillingOutcome,
): outcome is { readonly status: "processed"; readonly action: BillingAction } {
  return outcome.status === "processed";
}
