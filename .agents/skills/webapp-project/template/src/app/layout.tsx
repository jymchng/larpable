import type { Metadata, Viewport } from "next";
import { Toaster } from "sonner";

import { QueryProvider } from "@/components/shared/query-provider";
import { env } from "@/lib/env";

import "@/styles/globals.css";

/**
 * The root layout is the only place that may render <html> and <body>, so it
 * owns everything the whole document needs: metadata, the query provider and the
 * toast portal. Everything tenant-aware lives inside the `(dashboard)` group.
 */
const APP_NAME = "Acme";
const APP_DESCRIPTION =
  "A production-shaped Next.js template with multi-tenant organisations, projects and billing built in.";

export const metadata: Metadata = {
  // `metadataBase` makes every relative canonical/OG URL absolute.
  metadataBase: new URL(env.NEXT_PUBLIC_APP_URL),
  title: {
    default: `${APP_NAME} — multi-tenant workspaces`,
    // Individual pages only need to supply their own short title.
    template: `%s · ${APP_NAME}`,
  },
  description: APP_DESCRIPTION,
  applicationName: APP_NAME,
  openGraph: {
    type: "website",
    siteName: APP_NAME,
    title: `${APP_NAME} — multi-tenant workspaces`,
    description: APP_DESCRIPTION,
    url: env.NEXT_PUBLIC_APP_URL,
  },
  twitter: {
    card: "summary_large_image",
    title: `${APP_NAME} — multi-tenant workspaces`,
    description: APP_DESCRIPTION,
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Matches --background in both the light and the dark theme.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0f19" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-dvh bg-background font-sans text-foreground antialiased">
        {/* React Query must wrap every route so server-seeded and client-fetched data share one cache. */}
        <QueryProvider>
          {children}
          <Toaster position="top-right" richColors closeButton />
        </QueryProvider>
      </body>
    </html>
  );
}
