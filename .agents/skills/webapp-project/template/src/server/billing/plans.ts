/**
 * Plan catalogue and price lookup.
 *
 * This module is intentionally free of SDK and environment imports: it is the
 * single place that knows what a plan *is*, and everything else (checkout,
 * webhooks, pricing UI) derives from it. Prices are the Stripe price IDs the
 * plans map to, supplied by the caller so the mapping stays testable.
 */

/** Every plan a customer can be on, cheapest first. */
export const planIds = ["free", "pro", "enterprise"] as const;

export type PlanId = (typeof planIds)[number];

/** The plans that require a Stripe subscription. */
export const paidPlanIds = ["pro", "enterprise"] as const;

export type PaidPlanId = (typeof paidPlanIds)[number];

export interface Plan {
  readonly id: PlanId;
  /** Display name, e.g. "Pro". */
  readonly name: string;
  /** One-sentence summary of who the plan is for. */
  readonly description: string;
  /** Monthly price in minor units (pence), or `null` when there is no charge. */
  readonly monthlyPrice: number | null;
  /** ISO 4217 currency code for `monthlyPrice`. */
  readonly currency: string;
  /** Maximum number of seats, or `null` for unlimited. */
  readonly seatLimit: number | null;
  /** Bullet points shown on the pricing page. */
  readonly features: readonly string[];
}

export const plans: Readonly<Record<PlanId, Plan>> = {
  free: {
    id: "free",
    name: "Free",
    description: "For a single team trying things out.",
    monthlyPrice: 0,
    currency: "gbp",
    seatLimit: 3,
    features: ["Up to 3 seats", "1 project", "Community support"],
  },
  pro: {
    id: "pro",
    name: "Pro",
    description: "For growing teams that ship every week.",
    monthlyPrice: 2900,
    currency: "gbp",
    seatLimit: 25,
    features: ["Up to 25 seats", "Unlimited projects", "Email support", "Audit log"],
  },
  enterprise: {
    id: "enterprise",
    name: "Enterprise",
    description: "For organisations with compliance requirements.",
    monthlyPrice: 9900,
    currency: "gbp",
    seatLimit: null,
    features: [
      "Unlimited seats",
      "Unlimited projects",
      "SAML single sign-on",
      "Priority support",
      "Custom data retention",
    ],
  },
};

/** Stripe price IDs for the paid plans; a missing key means "not offered". */
export interface StripePrices {
  readonly pro?: string | undefined;
  readonly enterprise?: string | undefined;
}

/** Looks a plan up by ID. */
export function getPlan(id: PlanId): Plan {
  return plans[id];
}

/** Narrows an untrusted value (a form field, a query string) to a `PlanId`. */
export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (planIds as readonly string[]).includes(value);
}

/** Narrows an untrusted value to a plan that can be purchased. */
export function isPaidPlanId(value: unknown): value is PaidPlanId {
  return typeof value === "string" && (paidPlanIds as readonly string[]).includes(value);
}

/**
 * The configured Stripe price ID for a paid plan, or `null` when the plan has
 * not been configured for this deployment.
 */
export function priceIdForPlan(plan: PaidPlanId, prices: StripePrices): string | null {
  const priceId = prices[plan];
  if (typeof priceId !== "string" || priceId.length === 0) {
    return null;
  }
  return priceId;
}

/** The paid plan a Stripe price ID belongs to, or `null` for an unknown price. */
export function planForPriceId(priceId: string, prices: StripePrices): PaidPlanId | null {
  if (priceId.length === 0) {
    return null;
  }
  for (const plan of paidPlanIds) {
    if (prices[plan] === priceId) {
      return plan;
    }
  }
  return null;
}
