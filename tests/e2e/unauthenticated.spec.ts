import { expect, test } from "@playwright/test";
import { E2E_WORKER_SECRET } from "../../playwright.config";

test.describe("signed-out access", () => {
  test("redirects the root and protected pages to sign-in, preserving the destination", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);

    await page.goto("/automation");
    await expect(page).toHaveURL(/\/login\?next=%2Fautomation$/);

    await page.goto("/admin/audit-logs");
    await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Faudit-logs$/);

    // Phase 2 pages, including dynamic routes and query strings.
    await page.goto("/discovery/new");
    await expect(page).toHaveURL(/\/login\?next=%2Fdiscovery%2Fnew$/);
    await page.goto("/businesses?state=NSW");
    await expect(page).toHaveURL(/\/login\?next=%2Fbusinesses%3Fstate%3DNSW$/);
    await page.goto("/admin/integrations");
    await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Fintegrations$/);

    // Phase 3 pages.
    for (const path of ["/reviews/assessments", "/reviews/queue", "/opportunities", "/opportunities/scoring", "/leads", "/analytics/probabilities"]) {
      await page.goto(path);
      await expect(page).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(path)}$`));
    }
    await page.goto("/opportunities/00000000-0000-4000-8000-000000000001");
    await expect(page).toHaveURL(/\/login\?next=%2Fopportunities%2F00000000-0000-4000-8000-000000000001$/);
  });

  test("shows an accessible staff sign-in form with no public sign-up", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Staff sign in" })).toBeVisible();
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
    await expect(page.getByText(/no public sign-up/i)).toBeVisible();
    await expect(page.getByRole("link", { name: /sign up|register/i })).toHaveCount(0);
  });

  test("validates input on the server before contacting the auth service", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByLabel("Password").fill("whatever");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Enter a valid email address.")).toBeVisible();
  });

  test("reports an unavailable auth service without blaming the password", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill("staff@example.com");
    await page.getByLabel("Password").fill("correct horse battery staple");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText(/temporarily unavailable/i)).toBeVisible();
  });

  test("never redirects off-site after sign-in", async ({ page }) => {
    await page.goto("/login?next=//evil.example/steal");
    await expect(page.locator('input[name="next"]')).toHaveValue("/");
  });
});

test.describe("machine endpoints", () => {
  test("health probe reports configuration without revealing values", async ({ request }) => {
    const response = await request.get("/api/health");
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ status: "ok", configured: true });
    expect(JSON.stringify(body)).not.toContain("e2e");
    expect(response.headers()["cache-control"]).toContain("no-store");
  });

  test("worker endpoint rejects missing or wrong credentials", async ({ request }) => {
    expect((await request.post("/api/internal/worker")).status()).toBe(401);
    const wrong = await request.post("/api/internal/worker", { headers: { authorization: "Bearer nope" } });
    expect(wrong.status()).toBe(401);
    expect(wrong.headers()["www-authenticate"]).toBe("Bearer");
    expect((await request.get("/api/internal/worker")).status()).toBe(405);
  });

  test("worker endpoint authenticates, then fails safely when the database is unreachable", async ({ request }) => {
    const response = await request.post("/api/internal/worker", {
      headers: { authorization: `Bearer ${E2E_WORKER_SECRET}` },
      data: { trigger: "manual" },
    });
    expect(response.status()).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "Worker run failed." });
  });
});

test("sets security headers on every page", async ({ request }) => {
  const response = await request.get("/login");
  const headers = response.headers();
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["x-powered-by"]).toBeUndefined();
});
