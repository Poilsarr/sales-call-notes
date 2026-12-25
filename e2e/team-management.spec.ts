import { test, expect } from '@playwright/test';

test('team page requires auth', async ({ request }) => {
  const response = await request.get('/team', { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  const redirect = new URL(response.headers().location, response.url());
  expect(redirect.origin).toBe(new URL(response.url()).origin);
  expect(redirect.pathname).toBe('/sign-in');
  expect(redirect.searchParams.get('redirect_url')).toBe('/team');
});
