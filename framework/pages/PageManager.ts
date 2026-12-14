import type { Page } from '@playwright/test';
import { CartPage } from './CartPage';
import { CatalogPage } from './CatalogPage';
import { CheckoutPage } from './CheckoutPage';
import { HomePage } from './HomePage';
import { LoginPage } from './LoginPage';
import { AdminOrdersPage, OrdersPage } from './OrdersPage';
import { ProductPage } from './ProductPage';

/**
 * One lazily-built page object per page type, bound to a single Playwright Page.
 * Multi-role tests create one PageManager per BrowserContext (see fixtures/auth.fixture.ts).
 */
export class PageManager {
  private readonly cache = new Map<string, unknown>();

  constructor(readonly page: Page) {}

  private get<T>(key: string, make: () => T): T {
    if (!this.cache.has(key)) this.cache.set(key, make());
    return this.cache.get(key) as T;
  }

  get home() { return this.get('home', () => new HomePage(this.page)); }
  get login() { return this.get('login', () => new LoginPage(this.page)); }
  get catalog() { return this.get('catalog', () => new CatalogPage(this.page)); }
  get cart() { return this.get('cart', () => new CartPage(this.page)); }
  get checkout() { return this.get('checkout', () => new CheckoutPage(this.page)); }
  get orders() { return this.get('orders', () => new OrdersPage(this.page)); }
  get adminOrders() { return this.get('adminOrders', () => new AdminOrdersPage(this.page)); }
  /** Product pages are parameterised, so each call returns a fresh object. */
  product(id: string) { return new ProductPage(this.page).forProduct(id); }
}
