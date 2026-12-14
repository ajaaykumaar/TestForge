import { env } from '../../config/env';
import { expect, test } from '../../fixtures';
import { auditA11y, formatViolations } from '../../utils/a11y';

/**
 * @a11y — axe-core WCAG 2.1 AA audit per route. Every violation (impact, rule id, DOM target,
 * HTML, remediation) is attached as `a11y-violations` JSON and rendered in Reports & Coverage.
 * Gate: zero critical/serious violations; moderate/minor are reported but do not fail the build.
 */
const BLOCKING = new Set(['critical', 'serious']);

test.describe('WCAG 2.1 AA', { tag: ['@a11y'] }, () => {
  for (const route of [...env.routes, '/product/p-100']) {
    test(`audit ${route}`, { annotation: { type: 'TC', description: 'TC-3011' } }, async ({ page }, testInfo) => {
      await page.goto(route);
      await expect(page.getByRole('main')).toBeVisible();
      const report = await auditA11y(page, testInfo, route);
      const blocking = report.violations.filter((v) => v.impact && BLOCKING.has(v.impact));
      expect(blocking, formatViolations(report)).toEqual([]);
    });
  }

  test('keyboard: skip link moves focus to main content', { annotation: { type: 'TC', description: 'TC-3020' } }, async ({ page, browserName, isMobile }) => {
    test.skip(isMobile, 'no hardware keyboard on mobile emulation');
    test.skip(browserName === 'webkit', 'WebKit skips links on Tab unless the OS-level "Tab to links" setting is on');
    await page.goto('/');
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#main$/);
  });
});
