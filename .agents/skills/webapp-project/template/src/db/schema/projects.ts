import { index, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { users } from "./auth";
import { organisations } from "./organisations";

export const projectStatus = pgEnum("project_status", [
  "active",
  "archived",
  "completed",
]);

/**
 * Tenant-scoped projects.
 *
 * WHY `organisation_id` is the first column in both indexes: every read in this
 * application filters by the active organisation before it filters by anything
 * else, so the tenant predicate must lead the index for Postgres to use it.
 *
 * WHY `created_by` is nullable with `set null`: a project outlives the account
 * that created it, and losing the author must not delete the tenant's data.
 *
 * WHY `deleted_at` rather than DELETE: restoring an archived project is a
 * support request, and a soft-deleted row keeps foreign keys (and audit trails)
 * intact until a deliberate purge.
 */
export const projects = pgTable(
  "projects",
  {
    id: uuid().primaryKey().defaultRandom(),
    organisationId: uuid()
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    name: text().notNull(),
    description: text(),
    status: projectStatus().notNull().default("active"),
    createdBy: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    // The dashboard's default list: newest-first inside one organisation.
    // The `created_at DESC` direction is part of the index so the sort is free.
    index("projects_organisation_id_created_at_idx").on(
      table.organisationId,
      table.createdAt.desc(),
    ),
    // "Show me the active projects" filter next to the tenant predicate.
    index("projects_organisation_id_status_idx").on(
      table.organisationId,
      table.status,
    ),
  ],
);

export type Project = typeof projects.$inferSelect;
export type NewProject = typeof projects.$inferInsert;
export type ProjectStatus = (typeof projectStatus.enumValues)[number];
