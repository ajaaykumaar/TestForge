import { expect } from '@playwright/test';
import { ProductCard } from '../components/ProductCard';
import { BasePage } from './BasePage';

export class CatalogPage extends BasePage {
  readonly path = '/catalog';

  readonly ui = {
    search: this.page.getByRole('searchbox', { name: 'Search products' }),
    category: this.page.getByLabel('Category'),
    submit: this.main.getByRole('button', { name: 'Search' }),
    resultCount: this.page.getByTestId('result-count'),
    cards: this.main.getByTestId('product-card'),
    emptyState: this.main.getByRole('status'),
  };

  card(name: string) {
    return new ProductCard(this.ui.cards.filter({ has: this.page.getByRole('heading', { name, exact: true }) }));
  }

  async search(term: string, category = '') {
    await this.ui.search.fill(term);
    await this.ui.category.selectOption(category);
    await this.ui.submit.click();
    await expect(this.page).toHaveURL(/\/catalog\?/);
  }

  async addToCart(productName: string) {
    await this.card(productName).addToCart();
  }

  async expectResultCount(n: number) {
    await expect(this.ui.resultCount).toHaveText(`${n} products`);
    if (n > 0) await expect(this.ui.cards).toHaveCount(n);
  }
}
