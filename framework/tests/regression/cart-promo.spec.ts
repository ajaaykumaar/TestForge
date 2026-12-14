import { expect, test } from '../../fixtures';
import { PROMO_CASES } from '../../utils/data/factories';

/**
 * @regression — data-driven promo rules and cart edge cases.
 * Run the whole regression pack (sharded in CI) with:
 *   npx playwright test --grep @regression --shard=1/4
 * Retries + utils/flaky-classifier separate flaky passes from deterministic failures.
 */
test.describe('Cart & promo rules', { tag: ['@regression'] }, () => {
  test.beforeEach(async ({ pm }) => {
    await pm.catalog.open();
    await pm.catalog.addToCart('Pro Annual Plan');
    await pm.cart.open();
  });

  for (const promo of PROMO_CASES) {
    test(`promo "${promo.code}" → ${promo.valid ? `${promo.pct}% off` : promo.error}`,
      { annotation: { type: 'TC', description: 'TC-1064' } },
      async ({ pm }) => {
        if (promo.valid) {
          await pm.cart.applyValidPromo(promo.code.toUpperCase());
          const t = await pm.cart.totals();
          expect(t.discount).toBeCloseTo((t.subtotal * promo.pct) / 100, 2);
          expect(t.total).toBeCloseTo(t.subtotal - t.discount, 2);
        } else {
          await pm.cart.applyPromo(promo.code);
          await pm.cart.expectPromoError(promo.error);
          await expect(pm.cart.ui.discount).toHaveText('-$0.00');
        }
      });
  }

  test('anonymous checkout redirects to sign-in and back', { annotation: { type: 'TC', description: 'TC-1070' } }, async ({ pm, page }) => {
    await pm.cart.proceedToCheckout();
    await expect(page).toHaveURL(/\/login\?next=%2Fcheckout/);
    await pm.login.waitUntilReady();
  });

  test('out-of-stock products cannot be added', { annotation: { type: 'TC', description: 'TC-1071' } }, async ({ pm }) => {
    await pm.catalog.open();
    const card = pm.catalog.card('Sticker Pack');
    await expect(card.ui.outOfStock).toHaveText('Out of stock');
    await expect(card.ui.addToCart).toHaveCount(0);
  });
});
