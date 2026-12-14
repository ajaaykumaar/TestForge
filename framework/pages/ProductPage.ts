import { expect } from '@playwright/test';
import { BasePage } from './BasePage';

export class ProductPage extends BasePage {
  path = '/product/p-100';

  readonly ui = {
    root: this.page.getByTestId('pdp'),
    price: this.page.getByTestId('pdp').getByTestId('product-price'),
    addToCart: this.page.getByTestId('pdp').locator('button[data-action="add-to-cart"]'),
    reviews: this.page.getByTestId('review'),
    reviewAuthor: this.page.getByLabel('Your name'),
    reviewBody: this.page.getByLabel('Review', { exact: true }),
    reviewSubmit: this.main.getByRole('button', { name: 'Post review' }),
    reviewError: this.page.getByTestId('review-error'),
  };

  forProduct(id: string) {
    this.path = `/product/${encodeURIComponent(id)}`;
    return this;
  }

  async addToCart() {
    await this.ui.addToCart.click();
    await expect(this.ui.addToCart).toHaveText('Added ✓');
  }

  async postReview(author: string, comment: string) {
    const before = await this.ui.reviews.count();
    await this.ui.reviewAuthor.fill(author);
    await this.ui.reviewBody.fill(comment);
    await this.ui.reviewSubmit.click();
    await expect(this.ui.reviews).toHaveCount(before + 1);
    return this.ui.reviews.last();
  }
}
