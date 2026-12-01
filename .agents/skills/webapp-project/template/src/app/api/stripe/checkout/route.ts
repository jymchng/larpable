import { NextResponse } from "next/server";

import { requireRole } from "@/server/auth/authorisation";
import {
  BillingConfigurationError,
  BillingProviderError,
  createBillingRepository,
  createSubscriptionCheckout,
  isPaidPlanId,
} from "@/server/billing";

/** Stripe's SDK needs Node APIs; the edge runtime is not supported. */
export const runtime = "nodejs";

interface CheckoutBody {
  readonly plan?: unknown;
  readonly returnUrl?: unknown;
}

/**
 * Reads the optional `returnUrl` body field.
 *
 * Returns `undefined` when it is absent, `null` when it is not a safe
 * same-site path (guarding against open redirects), and the path otherwise.
 */
function readReturnUrl(value: unknown): string | undefined | null {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    return null;
  }

  const path = value.trim();
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    return null;
  }

  return path;
}

/** Lets `redirect()` (which throws) pass through untouched. */
function isFrameworkRedirect(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

/** Best-effort read of an HTTP status carried by an authorisation error. */
function authorisationStatus(error: unknown): 401 | 403 {
  const candidate = error as { status?: unknown; statusCode?: unknown } | null;
  const explicit = candidate?.status ?? candidate?.statusCode;
  if (explicit === 403) {
    return 403;
  }

  const message = error instanceof Error ? error.message : "";
  return /\b(role|roles|forbid|permission|admin|owner)\b/i.test(message)
    ? 403
    : 401;
}

/**
 * Turns a rejected {@link requireRole} call into JSON.
 *
 * The auth module signals "not signed in" and "wrong role" by throwing; an
 * unauthenticated caller gets 401, a signed-in caller without the owner or
 * admin role gets 403.
 */
function authorisationFailure(error: unknown): NextResponse {
  if (isFrameworkRedirect(error)) {
    throw error;
  }

  if (authorisationStatus(error) === 403) {
    return NextResponse.json(
      { error: "Only organisation owners and admins can change billing." },
      { status: 403 },
    );
  }

  return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
}

/**
 * Starts a subscription checkout for the caller's organisation.
 *
 * Response body is `{ url }`: the browser is redirected to Stripe's hosted
 * checkout, so card details never touch this application.
 */
export async function POST(request: Request): Promise<NextResponse> {
  let context: Awaited<ReturnType<typeof requireRole>>;
  try {
    context = await requireRole(["owner", "admin"]);
  } catch (error) {
    return authorisationFailure(error);
  }

  const { user, organisation } = context;

  let body: CheckoutBody;
  try {
    body = (await request.json()) as CheckoutBody;
  } catch {
    return NextResponse.json(
      { error: "Expected a JSON body." },
      { status: 400 },
    );
  }

  if (!isPaidPlanId(body.plan)) {
    return NextResponse.json(
      { error: "Choose a plan that can be subscribed to." },
      { status: 400 },
    );
  }
  const plan = body.plan;

  const returnUrl = readReturnUrl(body.returnUrl);
  if (returnUrl === null) {
    return NextResponse.json(
      { error: "returnUrl must be a path on this site." },
      { status: 400 },
    );
  }

  const repository = createBillingRepository();
  const record = await repository.findOrganisationById(organisation.id);
  if (record === null) {
    return NextResponse.json(
      { error: "Organisation not found." },
      { status: 404 },
    );
  }

  try {
    const checkout = await createSubscriptionCheckout(
      {
        organisationId: record.id,
        organisationName: organisation.name,
        customerEmail: user.email,
        plan,
        customerId: record.stripeCustomerId,
        appUrl: new URL(request.url).origin,
        successPath: returnUrl ?? undefined,
        cancelPath: returnUrl ?? undefined,
      },
      { repository },
    );

    return NextResponse.json({ url: checkout.url });
  } catch (error) {
    if (error instanceof BillingConfigurationError) {
      return NextResponse.json(
        { error: "Billing is not configured for this deployment." },
        { status: 503 },
      );
    }
    if (error instanceof BillingProviderError) {
      return NextResponse.json(
        { error: "Stripe is unavailable, please try again." },
        { status: 502 },
      );
    }
    throw error;
  }
}
