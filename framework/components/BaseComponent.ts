import { expect, type Locator, type Page } from '@playwright/test';

/**
 * A reusable UI fragment scoped to a root locator. Components never navigate;
 * they act and assert only inside their root, so they compose into any page.
 */
export abstract class BaseComponent {
  constructor(readonly root: Locator) {}

  protected get page(): Page {
    return this.root.page();
  }

  async expectVisible() {
    await expect(this.root).toBeVisible();
  }

  async expectHidden() {
    await expect(this.root).toBeHidden();
  }
}
