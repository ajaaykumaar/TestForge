import { expect, test } from '../../fixtures';

/**
 * @crossbrowser engine compatibility: behaviour that most often differs between Chromium, Firefox,
 * WebKit/Safari, branded Chrome/Edge and mobile engines. Same assertions on every project.
 */
const PAGES = ['/', '/catalog', '/cart', '/login'];

test.describe('Engine compatibility', { tag: ['@crossbrowser'] }, () => {
  test('key pages render without console or page errors', { annotation: { type: 'TC', description: 'TC-6101' } }, async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
    for (const route of PAGES) {
      await page.goto(route);
      await expect(page.getByRole('main')).toBeVisible();
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  test('images decode and fonts load on every engine', { annotation: { type: 'TC', description: 'TC-6102' } }, async ({ page }) => {
    await page.goto('/catalog');
    await expect(page.getByRole('main')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const broken = await page.locator('img').evaluateAll((imgs) =>
      (imgs as HTMLImageElement[]).filter((i) => i.complete && i.naturalWidth === 0 && i.getAttribute('src')).map((i) => i.getAttribute('src')));
    expect(broken, `broken images: ${broken.join(', ')}`).toEqual([]);
  });

  test('cart survives a reload (storage / cookies behave the same)', { annotation: { type: 'TC', description: 'TC-6103' } }, async ({ pm, page, hasTouch }) => {
    await pm.catalog.open();
    const card = pm.catalog.card('USB-C Device Hub');
    if (hasTouch) await card.ui.addToCart.tap(); else await card.ui.addToCart.click();
    await pm.catalog.header.expectCartCount(1);
    await page.reload();
    await pm.catalog.header.expectCartCount(1);
  });

  test('sign-in form is keyboard-operable', { annotation: { type: 'TC', description: 'TC-6104' } }, async ({ page, isMobile }) => {
    test.skip(isMobile, 'No hardware keyboard on mobile projects');
    // WebKit on macOS skips links on Tab by default; form controls are still reachable everywhere.
    await page.goto('/login');
    const email = page.getByLabel(/email/i);
    await email.focus();
    await expect(email).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByLabel(/password/i)).toBeFocused();
  });

  test('native form validation blocks an empty sign-in', { annotation: { type: 'TC', description: 'TC-6105' } }, async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).toHaveURL(/\/login/);
    const invalid = await page.locator('form :invalid, [aria-invalid="true"], [role="alert"]').count();
    expect(invalid, 'empty submit shows a validation state').toBeGreaterThan(0);
  });

  test('layout keeps content inside the viewport at 200% text zoom', { annotation: { type: 'TC', description: 'TC-6106' } }, async ({ page }) => {
    await page.goto('/catalog');
    // CSSOM change (allowed by the app's CSP, unlike an injected <style>), like a user's 200% text setting.
    await page.evaluate(() => { document.documentElement.style.setProperty('font-size', '200%', 'important'); });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'horizontal overflow at 200% text size').toBeLessThanOrEqual(1);
  });
});
