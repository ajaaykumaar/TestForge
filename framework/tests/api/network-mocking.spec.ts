import { expect, test } from '../../fixtures';

/**
 * @api (browser side) — page.route() chaos: injected 500s, latency and offline mode.
 * Verifies the UI degrades gracefully instead of crashing. Runs in every browser project.
 */
test.describe('Network resilience', { tag: ['@api'] }, () => {
  test.beforeEach(async ({ pm }) => {
    await pm.catalog.open();
    await pm.catalog.addToCart('Mechanical Keyboard');
    await pm.cart.open();
  });

  test('promo API returns 500 → inline error, no crash', { annotation: { type: 'TC', description: 'TC-2101' } }, async ({ pm, network, diagnostics }) => {
    await network.failWith('**/api/cart/promo', 500, { error: 'Promo service unavailable' });
    await pm.cart.applyPromo('SAVE20');
    await pm.cart.expectPromoError('Promo service unavailable');
    expect(network.hitCount('**/api/cart/promo')).toBe(1);
    expect(diagnostics.pageErrors).toEqual([]);
  });

  test('slow promo API (1.5s latency) still completes', { annotation: { type: 'TC', description: 'TC-2102' } }, async ({ pm, network }) => {
    await network.delay('**/api/cart/promo', 1500);
    const t0 = Date.now();
    await pm.cart.applyValidPromo('SAVE20');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1500);
  });

  test('offline → error surfaced; back online → recovers', { annotation: { type: 'TC', description: 'TC-2103' } }, async ({ pm, network }) => {
    await network.goOffline();
    await pm.cart.applyPromo('SAVE20');
    await expect(pm.cart.ui.promoError).toBeVisible();
    await expect(pm.cart.ui.promoError).not.toBeEmpty();
    await network.goOnline();
    await pm.cart.applyValidPromo('SAVE20');
  });
});
