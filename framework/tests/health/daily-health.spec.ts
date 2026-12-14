import { expect, test } from '../../fixtures';
import { hasCredentials, env } from '../../config/env';

/**
 * @health — daily production health checks. Strictly read-only (never tagged @destructive), fast,
 * and safe to schedule against a read-only environment: availability, latency budgets, sign-in,
 * key journeys rendering, and no client-side errors.
 */
const PAGES = [
  { path: '/', name: 'Home' },
  { path: '/catalog', name: 'Catalog' },
  { path: '/login', name: 'Sign in' },
  { path: '/cart', name: 'Cart' },
];
const PAGE_BUDGET_MS = 3_000;
const API_BUDGET_MS = 1_000;

test.describe('Daily health', { tag: ['@health'] }, () => {
  test('service health endpoint is up within budget', { annotation: { type: 'TC', description: 'TC-4001' } }, async ({ page }) => {
    const t0 = Date.now();
    const res = await page.request.get('/api/health');
    const ms = Date.now() - t0;
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('ok');
    expect(ms, `/api/health took ${ms} ms`).toBeLessThan(API_BUDGET_MS);
  });

  for (const p of PAGES) {
    test(`${p.name} page loads without errors`, { annotation: { type: 'TC', description: `TC-40${10 + PAGES.indexOf(p)}` } }, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      const failed: string[] = [];
      page.on('response', (r) => { if (r.status() >= 500) failed.push(`${r.status()} ${r.url()}`); });

      const t0 = Date.now();
      const res = await page.goto(p.path, { waitUntil: 'load' });
      const ms = Date.now() - t0;
      expect(res?.status(), `${p.path} status`).toBeLessThan(400);
      await expect(page.getByRole('main')).toBeVisible();
      expect(ms, `${p.path} loaded in ${ms} ms`).toBeLessThan(PAGE_BUDGET_MS);
      expect(failed, 'server errors while loading').toEqual([]);
      expect(errors, 'browser console / page errors').toEqual([]);
    });
  }

  test('product API answers within budget with data', { annotation: { type: 'TC', description: 'TC-4020' } }, async ({ api }) => {
    const { response, ms } = await api.timed((ctx) => ctx.get('/api/products'));
    expect(response.status()).toBe(200);
    expect((await response.json()).items.length, 'catalog is not empty').toBeGreaterThan(0);
    expect(ms, `/api/products took ${ms} ms`).toBeLessThan(API_BUDGET_MS);
  });

  test('customers can sign in (read-only)', { annotation: { type: 'TC', description: 'TC-4021' } }, async ({ apiAs }) => {
    test.skip(!hasCredentials('customer'), 'No customer credentials for this environment');
    const customer = await apiAs('customer');
    const me = await customer.ctx.get('/api/me');
    expect(me.status()).toBe(200);
    expect((await me.json()).role).toBe('customer');
  });

  test('HTTPS certificate is served for https environments', { annotation: { type: 'TC', description: 'TC-4022' } }, async ({ page }) => {
    test.skip(!env.baseURL.startsWith('https://'), 'Environment is not served over HTTPS');
    const res = await page.goto('/');
    const sec = await res?.securityDetails();
    expect(sec, 'TLS details').toBeTruthy();
    const daysLeft = ((sec!.validTo ?? 0) * 1000 - Date.now()) / 86_400_000;
    expect(daysLeft, `certificate expires in ${Math.floor(daysLeft)} days`).toBeGreaterThan(14);
  });
});
