import { test, expect, type Page } from '@playwright/test';

const USER = process.env.TF_E2E_USER ?? 'admin';
const PASSWORD = process.env.TF_E2E_PASSWORD ?? '';
const ADMIN_URL = process.env.TF_E2E_ADMIN_URL ?? (process.env.TF_E2E_URL ?? 'http://localhost:4000').replace(/:(\d+)\/?$/, (_m, p) => `:${Number(p) + 1}`);

test.skip(!PASSWORD, 'Set TF_E2E_PASSWORD (and TF_E2E_USER) to an admin account to run the end-to-end suite.');

/** Collects console errors, page errors and failed API calls for the whole test. */
function watch(page: Page) {
  const problems: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
  return problems;
}
async function signIn(page: Page, url = '/') {
  await page.goto(url);
  await page.getByLabel('Username or email').fill(USER);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('nav.nav')).toBeVisible();
}

test.describe('QA workspace', () => {
  test('every navigation item opens without errors or page-level scrolling', async ({ page }) => {
    const problems = watch(page);
    await signIn(page);
    await expect(page.locator('nav.nav')).toBeVisible();
    const paths = await page.locator('nav .nav-item[data-path]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.path!));
    expect(paths.length).toBeGreaterThan(15);
    for (const path of paths) {
      await page.goto(`/#${path}`);
      await expect(page.locator('#page h1').first(), path).toBeVisible();
      await expect(page.locator('#page .empty .h-sm', { hasText: 'Could not load' }), path).toHaveCount(0);
      const overflow = await page.locator('#page').evaluate((el) => el.scrollHeight - el.clientHeight);
      expect.soft(overflow, `${path} scrolls the whole page`).toBeLessThanOrEqual(2);
    }
    expect(problems).toEqual([]);
  });

  test('quick switcher and AI chat panel open', async ({ page }) => {
    await signIn(page);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('defects');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#\/defects/);
    await page.getByRole('button', { name: 'AI chat' }).click();
    await expect(page.locator('#chat')).toBeVisible();
    await expect(page.locator('#chat').getByText('AI assistant')).toBeVisible();
  });

  test('Test validator runs from the web workflow', async ({ page }) => {
    await signIn(page);
    await page.goto('/#/web/validate');
    await page.getByRole('button', { name: /Run validator/ }).click();
    await expect(page.locator('.toast').first()).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('#page').getByText('Not validated yet')).toHaveCount(0);
  });

  test('performance testing: tools are listed and the new-test dialog switches between k6 and JMeter', async ({ page }) => {
    const problems = watch(page);
    await signIn(page);
    await page.goto('/#/tools');
    await expect(page.locator('#page tbody tr')).toHaveCount(3);
    await page.goto('/#/performance');
    await page.getByRole('button', { name: /New performance test/ }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New performance test' });
    await dialog.getByRole('button', { name: 'JMeter' }).click();
    await expect(dialog.locator('select[name=source] option[value=generate]')).toBeDisabled();
    await expect(dialog.locator('select[name=source]')).not.toHaveValue('generate');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(problems).toEqual([]);
  });

  test('API description is generated from the routers', async ({ page, request }) => {
    await signIn(page);
    const doc = await (await page.request.get('/api/openapi.json')).json();
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toContain('/api/projects/{pid}/runs');
    expect((await request.get('/api/openapi.json')).status()).toBe(401);
  });
});

test.describe('Admin console', () => {
  test('overview, team, assignments and audit load for an admin', async ({ page }) => {
    const problems = watch(page);
    await signIn(page, ADMIN_URL);
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    for (const [link, heading] of [['Projects', 'Projects'], ['Team & access', 'Team & access'], ['Assignments', 'Assignments'], ['Audit log', 'Audit log']]) {
      await page.locator('nav').getByRole('link', { name: link }).click();
      await expect(page.locator('#page h1')).toHaveText(heading);
    }
    expect(problems).toEqual([]);
  });
});
