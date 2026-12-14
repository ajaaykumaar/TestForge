import { expect, type Locator } from '@playwright/test';
import { BaseComponent } from './BaseComponent';

export class ProductCard extends BaseComponent {
  readonly ui = {
    title: this.root.getByRole('heading'),
    price: this.root.getByTestId('product-price'),
    // Stable hook: the button's accessible name changes to "Added ✓" after a click.
    addToCart: this.root.locator('button[data-action="add-to-cart"]'),
    outOfStock: this.root.getByRole('note'),
  };

  constructor(root: Locator) {
    super(root);
  }

  async addToCart() {
    await this.ui.addToCart.click();
    await expect(this.ui.addToCart).toHaveText('Added ✓');
  }

  async priceValue(): Promise<number> {
    return Number((await this.ui.price.innerText()).replace(/[^0-9.]/g, ''));
  }

  async open() {
    await this.ui.title.getByRole('link').click();
  }
}
