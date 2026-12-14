import { expect } from '@playwright/test';
import { BasePage } from './BasePage';

export interface ShippingDetails { name: string; address: string }

export class CheckoutPage extends BasePage {
  readonly path = '/checkout';

  readonly ui = {
    name: this.page.getByLabel('Full name'),
    address: this.page.getByLabel('Shipping address'),
    payNow: this.page.getByTestId('pay-now-btn'),
    error: this.page.getByTestId('checkout-error'),
  };

  async fillShipping(details: ShippingDetails) {
    await this.ui.name.fill(details.name);
    await this.ui.address.fill(details.address);
  }

  /** Submits payment and returns the order id from the confirmation page. */
  async placeOrder(details: ShippingDetails): Promise<string> {
    await this.fillShipping(details);
    const created = this.page.waitForResponse((r) => r.url().endsWith('/api/orders') && r.request().method() === 'POST');
    await this.ui.payNow.click();
    expect((await created).status(), 'POST /api/orders status').toBe(201);
    const confirmation = this.page.getByTestId('order-confirmation');
    await expect(confirmation).toBeVisible();
    return (await this.page.getByTestId('order-id').innerText()).trim();
  }

  async expectPayLabel(total: string) {
    await expect(this.ui.payNow).toHaveText(`Pay ${total} now`);
  }

  async expectError(message: string | RegExp) {
    await expect(this.ui.error).toBeVisible();
    await expect(this.ui.error).toHaveText(message);
  }
}
