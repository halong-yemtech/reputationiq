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
  experimental: {
    // Keep pages the member just saw in the client cache for 30 s, so going
    // back or switching between recent pages is instant. Every mutation calls
    // refresh(), which clears it; live views poll on their own.
    staleTimes: { dynamic: 30 },
    // Tree-shake large icon and chart libraries per page.
    optimizePackageImports: ["lucide-react", "recharts"],
    // Off on purpose. The proxy removes the `next-url` header for the static
    // pages beside drawer routes (src/lib/navigation/drawer-routes.ts) so they
    // open as pages. With this check on, Next answered every client
    // navigation or refresh of those pages with a 307 (the `_rsc` hash no
    // longer matched the headers); the router then failed and fell back to a
    // full reload after about 20 attempts. The check protects CDNs that cache
    // by URL alone; every response here is private and not cached.
    validateRSCRequestHeaders: false,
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
