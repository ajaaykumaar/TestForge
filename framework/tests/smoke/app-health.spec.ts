import { env } from '../../config/env';
import { expect, test } from '../../fixtures';

/**
 * @smoke — critical-path health: the app boots on every public route with zero console errors,
 * zero uncaught exceptions and no failed same-origin requests; auth round-trip works.
 */
test.describe('App health', { tag: ['@smoke'] }, () => {
  for (const route of env.routes) {
    test(`boots cleanly: ${route}`, { annotation: { type: 'TC', description: 'TC-1001' } }, async ({ page, diagnostics }) => {
      const response = await page.goto(route);
      expect(response?.status(), `HTTP status of ${route}`).toBeLessThan(400);
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page).toHaveTitle(/\S/);
      diagnostics.expectClean();
    });
  }

  test('sign-in and sign-out round-trip', { tag: ['@sanity'], annotation: { type: 'TC', description: 'TC-1018' } }, async ({ pm, diagnostics }) => {
    test.skip(!env.credentials.customer.username, 'customer credentials not configured');
    await pm.login.open();
    await pm.login.signInSuccessfully(env.credentials.customer.username, env.credentials.customer.password);
    await pm.home.header.signOut();
    await expect(pm.home.header.link('Sign in')).toBeAttached();
    diagnostics.expectClean();
  });

  test('rejects invalid credentials with an accessible error', { annotation: { type: 'TC', description: 'TC-1019' } }, async ({ pm }) => {
    await pm.login.open();
    await pm.login.signIn('nobody@testforge.dev', 'wrong-password');
    await pm.login.expectError('Invalid email or password');
    await expect(pm.login.page).toHaveURL(/\/login/);
  });
});
