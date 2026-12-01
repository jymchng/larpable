// Side-effect import: `tsx` does not read `.env`, so the variables must exist
// before `../src/db` is imported below. `dotenv` is already a devDependency and
// keeps the seed runnable outside the Next.js runtime.
import "dotenv/config";

import { eq } from "drizzle-orm";

/**
 * Seeds a development database with one playable tenant.
 *
 * Run with `pnpm db:seed` (see package.json).
 *
 * WHY idempotent: a seed that fails on the second run makes every demo script
 * flaky and forces developers to drop the database first. Every step here is
 * keyed on a natural unique value (a slug, an email) and is skipped when the row
 * already exists, so the script is safe to re-run after any change.
 *
 * WHY the environment is loaded first and the client lazily: `dotenv/config`
 * reads `.env` at import time, but `../src/db` must not be evaluated until the
 * variables exist, because the client reads `DATABASE_URL` when it connects.
 */

const DEMO_ORG_SLUG = "acme";
const DEMO_USER_EMAIL = "owner@acme.test";

async function main() {
  const { getDb } = await import("./index");
  const { memberships, organisations, projects, users } = await import(
    "./schema/index"
  );

  const db = getDb();

  const [existingOrg] = await db
    .select({ id: organisations.id })
    .from(organisations)
    .where(eq(organisations.slug, DEMO_ORG_SLUG))
    .limit(1);

  if (existingOrg) {
    console.info(`Seed skipped: organisation "${DEMO_ORG_SLUG}" already exists.`);
    return;
  }

  const [existingUser] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, DEMO_USER_EMAIL))
    .limit(1);

  const orgId = await db.transaction(async (tx) => {
    const [org] = await tx
      .insert(organisations)
      .values({ name: "Acme", slug: DEMO_ORG_SLUG, plan: "free" })
      .returning({ id: organisations.id });

    if (!org) {
      throw new Error("Inserting the demo organisation returned no row.");
    }

    // Create the demo user only if Better Auth has not already registered it;
    // the password hash belongs to Better Auth's email/password flow, so a
    // seeded user has no credential until it signs up properly.
    let userId = existingUser?.id;

    if (!userId) {
      const [user] = await tx
        .insert(users)
        .values({
          id: crypto.randomUUID(),
          name: "Acme Owner",
          email: DEMO_USER_EMAIL,
          emailVerified: true,
        })
        .returning({ id: users.id });

      if (!user) {
        throw new Error("Inserting the demo user returned no row.");
      }

      userId = user.id;
    }

    await tx.insert(memberships).values({
      organisationId: org.id,
      userId,
      role: "owner",
    });

    await tx.insert(projects).values([
      {
        organisationId: org.id,
        name: "Website relaunch",
        description: "Marketing site refresh with a new design system.",
        status: "active",
        createdBy: userId,
      },
      {
        organisationId: org.id,
        name: "Onboarding flow",
        description: "Cut time-to-first-value for new sign-ups.",
        status: "active",
        createdBy: userId,
      },
      {
        organisationId: org.id,
        name: "Q1 billing migration",
        description: "Move legacy invoices onto Stripe.",
        status: "completed",
        createdBy: userId,
      },
    ]);

    return org.id;
  });

  console.info(
    `Seeded organisation ${orgId} (${DEMO_ORG_SLUG}) with owner ${DEMO_USER_EMAIL} and 3 projects.`,
  );
}

main()
  .then(async () => {
    // `postgres` keeps sockets open, so the process must be told to drain or the
    // script hangs after printing success.
    const { getDb } = await import("./index");
    await getDb().$client.end({ timeout: 5 });
  })
  .catch(async (error: unknown) => {
    console.error(error);
    try {
      const { getDb } = await import("./index");
      await getDb().$client.end({ timeout: 5 });
    } catch {
      // Nothing to close if the client never opened.
    }
    process.exitCode = 1;
  });
