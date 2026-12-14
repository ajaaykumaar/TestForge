import { expect, test } from '../../fixtures';

/** @sanity — core navigation and the main read paths behave after a deploy. */
test.describe('Core navigation', { tag: ['@sanity'] }, () => {
  test('primary nav reaches every top-level page', { annotation: { type: 'TC', description: 'TC-1101' } }, async ({ pm }) => {
    await pm.home.open();
    await pm.home.header.goTo('Catalog');
    await pm.catalog.expectHeading('Catalog');
    await pm.catalog.header.goTo('Cart');
    await pm.cart.expectHeading('Your cart');
    await pm.cart.header.goTo('Home');
    await pm.home.expectHeading('TestForge Demo Shop');
  });

  test('catalog search filters results', { annotation: { type: 'TC', description: 'TC-1102' } }, async ({ pm }) => {
    await pm.catalog.open();
    await pm.catalog.search('plan');
    await pm.catalog.expectResultCount(2);
    await pm.catalog.search('', 'hardware');
    await pm.catalog.expectResultCount(3);
    await pm.catalog.search('does-not-exist');
    await expect(pm.catalog.ui.emptyState).toHaveText('No products match your search.');
  });

  test('add to cart updates the header badge', { annotation: { type: 'TC', description: 'TC-1103' } }, async ({ pm }) => {
    await pm.catalog.open();
    await pm.catalog.header.expectCartCount(0);
    await pm.catalog.addToCart('TestForge Mug');
    await pm.catalog.header.expectCartCount(1);
    await pm.cart.open();
    await pm.cart.expectLineCount(1);
  });

  test('health endpoint responds', { annotation: { type: 'TC', description: 'TC-1104' } }, async ({ api }) => {
    const res = await api.ctx.get('/api/health');
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok' });
  });
});
