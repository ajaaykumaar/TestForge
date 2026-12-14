import { expect, test } from '../../fixtures';

/**
 * @crossbrowser — the same assertions across the browser/viewport matrix
 * (chromium, firefox, webkit, mobile-chrome / Pixel 7, mobile-safari / iPhone 15).
 * Behaviour that legitimately differs per form factor is branched on the project's viewport.
 */
test.describe('Responsive layout', { tag: ['@crossbrowser'] }, () => {
  test('no horizontal overflow on key pages', { annotation: { type: 'TC', description: 'TC-6001' } }, async ({ page }) => {
    for (const route of ['/', '/catalog', '/cart', '/login']) {
      await page.goto(route);
      await expect(page.getByRole('main')).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `horizontal overflow on ${route}`).toBeLessThanOrEqual(0);
    }
  });

  test('navigation adapts to the viewport', { annotation: { type: 'TC', description: 'TC-6002' } }, async ({ pm, viewport }) => {
    await pm.home.open();
    const isNarrow = (viewport?.width ?? 1280) <= 768;
    const { menuToggle, nav } = pm.home.header.ui;
    if (isNarrow) {
      await expect(menuToggle).toBeVisible();
      await expect(nav).toBeHidden();
      await menuToggle.click();
      await expect(nav).toBeVisible();
      await expect(menuToggle).toHaveAttribute('aria-expanded', 'true');
    } else {
      await expect(menuToggle).toBeHidden();
      await expect(nav).toBeVisible();
    }
    await pm.home.header.goTo('Catalog');
    await pm.catalog.expectResultCount(8);
  });

  test('product grid reflows: 1 column on phones, ≥3 on desktop', { annotation: { type: 'TC', description: 'TC-6003' } }, async ({ pm, viewport, isMobile }) => {
    await pm.catalog.open();
    const tops = await pm.catalog.ui.cards.evaluateAll((els) => els.slice(0, 4).map((e) => Math.round(e.getBoundingClientRect().top)));
    const perRow = tops.filter((t) => t === tops[0]).length;
    if (isMobile || (viewport?.width ?? 1280) < 500) expect(perRow).toBe(1);
    else expect(perRow).toBeGreaterThanOrEqual(3);
  });

  test('touch/click add-to-cart works on every engine', { annotation: { type: 'TC', description: 'TC-6004' } }, async ({ pm, hasTouch }) => {
    await pm.catalog.open();
    const card = pm.catalog.card('USB-C Device Hub');
    if (hasTouch) await card.ui.addToCart.tap(); else await card.ui.addToCart.click();
    await expect(card.ui.addToCart).toHaveText('Added ✓');
    await pm.catalog.header.expectCartCount(1);
  });
});
