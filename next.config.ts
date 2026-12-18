import type { NextConfig } from "next";

/**
 * Cache Components is intentionally OFF. Every page in this CRM is
 * tenant-specific, permission-gated and live, so all rendering happens at
 * request time after an auth check. See docs/ARCHITECTURE.md ("Rendering").
 */
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // No Next.js DevTools button in development. Errors still show a badge when they happen.
  devIndicators: false,
  // Loaded from node_modules at run time instead of bundled (server only; see src/lib/supabase/server-fetch.ts).
  serverExternalPackages: ["undici"],
  // The fonts embedded in order documents (src/lib/documents), read from disk by the routes that make them:
  // the job worker, the customer file (staff can make a missing letter of authorisation there) and the
  // owner's sample letter.
  outputFileTracingIncludes: {
    "/api/internal/worker": ["./src/lib/documents/fonts/**/*"],
    "/api/documents/**": ["./src/lib/documents/fonts/**/*"],
    "/businesses/**": ["./src/lib/documents/fonts/**/*"],
  },
  experimental: {
    // Keep pages the member just saw in the client cache for 30 s, so going
    // back or switching between recent pages is instant. Every mutation calls
    // refresh(), which clears it; live views poll on their own. `static` covers
    // pages loaded ahead of the click (IntentLink in the sidebar and page
    // tabs): the same 30 s, so nothing shown is older than that.
    staleTimes: { dynamic: 30, static: 30 },
    // Tree-shake large icon and chart libraries per page.
    optimizePackageImports: ["lucide-react", "recharts"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
