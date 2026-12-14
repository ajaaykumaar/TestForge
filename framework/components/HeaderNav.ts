import { expect, type Page } from '@playwright/test';
import { BaseComponent } from './BaseComponent';

export type NavLink = 'Home' | 'Catalog' | 'Cart' | 'My orders' | 'Admin' | 'Sign in';

export class HeaderNav extends BaseComponent {
  readonly ui = {
    nav: this.root.getByRole('navigation', { name: 'Main', includeHidden: true }),
    menuToggle: this.root.getByRole('button', { name: /open menu|close menu/i }),
    cartCount: this.root.getByTestId('cart-count'),
    currentUser: this.root.getByTestId('current-user'),
    signOut: this.root.getByRole('button', { name: 'Sign out', includeHidden: true }),
  };

  constructor(page: Page) {
    super(page.locator('header.site-header'));
  }

  /** includeHidden: on phones the nav is collapsed (display:none) yet its links still exist for state checks. */
  link(name: NavLink) {
    return this.ui.nav.getByRole('link', { name: new RegExp(`^${name}`), includeHidden: true });
  }

  /** Opens the collapsed mobile menu when the viewport requires it; no-op on desktop. */
  async ensureMenuOpen() {
    if (await this.ui.menuToggle.isVisible()) {
      if ((await this.ui.menuToggle.getAttribute('aria-expanded')) !== 'true') await this.ui.menuToggle.click();
      await expect(this.ui.nav).toBeVisible();
    }
  }

  async goTo(name: NavLink) {
    await this.ensureMenuOpen();
    await this.link(name).click();
    await expect(this.link(name)).toHaveAttribute('aria-current', 'page');
  }

  async signOut() {
    await this.ensureMenuOpen();
    await this.ui.signOut.click();
    await expect(this.link('Sign in')).toBeAttached();
  }

  async expectCartCount(n: number) {
    await expect(this.ui.cartCount).toHaveText(String(n));
  }

  async expectSignedInAs(email: string) {
    await expect(this.ui.currentUser).toHaveText(email);
  }
}
