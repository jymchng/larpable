import Link from "next/link";
import { ArrowRight, Building2, CreditCard, ShieldCheck, Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getSession } from "@/server/auth/session";

const FEATURES = [
  {
    icon: Building2,
    title: "Organisations, not users",
    description:
      "Every record belongs to an organisation. Slugs are resolved once per request, so a tenant can never be guessed from an id.",
  },
  {
    icon: ShieldCheck,
    title: "Authorisation in one place",
    description:
      "Role checks and resource scoping live in the server layer — pages render data they have already been allowed to read.",
  },
  {
    icon: Users,
    title: "Roles that mean something",
    description:
      "Owners, admins and members each get the actions their role allows, with the same rules enforced in the UI and the server action.",
  },
  {
    icon: CreditCard,
    title: "Billing per organisation",
    description:
      "Stripe checkout and the billing portal are keyed by organisation, so upgrading one workspace never touches another.",
  },
] as const;

const STACK = [
  "Next.js App Router",
  "React Server Components",
  "Better Auth",
  "Drizzle ORM",
  "Stripe billing",
  "Tailwind CSS",
  "Vitest + Playwright",
] as const;

/** Public marketing page. It is the only route that reads state before login. */
export default async function LandingPage() {
  const session = await getSession();
  const signedIn = Boolean(session?.user);

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <span
              aria-hidden="true"
              className="grid size-8 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-foreground"
            >
              A
            </span>
            Acme
          </Link>

          <nav className="flex items-center gap-2" aria-label="Account">
            {signedIn ? (
              <Button asChild>
                <Link href="/dashboard">
                  Open dashboard
                  <ArrowRight className="size-4" aria-hidden="true" />
                </Link>
              </Button>
            ) : (
              <>
                <Button asChild variant="ghost">
                  <Link href="/login">Sign in</Link>
                </Button>
                <Button asChild>
                  <Link href="/register">Get started</Link>
                </Button>
              </>
            )}
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <section className="mx-auto w-full max-w-6xl px-4 py-20 sm:px-6 lg:py-28">
          <div className="max-w-3xl">
            <Badge variant="secondary" className="mb-6">
              Multi-tenant by default
            </Badge>
            <h1 className="text-balance text-4xl font-semibold tracking-tight sm:text-5xl lg:text-6xl">
              Ship the workspace your product needs — not the plumbing.
            </h1>
            <p className="mt-6 max-w-2xl text-pretty text-lg leading-relaxed text-muted-foreground">
              Organisations, memberships, roles, projects and billing are already wired end to end.
              Every page you add is a page you get to keep, because the tenant boundary is handled in
              the server layer instead of sprinkled through components.
            </p>
            <div className="mt-10 flex flex-wrap items-center gap-3">
              <Button asChild size="lg">
                <Link href={signedIn ? "/dashboard" : "/register"}>
                  {signedIn ? "Go to your workspace" : "Create an account"}
                  <ArrowRight className="size-4" aria-hidden="true" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <Link href={signedIn ? "/dashboard" : "/login"}>
                  {signedIn ? "Switch organisation" : "Sign in instead"}
                </Link>
              </Button>
            </div>
          </div>

          <ul className="mt-14 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
            {STACK.map((item) => (
              <li key={item} className="flex items-center gap-2">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-primary/60" />
                {item}
              </li>
            ))}
          </ul>
        </section>

        <section
          aria-labelledby="features-heading"
          className="border-t border-border/60 bg-muted/30"
        >
          <div className="mx-auto w-full max-w-6xl px-4 py-20 sm:px-6">
            <h2 id="features-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
              The hard parts are already done
            </h2>
            <p className="mt-3 max-w-2xl text-muted-foreground">
              Each concern below is implemented once, in the layer that can guarantee it.
            </p>

            <ul className="mt-10 grid gap-6 sm:grid-cols-2">
              {FEATURES.map(({ icon: Icon, title, description }) => (
                <li key={title}>
                  <Card className="h-full">
                    <CardHeader>
                      <Icon className="size-5 text-primary" aria-hidden="true" />
                      <CardTitle className="mt-3 text-lg">{title}</CardTitle>
                      <CardDescription className="leading-relaxed">{description}</CardDescription>
                    </CardHeader>
                    <CardContent className="text-sm text-muted-foreground">
                      Enforced on the server, surfaced in the UI.
                    </CardContent>
                  </Card>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>

      <footer className="border-t border-border/60">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>© {new Date().getFullYear()} Acme. Built as a reference implementation.</p>
          <nav aria-label="Footer" className="flex items-center gap-4">
            <Link href="/login" className="hover:text-foreground">
              Sign in
            </Link>
            <Link href="/register" className="hover:text-foreground">
              Create account
            </Link>
            <Link href="/dashboard" className="hover:text-foreground">
              Dashboard
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
