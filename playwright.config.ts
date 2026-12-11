import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests against a production build. The Supabase URL points at a
 * closed local port on purpose: these tests cover everything reachable
 * without a database (routing, auth redirects, the login form, machine
 * endpoints, security headers). Authenticated flows need `supabase start`
 * (Docker); see docs/TESTING.md.
 */
const PORT = 3100;
export const E2E_WORKER_SECRET = "e2e-worker-secret-0123456789abcdefghijkl";

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `pnpm exec next build && pnpm exec next start -p ${PORT} -H 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    timeout: 240_000,
    reuseExistingServer: false,
    env: {
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54399",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_e2e_placeholder_not_a_real_key",
      SUPABASE_SECRET_KEY: "sb_secret_e2e_placeholder_not_a_real_key",
      WORKER_SECRET: E2E_WORKER_SECRET,
      LIVE_SIDE_EFFECTS_ENABLED: "false",
    },
  },
});
