import { expect } from '@playwright/test';
import { DataTable } from '../components/DataTable';
import { BasePage } from './BasePage';

export class CartPage extends BasePage {
  readonly path = '/cart';

  readonly ui = {
    lines: new DataTable(this.page.getByTestId('cart-table')),
    empty: this.page.getByTestId('cart-empty'),
    promoInput: this.page.getByTestId('promo-input'),
    applyPromo: this.main.getByRole('button', { name: 'Apply promo' }),
    promoError: this.page.getByTestId('promo-error'),
    subtotal: this.page.getByTestId('order-subtotal'),
    discount: this.page.getByTestId('order-discount'),
    total: this.page.getByTestId('order-total'),
    checkout: this.main.getByRole('link', { name: 'Proceed to checkout' }),
  };

  async applyPromo(code: string) {
    await this.ui.promoInput.fill(code);
    await this.ui.applyPromo.click();
  }

  /** Applies a promo and waits for the reload that reflects it in the totals. */
  async applyValidPromo(code: string) {
    await this.applyPromo(code);
    await expect(this.ui.promoInput).toHaveValue(code);
    await expect(this.ui.discount).not.toHaveText('-$0.00');
  }

  async proceedToCheckout() {
    await this.ui.checkout.click();
  }

  async totals() {
    const [subtotal, discount, total] = await Promise.all([
      this.ui.subtotal.innerText(), this.ui.discount.innerText(), this.ui.total.innerText(),
    ]);
    return { subtotal: BasePage.money(subtotal), discount: Math.abs(BasePage.money(discount)), total: BasePage.money(total) };
  }

  async expectTotal(text: string) {
    await expect(this.ui.total).toHaveText(text);
  }

  async expectPromoError(message: string | RegExp) {
    await expect(this.ui.promoError).toBeVisible();
    await expect(this.ui.promoError).toHaveText(message);
  }

  async expectLineCount(n: number) {
    await this.ui.lines.expectRowCount(n);
  }
}
