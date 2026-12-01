import { boolean, index, pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

import { organisations } from "./organisations";

export const subscriptionStatus = pgEnum("subscription_status", [
  "active",
  "trialing",
  "past_due",
  "canceled",
  "incomplete",
  "unpaid",
]);

/**
 * Billing state, kept as a projection of Stripe rather than a source of truth.
 *
 * WHY one subscription row per organisation (unique FK): the product sells a
 * single plan per tenant, so the database refuses a second concurrent
 * subscription. Upgrades are an UPDATE of the same row, which keeps history and
 * the Stripe id in one place.
 *
 * WHY Stripe identifiers are unique but nullable: webhooks arrive before or
 * without a checkout (trials), and a duplicated Stripe id would mean two tenants
 * fighting over one invoice stream. Unique constraints make that impossible.
 *
 * WHY the status is an enum: webhook handlers must branch exhaustively, and an
 * unexpected string would otherwise silently fall through to "allow access".
 */
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid().primaryKey().defaultRandom(),
    organisationId: uuid()
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    stripeSubscriptionId: text(),
    stripePriceId: text(),
    status: subscriptionStatus().notNull(),
    currentPeriodStart: timestamp({ withTimezone: true }),
    currentPeriodEnd: timestamp({ withTimezone: true }),
    cancelAtPeriodEnd: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("subscriptions_organisation_id_unique").on(table.organisationId),
    unique("subscriptions_stripe_subscription_id_unique").on(
      table.stripeSubscriptionId,
    ),
    // Webhooks look rows up by status (e.g. dunning lists `past_due`), which is
    // cheap and selective once the table grows.
    index("subscriptions_status_idx").on(table.status),
  ],
);

export type Subscription = typeof subscriptions.$inferSelect;
export type NewSubscription = typeof subscriptions.$inferInsert;
export type SubscriptionStatus = (typeof subscriptionStatus.enumValues)[number];
