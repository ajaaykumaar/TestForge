import { expect } from '@playwright/test';
import { ProductCard } from '../components/ProductCard';
import { BasePage } from './BasePage';

export class HomePage extends BasePage {
  readonly path = '/';

  readonly ui = {
    hero: this.main.locator('.hero'),
    liveClock: this.page.getByTestId('live-clock'),
    browseCta: this.main.getByRole('link', { name: 'Browse catalog' }),
    featuredCards: this.main.getByTestId('product-card'),
  };

  featured(index: number) {
    return new ProductCard(this.ui.featuredCards.nth(index));
  }

  async browseCatalog() {
    await this.ui.browseCta.click();
  }

  async expectFeaturedCount(n: number) {
    await expect(this.ui.featuredCards).toHaveCount(n);
  }
}
