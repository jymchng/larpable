import {
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

/**
 * Identity tables.
 *
 * WHY these shapes: Better Auth owns authentication, and its Drizzle adapter
 * writes these four tables directly. The columns match what the adapter reads
 * and writes (with `usePlural: true`, hence the plural table names), so signing
 * in never needs a second migration or a hand-written data path.
 *
 * WHY no column-name strings: `casing: "snake_case"` is configured once on the
 * `drizzle()` instance and in `drizzle.config.ts`. Postgres therefore gets
 * `email_verified`, TypeScript keeps `emailVerified`, and a column is named in
 * exactly one place (the TS key). Index and constraint names stay explicit
 * because they are part of the SQL contract used by migrations and by
 * `ON CONFLICT` clauses.
 */

export const users = pgTable(
  "users",
  {
    // Better Auth generates opaque string ids, so the primary keys are `text`.
    id: text().primaryKey(),
    name: text().notNull(),
    email: text().notNull(),
    emailVerified: boolean().notNull().default(false),
    image: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("users_email_unique").on(table.email)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: text().primaryKey(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    // A session token is a bearer credential: it must never collide.
    token: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    ipAddress: text(),
    userAgent: text(),
    userId: text().notNull(),
  },
  (table) => [
    unique("sessions_token_unique").on(table.token),
    // Session lookups are always "all sessions for this user" (sign-out
    // everywhere, device lists), so the FK gets its own index.
    index("sessions_user_id_idx").on(table.userId),
  ],
);

export const accounts = pgTable(
  "accounts",
  {
    id: text().primaryKey(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: text().notNull(),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: timestamp({ withTimezone: true }),
    refreshTokenExpiresAt: timestamp({ withTimezone: true }),
    scope: text(),
    // Null for OAuth-only accounts; hashed for the email/password provider.
    password: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One row per (provider, external account id): prevents linking the same
    // Google/GitHub identity twice to different users.
    unique("accounts_provider_id_account_id_unique").on(
      table.providerId,
      table.accountId,
    ),
    index("accounts_user_id_idx").on(table.userId),
  ],
);

export const verifications = pgTable(
  "verifications",
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Every verification redeem looks up by identifier then deletes the row.
    index("verifications_identifier_idx").on(table.identifier),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;
export type Verification = typeof verifications.$inferSelect;
export type NewVerification = typeof verifications.$inferInsert;
