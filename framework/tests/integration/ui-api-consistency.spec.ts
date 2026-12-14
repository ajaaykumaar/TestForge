import { expect, test } from '../../fixtures';
import { CartSchema, ProductListSchema } from '../../api/schemas';
import { ShippingFactory, seedFor } from '../../utils/data/factories';

/**
 * @integration — the UI and the API are two views of the same system. These tests change state
 * through one layer and assert it through the other, so a broken contract between them (stale
 * cache, wrong price source, session not shared) fails here even when UI-only and API-only suites pass.
 */
test.describe('UI ↔ API consistency', { tag: ['@integration', '@regression'] }, () => {
  test('catalog page shows the same products and prices as GET /api/products',
    { annotation: { type: 'TC', description: 'TC-3001' } },
    async ({ page, pm }) => {
      const res = await page.request.get('/api/products');
      expect(res.status()).toBe(200);
      const { items } = ProductListSchema.parse(await res.json());
      await pm.catalog.open();
      await pm.catalog.expectResultCount(items.length);
      for (const p of items.slice(0, 4)) {
        await test.step(`${p.name} costs $${p.price.toFixed(2)} in the UI`, async () => {
          expect(await pm.catalog.card(p.name).priceValue()).toBeCloseTo(p.price, 2);
        });
      }
    });

  test('item added in the UI is in the API cart with the same totals (shared session)',
    { annotation: { type: 'TC', description: 'TC-3002' } },
    async ({ page, pm }) => {
      await pm.catalog.open();
      await pm.catalog.addToCart('Pro Annual Plan');
      await pm.cart.open();
      await pm.cart.expectLineCount(1);
      const ui = await pm.cart.totals();

      const cart = CartSchema.parse(await (await page.request.get('/api/cart')).json());
      expect(cart.items.map((i) => i.name)).toEqual(['Pro Annual Plan']);
      expect(cart.subtotal).toBeCloseTo(ui.subtotal, 2);
      expect(cart.total).toBeCloseTo(ui.total, 2);
    });

  test('promo applied through the API is reflected in the cart page',
    { annotation: { type: 'TC', description: 'TC-3003' } },
    async ({ page, pm }) => {
      await pm.catalog.open();
      await pm.catalog.addToCart('Pro Annual Plan');
      const applied = await page.request.post('/api/cart/promo', { data: { code: 'SAVE20' } });
      expect(applied.status()).toBe(200);
      const cart = CartSchema.parse(await applied.json());

      await pm.cart.open();
      const ui = await pm.cart.totals();
      expect(ui.discount).toBeCloseTo(cart.discount, 2);
      expect(ui.total).toBeCloseTo(cart.total, 2);
    });

  test('order placed through the API appears in the customer\'s Orders page',
    { tag: ['@destructive'], annotation: { type: 'TC', description: 'TC-3004' } },
    async ({ actor, apiAs }, testInfo) => {
      seedFor(testInfo);
      const api = await apiAs('customer');
      await api.addToCart('p-102', 1);
      const order = await api.placeOrder(ShippingFactory.build());

      const customer = await actor('customer');
      await customer.pm.orders.open();
      await customer.pm.orders.expectOrderStatus(order.id, 'Placed');
    });
});
