import { test, expect } from "@playwright/test";

test.describe("Homepage access + Gmail/GitHub auth gate", () => {
  test("homepage (/) renders publicly with Gmail/Google and GitHub login options", async ({
    page,
  }) => {
    const response = await page.goto("/");
    expect(response?.status()).toBe(200);

    await expect(page.locator("h1")).toBeVisible();
    await expect(page.getByTestId("homepage-auth-bar")).toBeVisible();
    await expect(page.getByTestId("oauth-google-btn")).toBeVisible();
    await expect(page.getByTestId("oauth-github-btn")).toBeVisible();
  });

  test("clicking gated options (Features, Pricing, Live demo) on homepage opens auth gate modal", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");

    // Click Features in nav
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Features" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/Sign in to view Features/i);
    await expect(dialog).toContainText(/Google \(Gmail\)/i);
    await expect(dialog).toContainText(/GitHub/i);
    await expect(page).toHaveURL(/\/$/);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // Click Pricing in nav
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Pricing" }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/Sign in to view Pricing/i);
    await expect(page).toHaveURL(/\/$/);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // Click Watch demo hero CTA
    await page.getByRole("link", { name: /Watch demo/i }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/Sign in to view Live Demo/i);
  });

  for (const gatedPath of [
    "/features",
    "/pricing",
    "/integrations",
    "/extension",
    "/demo",
    "/live",
    "/blog",
    "/security",
    "/app",
    "/dashboard",
  ]) {
    test(`direct navigation to ${gatedPath} redirects unauthenticated visitor to /sign-in`, async ({
      request,
    }) => {
      const res = await request.get(gatedPath, { maxRedirects: 0 });
      expect(res.status()).toBe(307);
      expect(res.headers()["location"]).toContain(
        `/sign-in?redirect_url=${encodeURIComponent(gatedPath)}`,
      );
    });
  }

  for (const publicPath of ["/", "/privacy", "/terms", "/offline", "/sign-in", "/sign-up", "/sso-callback"]) {
    test(`public/auth route ${publicPath} does not redirect unauthenticated visitor`, async ({
      request,
    }) => {
      const res = await request.get(publicPath, { maxRedirects: 0 });
      expect(res.status()).toBe(200);
    });
  }

  test("unauthenticated /api/auth/sync returns 401", async ({ request }) => {
    const res = await request.post("/api/auth/sync", { data: { entryPath: "/features" } });
    expect(res.status()).toBe(401);
  });
});
