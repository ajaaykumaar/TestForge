import { expect, test } from '../../fixtures';

/**
 * @visual — screenshot regression with dynamic masks. Baselines: framework/baselines/<project>/...
 * Missing baselines are written on first run (updateSnapshots: 'missing');
 * "Approve Baseline" in the UI → POST /api/baselines/update re-runs with --update-snapshots.
 */
test.describe('Visual regression', { tag: ['@visual'] }, () => {
  test('home page', { annotation: { type: 'TC', description: 'TC-4001' } }, async ({ pm }) => {
    await pm.home.open();
    await expect(pm.home.page).toHaveScreenshot('home.png', {
      fullPage: true,
      mask: [pm.home.ui.liveClock],          // server timestamp changes on every load
    });
  });

  test('catalog grid', { annotation: { type: 'TC', description: 'TC-4007' } }, async ({ pm }) => {
    await pm.catalog.open();
    await pm.catalog.expectResultCount(8);
    await expect(pm.catalog.main).toHaveScreenshot('catalog-grid.png', { maxDiffPixelRatio: 0.02 });
  });

  test('cart with promo applied', { annotation: { type: 'TC', description: 'TC-4010' } }, async ({ pm }) => {
    await pm.catalog.open();
    await pm.catalog.addToCart('Pro Annual Plan');
    await pm.cart.open();
    await pm.cart.applyValidPromo('SAVE20');
    await expect(pm.cart.main).toHaveScreenshot('cart-promo.png', { mask: [pm.cart.header.ui.cartCount] });
  });
});
