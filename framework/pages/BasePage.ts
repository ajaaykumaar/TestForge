import { expect, type Locator, type Page, type Response } from '@playwright/test';
import { HeaderNav } from '../components/HeaderNav';

/**
 * Base for every page object.
 *  - `path` + `readyLocator()` define what "loaded" means for the page (state-based, never time-based).
 *  - Subclasses declare their locators in a single `ui` object and expose business actions
 *    plus web-first `expect*` assertions. Tests never build selectors themselves.
 */
export abstract class BasePage {
  /** Route relative to baseURL, e.g. '/catalog'. */
  abstract readonly path: string;
  readonly header: HeaderNav;
  readonly main: Locator;

  constructor(readonly page: Page) {
    this.header = new HeaderNav(page);
    this.main = page.getByRole('main');
  }

  /** Element whose visibility proves the page is interactive. Defaults to the page's h1. */
  protected readyLocator(): Locator {
    return this.main.getByRole('heading', { level: 1 });
  }

  async open(query = ''): Promise<Response | null> {
    const response = await this.page.goto(this.path + query);
    await this.waitUntilReady();
    return response;
  }

  async waitUntilReady() {
    await expect(this.readyLocator()).toBeVisible();
  }

  async expectOnPage() {
    await expect(this.page).toHaveURL(new RegExp(this.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\?|$|#)'));
    await this.waitUntilReady();
  }

  async expectHeading(text: string | RegExp) {
    await expect(this.main.getByRole('heading', { level: 1 })).toHaveText(text);
  }

  async title() {
    return this.page.title();
  }

  /** Parses "$1,234.50" into 1234.5. */
  static money(text: string): number {
    return Number(text.replace(/[^0-9.-]/g, ''));
  }
}
