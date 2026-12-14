import { expect, test } from '../../fixtures';
import { ShippingFactory, seedFor } from '../../utils/data/factories';

/**
 * @e2e — full order lifecycle across two isolated BrowserContexts:
 * a customer buys with a promo code, an admin fulfils the order, the customer sees it shipped.
 * Tagged @destructive: it creates data, so it is excluded automatically on read-only environments.
 */
test.describe('Order lifecycle (customer ↔ admin)', { tag: ['@e2e', '@regression', '@destructive'] }, () => {
  test('customer checks out with SAVE20, admin ships, customer sees Shipped',
    { annotation: { type: 'TC', description: 'TC-1042' } },
    async ({ actor }, testInfo) => {
      seedFor(testInfo);
      const customer = await actor('customer');
      const admin = await actor('admin');

      const orderId = await test.step('customer: build cart and apply promo', async () => {
        await customer.pm.catalog.open();
        await customer.pm.catalog.addToCart('Pro Annual Plan');
        await customer.pm.cart.open();
        await customer.pm.cart.applyValidPromo('SAVE20');
        await customer.pm.cart.expectTotal('$79.20');
        await customer.pm.cart.proceedToCheckout();
        await customer.pm.checkout.expectPayLabel('$79.20');
        return customer.pm.checkout.placeOrder(ShippingFactory.build());
      });

      await test.step('customer: order is listed as Placed', async () => {
        await customer.pm.orders.open();
        await customer.pm.orders.expectOrderStatus(orderId, 'Placed');
      });

      await test.step('admin: mark the order shipped', async () => {
        await admin.pm.adminOrders.open();
        await admin.pm.adminOrders.markShipped(orderId);
      });

      await test.step('customer: sees Shipped after reload (separate session)', async () => {
        await customer.page.reload();
        await customer.pm.orders.expectOrderStatus(orderId, 'Shipped');
      });

      await test.step('isolation: customer cannot reach the admin console', async () => {
        const res = await customer.page.goto('/admin/orders');
        expect(res?.status()).toBe(403);
      });
    });
});
