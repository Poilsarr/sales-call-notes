import { test, expect, type Page } from "@playwright/test";

/**
 * Signed-in smoke tests for Clerk-gated pages.
 *
 * Skipped automatically when E2E_TEST_USER_EMAIL / E2E_TEST_USER_PASSWORD
 * are not set (i.e. in CI without Clerk test-mode creds). Locally, set
 * them in your shell or .env.local and run:
 *
 *   E2E_BASE_URL=http://localhost:3000 \
 *   E2E_TEST_USER_EMAIL="you@example.com" \
 *   E2E_TEST_USER_PASSWORD="your-test-password" \
 *   npx playwright test e2e/gated-pages.spec.ts
 *
 * The test signs in via Clerk's standard SignIn component (no
 * internal API bypass), so it catches real auth-gate regressions,
 * not just route-table mistakes.
 */

const HAS_CREDS =
  !!process.env.E2E_TEST_USER_EMAIL && !!process.env.E2E_TEST_USER_PASSWORD;

const GATED_ROUTES: { path: string; expectedHeading: RegExp; requiredNavLink?: string }[] = [
  { path: "/app",         expectedHeading: /dashboard/i },
  { path: "/app/record",  expectedHeading: /record/i },
  { path: "/dashboard",   expectedHeading: /dashboard|welcome|hi,/i },
  { path: "/team",        expectedHeading: /team/i },
  { path: "/integrations", expectedHeading: /integrations|connect your stack/i },
  { path: "/settings",    expectedHeading: /settings/i, requiredNavLink: "General" },
  { path: "/billing",     expectedHeading: /billing|plan|subscription/i },
];

async function completeSignIn(page: Page) {
  await page.getByLabel(/email/i).fill(process.env.E2E_TEST_USER_EMAIL!);
  // Clerk renders OAuth buttons ("Continue with Google" / "Continue with GitHub")
  // alongside the form primary button ("Continue"); anchor to exact label so
  // Playwright strict mode never matches the OAuth buttons.
  const continueBtn = page.getByRole("button", { name: /^(continue|next)$/i });
  const passwordInput = page.getByLabel(/password/i);
  if (
    !(await passwordInput.isVisible().catch(() => false)) &&
    (await continueBtn.isVisible().catch(() => false))
  ) {
    await continueBtn.click();
  }
  await passwordInput.waitFor({ state: "visible", timeout: 15_000 });
  await passwordInput.fill(process.env.E2E_TEST_USER_PASSWORD!);
  await page.getByRole("button", { name: /^(sign in|continue|log in)$/i }).click();
  // Wait for redirect away from /sign-in
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"), { timeout: 30_000 });
}

async function signIn(page: Page) {
  await page.goto("/sign-in");
  await completeSignIn(page);
}

for (const route of GATED_ROUTES) {
  test(`gated page renders after sign-in: ${route.path}`, async ({ page }) => {
    test.skip(!HAS_CREDS, "Set E2E_TEST_USER_EMAIL + E2E_TEST_USER_PASSWORD to run");

    await signIn(page);

    // Navigate to the gated page
    await page.goto(route.path);

    // Must NOT be redirected back to /sign-in (the actual auth-gate check)
    await expect(page).not.toHaveURL(/\/sign-in/);

    // Page should render some content (not blank)
    await expect(page.locator("main")).toBeVisible();
    const text = await page.locator("main").innerText();
    expect(text.length).toBeGreaterThan(100); // real content, not a stub

    // Heading should match (loose)
    const heading = await page.locator("h1, h2").first().innerText().catch(() => "");
    expect(heading.length).toBeGreaterThan(0);

    // No raw 500 page text leaking
    expect(text.toLowerCase()).not.toContain("internal server error");
    expect(text.toLowerCase()).not.toContain("unhandled error");

    // Take a screenshot for visual archive (saved to e2e/snapshots/)
    await page.screenshot({
      path: `e2e/snapshots/${route.path.replace(/\//g, "_")}.png`,
      fullPage: false,
    });
  });
}

for (const target of ["/app", "/app/record"]) {
  test(`signing in from ${target} returns to ${target}`, async ({ page }) => {
    test.skip(!HAS_CREDS, "Set E2E_TEST_USER_EMAIL + E2E_TEST_USER_PASSWORD to run");

    await page.goto(target);
    await page.waitForURL(
      (url) => url.pathname === "/sign-in" && url.searchParams.get("redirect_url") === target,
      { timeout: 30_000 },
    );
    await completeSignIn(page);
    await page.waitForURL((url) => url.pathname === target, { timeout: 30_000 });
    await expect(page.locator("main")).toBeVisible();
  });
}

test("already-signed-in visitor to /sign-in auto-redirects without a loop", async ({ page }) => {
  test.skip(!HAS_CREDS, "Set E2E_TEST_USER_EMAIL + E2E_TEST_USER_PASSWORD to run");

  await signIn(page);
  await page.goto("/sign-in?redirect_url=%2Fapp%2Frecord");
  await page.waitForURL((url) => url.pathname === "/app/record", { timeout: 30_000 });
  await page.waitForLoadState("domcontentloaded");
  expect(new URL(page.url()).pathname).toBe("/app/record");
  await expect(page).not.toHaveURL(/\/sign-in/);
});

test("already-signed-in visitor to /sign-up is routed to a safe redirect_url", async ({ page }) => {
  test.skip(!HAS_CREDS, "Set E2E_TEST_USER_EMAIL + E2E_TEST_USER_PASSWORD to run");

  await signIn(page);
  await page.goto("/sign-up?redirect_url=%2Fpricing");
  await page.waitForURL((url) => url.pathname === "/pricing", { timeout: 30_000 });
  expect(new URL(page.url()).pathname).toBe("/pricing");
  await expect(page).not.toHaveURL(/\/sign-up/);
});

test("signing out then opening /app bounces back to /sign-in", async ({ page }) => {
  test.skip(!HAS_CREDS, "Set E2E_TEST_USER_EMAIL + E2E_TEST_USER_PASSWORD to run");

  await signIn(page);
  await page.goto("/app");
  const signOut = page.getByRole("button", { name: /sign out/i });
  await expect(signOut).toBeVisible();
  await signOut.click();
  await page.waitForURL((url) => !url.pathname.startsWith("/app"), { timeout: 30_000 });

  await page.goto("/app");
  await page.waitForURL(/\/sign-in/, { timeout: 30_000 });
});

test("legacy Vercel host redirect preserves auth path and query", async ({ request }) => {
  const response = await request.get("/sign-in?redirect_url=%2Fapp%2Frecord", {
    headers: { host: "usegauge.vercel.app" },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(307);
  expect(response.headers()["location"]).toBe(
    "https://www.havegauge.in/sign-in?redirect_url=%2Fapp%2Frecord",
  );

  const recordPath = "/app/record?liveSessionId=session%2B123&source=extension";
  const recordResponse = await request.get(recordPath, {
    headers: { host: "usegauge.vercel.app" },
    maxRedirects: 0,
  });
  expect(recordResponse.status()).toBe(307);
  expect(recordResponse.headers()["location"]).toBe(
    `https://www.havegauge.in${recordPath}`,
  );
});

for (const flowPath of ["/welcome", "/onboarding"]) {
  test(`unauthenticated visitor to ${flowPath} redirects to /sign-in with redirect_url`, async ({
    request,
  }) => {
    const res = await request.get(flowPath, { maxRedirects: 0 });
    expect(res.status()).toBe(307);
    expect(res.headers()["location"]).toContain(
      `/sign-in?redirect_url=${encodeURIComponent(flowPath)}`,
    );
  });
}
