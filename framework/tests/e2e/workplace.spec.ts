import type { Browser, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '../../fixtures';
import { env } from '../../config/env';

/**
 * @e2e Acme Workplace (enterprise module) through the UI: multi-step wizard with upload, approval with a
 * modal dialog, role-based navigation, localisation, async jobs and accessibility.
 */
const MANAGER = { user: process.env.TF_MANAGER_USER ?? 'manager@testforge.dev', pass: process.env.TF_MANAGER_PASS ?? 'Manager#2024' };
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

async function signedIn(browser: Browser, user: string, pass: string): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: env.baseURL });
  const r = await ctx.request.post('/api/auth/login', { data: { email: user, password: pass } });
  expect(r.ok(), `login ${user}`).toBe(true);
  return ctx.newPage();
}

test.describe('Acme Workplace', { tag: ['@e2e', '@regression'] }, () => {
  test('employee files a claim with a receipt; manager approves it', { tag: ['@destructive', '@smoke'], annotation: { type: 'TC', description: 'TC-7101' } }, async ({ browser }) => {
    const emp = await signedIn(browser, env.credentials.customer.username, env.credentials.customer.password);
    await emp.goto('/workplace/expenses/new');
    const title = `Conference badge ${Date.now()}`;
    await emp.getByLabel('Title').fill(title);
    await emp.getByLabel('Category').selectOption('training');
    await emp.getByLabel('Amount').fill('120');
    await emp.getByLabel('Currency').selectOption('EUR');
    await expect(emp.getByTestId('usd-preview')).toHaveText('≈ $129.60 USD');
    await emp.getByLabel('Date of expense').fill(daysAgo(2));
    await emp.getByLabel('Business purpose').fill('TestBash ticket');
    await emp.getByRole('button', { name: 'Next' }).click();

    // Over $75 → receipt required before continuing.
    await emp.getByRole('button', { name: 'Next' }).click();
    await expect(emp.getByTestId('claim-error')).toHaveText(/receipt is required/i);
    await emp.getByLabel('Receipt file').setInputFiles({ name: 'receipt.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 demo receipt') });
    await expect(emp.getByTestId('receipt-name')).toContainText('receipt.pdf');
    await emp.getByRole('button', { name: 'Next' }).click();
    await expect(emp.getByTestId('claim-review')).toContainText('120.00 EUR');
    await emp.getByRole('button', { name: 'Submit for approval' }).click();

    await expect(emp.getByTestId('claim-status')).toHaveText('Submitted');
    const id = (await emp.getByTestId('claim-id').textContent())!;

    const mgr = await signedIn(browser, MANAGER.user, MANAGER.pass);
    await mgr.goto('/workplace/approvals');
    await expect(mgr.getByTestId('approval-row').filter({ hasText: id })).toBeVisible();
    await mgr.goto(`/workplace/expenses/${id}`);
    await mgr.getByRole('button', { name: 'Approve' }).click();
    await expect(mgr.getByTestId('claim-status')).toHaveText('Approved');
    await expect(mgr.getByTestId('audit-trail')).toContainText(`Approved by ${MANAGER.user}`);

    await emp.goto('/workplace');
    await expect(emp.getByTestId('wp-unread')).not.toHaveText('0');
    await emp.context().close(); await mgr.context().close();
  });

  test('rejecting needs a reason (modal dialog)', { tag: ['@destructive'], annotation: { type: 'TC', description: 'TC-7102' } }, async ({ browser }) => {
    const emp = await signedIn(browser, env.credentials.customer.username, env.credentials.customer.password);
    const c = await (await emp.request.post('/api/workplace/expenses', { data: { title: 'Snacks', category: 'meals', amount: 18, currency: 'USD', spentOn: daysAgo(1), description: 'Team snacks', submit: true } })).json();
    const mgr = await signedIn(browser, MANAGER.user, MANAGER.pass);
    await mgr.goto(`/workplace/expenses/${c.id}`);
    await mgr.getByRole('button', { name: 'Reject' }).click();
    const dialog = mgr.getByRole('dialog', { name: 'Reject claim' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Reason (required)').fill('Personal expense');
    await dialog.getByRole('button', { name: 'Reject claim' }).click();
    await expect(mgr.getByTestId('claim-status')).toHaveText('Rejected');
    await expect(mgr.getByTestId('decision-note')).toHaveText('Personal expense');
    await emp.context().close(); await mgr.context().close();
  });

  test('navigation is role-based: employees have no Approvals', { annotation: { type: 'TC', description: 'TC-7103' } }, async ({ browser }) => {
    const emp = await signedIn(browser, env.credentials.customer.username, env.credentials.customer.password);
    await emp.goto('/workplace');
    await expect(emp.getByRole('navigation', { name: 'Workplace' }).getByRole('link', { name: 'Approvals' })).toHaveCount(0);
    const res = await emp.goto('/workplace/approvals');
    expect(res?.status()).toBe(403);
    const mgr = await signedIn(browser, MANAGER.user, MANAGER.pass);
    await mgr.goto('/workplace');
    await expect(mgr.getByTestId('wp-user')).toContainText('Manager');
    await expect(mgr.getByTestId('kpi-approvals')).toBeVisible();
    await emp.context().close(); await mgr.context().close();
  });

  test('claims table sorts, filters and paginates', { annotation: { type: 'TC', description: 'TC-7104' } }, async ({ browser }) => {
    const fin = await signedIn(browser, env.credentials.admin.username, env.credentials.admin.password);
    await fin.goto('/workplace/expenses?scope=all');
    await expect(fin.getByTestId('claim-row')).toHaveCount(10);
    await fin.getByRole('link', { name: 'Amount' }).click();
    await expect(fin).toHaveURL(/sort=amountUsd/);
    await expect(fin.getByRole('columnheader', { name: /Amount/ })).toHaveAttribute('aria-sort', 'ascending');
    await fin.getByLabel('Status').selectOption('rejected');
    await fin.getByRole('button', { name: 'Filter' }).click();
    await expect(fin).toHaveURL(/status=rejected/);
    await expect(fin.getByLabel('Status')).toHaveValue('rejected');
    await expect(fin.getByRole('heading', { level: 1 })).toHaveText('All expense claims'); // scope survives sort + filter
    const statuses = await fin.getByTestId('claim-status').allTextContents();
    expect(statuses.length).toBeGreaterThan(0);
    expect(new Set(statuses)).toEqual(new Set(['Rejected']));
    const download = fin.waitForEvent('download');
    await fin.getByTestId('export-csv').click();
    expect((await download).suggestedFilename()).toBe('expenses.csv');
    await fin.context().close();
  });

  test('localisation: German formats currency and dates', { annotation: { type: 'TC', description: 'TC-7105' } }, async ({ browser }) => {
    const emp = await signedIn(browser, env.credentials.customer.username, env.credentials.customer.password);
    await emp.goto('/workplace/expenses?lang=de');
    await expect(emp.locator('html')).toHaveAttribute('lang', 'de');
    await expect(emp.getByTestId('claim-row').first()).toContainText(/\d+,\d{2}\s?(€|\$|£|₹|¥)/);
    await emp.goto('/workplace/expenses'); // the choice is remembered (cookie)
    await expect(emp.locator('html')).toHaveAttribute('lang', 'de');
    await emp.goto('/workplace/expenses?lang=en');
    await emp.context().close();
  });

  test('async report generation shows progress and a download', { annotation: { type: 'TC', description: 'TC-7106' } }, async ({ browser }) => {
    const mgr = await signedIn(browser, MANAGER.user, MANAGER.pass);
    await mgr.goto('/workplace/reports');
    await mgr.getByRole('button', { name: 'Generate report' }).click();
    await expect(mgr.getByTestId('job-status')).toHaveText('Report ready', { timeout: 15_000 });
    await expect(mgr.getByTestId('job-download')).toBeVisible();
    await mgr.context().close();
  });

  test('key workplace pages have no serious WCAG violations', { tag: ['@a11y'], annotation: { type: 'TC', description: 'TC-7107' } }, async ({ browser }) => {
    const emp = await signedIn(browser, env.credentials.customer.username, env.credentials.customer.password);
    for (const path of ['/workplace', '/workplace/expenses', '/workplace/expenses/new', '/workplace/leave', '/workplace/people']) {
      await emp.goto(path);
      const { violations } = await new AxeBuilder({ page: emp }).withTags(['wcag2a', 'wcag2aa']).analyze();
      const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${path}: ${v.id} (${v.nodes.length})`);
      expect(serious, serious.join('\n')).toEqual([]);
    }
    await emp.context().close();
  });
});
