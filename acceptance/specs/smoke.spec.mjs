import { test, expect } from '@playwright/test';
import { BASE_URL } from '../environment.mjs';

// Browser must never navigate to real partner sites during QA.
test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === BASE_URL ? route.continue() : route.abort());
});

test('A00: live server and real PostgreSQL readiness', async ({ request }) => {
  const live = await request.get('/api/live');
  expect(live.status()).toBe(200);
  expect(await live.json()).toEqual({ ok: true, service: 'jewelry-market' });
  const health = await request.get('/api/health');
  expect(health.status()).toBe(200);
  expect(await health.json()).toMatchObject({ ok: true, database: 'ok' });
});

test('A00: real catalog API, no demo', async ({ request }) => {
  const response = await request.get('/api/catalog');
  expect(response.status()).toBe(200);
  const payload = await response.json();
  expect(payload.demo).toBe(false);
  expect(payload.ready).toBe(true);
  expect(Array.isArray(payload.products)).toBe(true);
});

test('A00: storefront and employee login render', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  expect((await page.goto('/')).status()).toBe(200);
  await expect(page).toHaveTitle('Ювелирный Маркет');
  await expect(page.locator('h1')).toHaveText('Ювелирный Маркет');
  expect((await page.goto('/catalog')).status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Каталог украшений' })).toBeVisible();
  expect((await page.goto('/admin/login')).status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Вход для сотрудников' })).toBeVisible();
  expect(errors).toEqual([]);
});
