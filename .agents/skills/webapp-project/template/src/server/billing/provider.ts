/**
 * The billing boundary.
 *
 * Everything above this file (checkout, webhooks, routes) talks to the
 * {@link BillingProvider} interface, never to the Stripe SDK directly. That
 * keeps the orchestration in `webhook.ts` unit-testable with a fake provider,
 * and means swapping processors only touches `stripe.ts`.
 */

/** Subscription states mirrored from the processor, matching our DB enum. */
export const billingStatuses = [
  "trialing",
  "active",
  "past_due",
  "canceled",
  "incomplete",
  "incomplete_expired",
  "unpaid",
  "paused",
] as const;

export type BillingStatus = (typeof billingStatuses)[number];

/** A subscription rendered in processor-neutral terms. */
export interface SubscriptionSnapshot {
  readonly subscriptionId: string;
  readonly customerId: string;
  /** The price the subscription is billed at. */
  readonly priceId: string;
  readonly status: BillingStatus;
  readonly currentPeriodStart: Date;
  readonly currentPeriodEnd: Date;
  readonly cancelAtPeriodEnd: boolean;
  /** Organisation from the subscription metadata, when it was set. */
  readonly organisationId: string | null;
}

/**
 * A normalised webhook event. `unhandled` is not an error: processors emit
 * many event types we deliberately ignore, and the caller records that.
 */
export type BillingEvent =
  | { readonly kind: "subscription.upsert"; readonly subscription: SubscriptionSnapshot }
  | { readonly kind: "subscription.deleted"; readonly subscription: SubscriptionSnapshot }
  | {
      readonly kind: "checkout.completed";
      readonly organisationId: string | null;
      readonly customerId: string;
      readonly subscriptionId: string | null;
    }
  | { readonly kind: "unhandled"; readonly eventType: string };

export interface CustomerDetails {
  readonly organisationId: string;
  readonly name: string;
  readonly email: string;
}

export interface CheckoutSessionRequest {
  readonly customerId: string;
  readonly organisationId: string;
  readonly priceId: string;
  readonly successUrl: string;
  readonly cancelUrl: string;
  /** Free-trial length in days; omitted when there is no trial. */
  readonly trialDays?: number | undefined;
}

export interface CheckoutSession {
  readonly id: string;
  /** Hosted checkout URL the browser is redirected to. */
  readonly url: string;
}

export interface PortalSessionRequest {
  readonly customerId: string;
  readonly returnUrl: string;
}

export interface PortalSession {
  readonly url: string;
}

export interface BillingProvider {
  /** Stable provider identifier, e.g. "stripe". */
  readonly name: string;
  /** Creates a customer and returns its provider ID. */
  createCustomer(details: CustomerDetails): Promise<string>;
  /** Creates a subscription-mode checkout session. */
  createCheckoutSession(request: CheckoutSessionRequest): Promise<CheckoutSession>;
  /** Creates a billing-portal session so customers can manage payment details. */
  createPortalSession(request: PortalSessionRequest): Promise<PortalSession>;
  /**
   * Verifies a webhook payload against its signature and normalises it.
   *
   * @throws {BillingSignatureError} when the signature does not match.
   */
  parseEvent(payload: string, signature: string): BillingEvent;
}

/** Base class so callers can distinguish billing failures from bugs. */
export class BillingError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BillingError";
  }
}

/** A secret or price ID that the deployment needs is missing or malformed. */
export class BillingConfigurationError extends BillingError {
  constructor(message: string) {
    super(message);
    this.name = "BillingConfigurationError";
  }
}

/** The processor rejected a webhook signature. Never retryable by the user. */
export class BillingSignatureError extends BillingError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BillingSignatureError";
  }
}

/** The processor accepted the call but failed (network, validation, ...). */
export class BillingProviderError extends BillingError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BillingProviderError";
  }
}

/** Narrows an untrusted string to a known billing status. */
export function isBillingStatus(value: unknown): value is BillingStatus {
  return typeof value === "string" && (billingStatuses as readonly string[]).includes(value);
}
