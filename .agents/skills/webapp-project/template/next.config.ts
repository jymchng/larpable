import type { NextConfig } from "next";

/**
 * Security headers are set here rather than only in the proxy so that static
 * assets served by Next also carry them. Keep CSP in one place; the report-only
 * variant exists so a new third-party script cannot break production silently.
 */
const isDev = process.env.NODE_ENV !== "production";

const contentSecurityPolicy = [
  "default-src 'self'",
  // Next injects inline bootstrap scripts; 'unsafe-inline' is required unless
  // nonces are wired through the proxy (see references/security.md).
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://api.stripe.com" + (isDev ? " ws: wss:" : ""),
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: "standalone",
  // Native/driver packages must not be bundled by the server compiler.
  serverExternalPackages: ["postgres", "stripe"],
  typedRoutes: true,
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "avatars.githubusercontent.com" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
    ],
  },
  // Synchronous on purpose: the header table is static, and Next accepts a
  // plain array from `headers()`.
  headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

let exportedConfig: NextConfig = nextConfig;

// Bundle analysis is opt-in so the analyzer is never part of a production build.
if (process.env.ANALYZE === "true") {
  const { default: withBundleAnalyzer } = await import("@next/bundle-analyzer");
  exportedConfig = withBundleAnalyzer({ enabled: true })(nextConfig);
}

export default exportedConfig;
