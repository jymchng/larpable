import { relations } from "drizzle-orm";

import { accounts, sessions, users } from "./schema/auth";
import { subscriptions } from "./schema/billing";
import { memberships, organisations } from "./schema/organisations";
import { projects } from "./schema/projects";

/**
 * Drizzle relation metadata.
 *
 * WHY a separate module: relations reference both sides (users -> memberships ->
 * organisations), so declaring them next to the tables would create import
 * cycles between the table modules. Everything lives here instead, and
 * `src/db/index.ts` merges it into the schema passed to `drizzle()`, which is
 * what makes `db.query.organisations.findMany({ with: { memberships: true } })`
 * type-check and resolve in a single query.
 */

export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(sessions),
  accounts: many(accounts),
  memberships: many(memberships),
  // Paired with `projectsRelations.createdBy`; without this side the reverse
  // lookup `users -> createdProjects` would have no counterpart to bind to.
  createdProjects: many(projects),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, {
    fields: [sessions.userId],
    references: [users.id],
  }),
}));

export const accountsRelations = relations(accounts, ({ one }) => ({
  user: one(users, {
    fields: [accounts.userId],
    references: [users.id],
  }),
}));

export const organisationsRelations = relations(
  organisations,
  ({ many, one }) => ({
    memberships: many(memberships),
    projects: many(projects),
    // One-to-one: `subscriptions.organisation_id` is unique, so this is a
    // singular relation rather than `many(subscriptions)`.
    subscription: one(subscriptions),
  }),
);

export const membershipsRelations = relations(memberships, ({ one }) => ({
  organisation: one(organisations, {
    fields: [memberships.organisationId],
    references: [organisations.id],
  }),
  user: one(users, {
    fields: [memberships.userId],
    references: [users.id],
  }),
}));

export const subscriptionsRelations = relations(subscriptions, ({ one }) => ({
  organisation: one(organisations, {
    fields: [subscriptions.organisationId],
    references: [organisations.id],
  }),
}));

/**
 * Projects link to two different tables, so both sides must be declared or
 * Drizzle refuses to guess: `organisations.projects` only resolves because the
 * `one(organisations)` below exists to pair with it.
 */
export const projectsRelations = relations(projects, ({ one }) => ({
  organisation: one(organisations, {
    fields: [projects.organisationId],
    references: [organisations.id],
  }),
  createdBy: one(users, {
    fields: [projects.createdBy],
    references: [users.id],
  }),
}));
