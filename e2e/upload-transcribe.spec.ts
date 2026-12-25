import { test, expect } from '@playwright/test';

const HAS_CREDS =
  !!process.env.E2E_TEST_USER_EMAIL && !!process.env.E2E_TEST_USER_PASSWORD;

test('home page renders', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('h1')).toBeVisible();
});

test('protected dashboard redirects to sign-in', async ({ request }) => {
  const res = await request.get('/dashboard', { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers()['location']).toContain('/sign-in?redirect_url=%2Fdashboard');
});

test('pricing page redirects unauthenticated visitors to sign-in', async ({ request }) => {
  const res = await request.get('/pricing', { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers()['location']).toContain('/sign-in?redirect_url=%2Fpricing');
});

test('pricing page shows plans when signed in', async ({ page }) => {
  test.skip(!HAS_CREDS, 'Set E2E_TEST_USER_EMAIL + E2E_TEST_USER_PASSWORD to verify signed-in pricing');
  await page.goto('/pricing');
  await expect(page.getByRole('heading', { name: 'Pro', exact: true })).toBeVisible();
});
