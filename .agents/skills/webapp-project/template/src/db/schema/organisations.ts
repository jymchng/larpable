import { index, pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

import { users } from "./auth";

/**
 * Tenancy tables.
 *
 * WHY an explicit role enum: membership roles are a closed set that the
 * authorisation layer switches on, so Postgres enforces the vocabulary instead
 * of trusting application code to spell "owner" correctly.
 *
 * WHY uuid ids: organisations and memberships leak into URLs and audit logs, so
 * an unguessable, sortable-free id is preferable to a sequence. `defaultRandom()`
 * uses `gen_random_uuid()` (pgcrypto is built into PostgreSQL 13+), which means
 * inserts do not need a round-trip to learn their id.
 *
 * Column names come from `casing: "snake_case"`; index and constraint names are
 * written out so migrations stay stable.
 */

export const organisationRole = pgEnum("organisation_role", [
  "owner",
  "admin",
  "member",
]);

export const organisations = pgTable(
  "organisations",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    // Slugs appear in URLs, so they are the public unique handle.
    slug: text().notNull(),
    logo: text(),
    plan: text().notNull().default("free"),
    // Set once the org starts a Stripe checkout; unique so one Stripe customer
    // cannot be claimed by two tenants.
    stripeCustomerId: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    // Soft delete: billing history and audit trails must survive a "deleted" org.
    deletedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    unique("organisations_slug_unique").on(table.slug),
    unique("organisations_stripe_customer_id_unique").on(
      table.stripeCustomerId,
    ),
  ],
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid().primaryKey().defaultRandom(),
    organisationId: uuid()
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: organisationRole().notNull().default("member"),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // A user holds at most one role per organisation; this constraint is also
    // what makes `onConflictDoUpdate` the correct way to change a role.
    unique("memberships_organisation_id_user_id_unique").on(
      table.organisationId,
      table.userId,
    ),
    // The PK side is already covered by the unique constraint above; this index
    // serves "which organisations does this user belong to?" (the org switcher).
    index("memberships_user_id_idx").on(table.userId),
  ],
);

export type Organisation = typeof organisations.$inferSelect;
export type NewOrganisation = typeof organisations.$inferInsert;
export type Membership = typeof memberships.$inferSelect;
export type NewMembership = typeof memberships.$inferInsert;
export type MemberRole = (typeof organisationRole.enumValues)[number];
