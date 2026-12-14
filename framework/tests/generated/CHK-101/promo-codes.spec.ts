import { test, expect } from '../../../fixtures';

test.describe('Promo codes at checkout', { tag: ['@regression', '@sprint-24', '@epic-CHK-12', '@story-CHK-101'] }, () => {
  test('SAVE20 takes 20% off a single plan', { annotation: { type: 'TC', description: 'TC-1201' } }, async ({ pm }) => {
    await pm.catalog.open();
    await pm.catalog.addToCart('Pro Annual Plan');
    await pm.cart.open();
    await pm.cart.applyValidPromo('SAVE20');
    await pm.cart.expectTotal('$79.20');
  });

  test('expired promo shows an inline error', { annotation: { type: 'TC', description: 'TC-1202' } }, async ({ pm }) => {
    await pm.catalog.open();
    await pm.catalog.addToCart('Team Monthly Plan');
    await pm.cart.open();
    await pm.cart.applyPromo('EXPIRED10');
    await pm.cart.expectPromoError('Promo expired');
    await expect(pm.cart.ui.discount).toHaveText('-$0.00');
  });
});
