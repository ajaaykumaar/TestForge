/**
 * Shared web step library (Playwright). Locators are user-facing (role, label, text, test id) so
 * generated scenarios stay readable and resilient. Project-specific steps live in
 * projects/<id>/steps/ and may reuse page objects through the `pm` fixture.
 *
 * Text arguments support <remembered> values and ${ENV_VARS} (for credentials from the secrets vault).
 */
import type { Locator, Page } from '@playwright/test';
import { Given, When, Then, expect, resolve } from '../../fixtures';
import { auditA11y, formatViolations } from '../../../utils/a11y';

const ROLES = ['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'option', 'heading', 'textbox', 'combobox', 'switch', 'row', 'cell', 'dialog', 'img'] as const;
type Role = (typeof ROLES)[number];
const asRole = (r: string): Role => {
  const v = r.toLowerCase().replace(/\s+/g, '') as Role;
  if (!ROLES.includes(v)) throw new Error(`Unknown element type "${r}". Use one of: ${ROLES.join(', ')}`);
  return v;
};
/** A form field by label, then placeholder, then accessible name. */
function field(page: Page, name: string): Locator {
  return page.getByLabel(name, { exact: false })
    .or(page.getByPlaceholder(name, { exact: false }))
    .or(page.getByRole('textbox', { name, exact: false }))
    .first();
}
const clickable = (page: Page, name: string) => page.getByRole('button', { name, exact: false })
  .or(page.getByRole('link', { name, exact: false }))
  .or(page.getByRole('menuitem', { name, exact: false }))
  .or(page.getByRole('tab', { name, exact: false }))
  .first();

// ── Navigation ─────────────────────────────────────────────
Given('I open the {string} page', async ({ page, world }, path: string) => {
  await page.goto(resolve(path, world));
});
Given('I am on the home page', async ({ page }) => { await page.goto('/'); });
When('I reload the page', async ({ page }) => { await page.reload(); });
When('I go back', async ({ page }) => { await page.goBack(); });
Given('I am signed in as {string}', async ({ page, world }, role: string) => {
  // Uses the role's stored session when the environment defines it; otherwise signs in through the UI.
  const user = resolve(`\${TF_${role.toUpperCase()}_USER}`, world);
  const pass = resolve(`\${TF_${role.toUpperCase()}_PASSWORD}`, world);
  if (user.startsWith('${') || pass.startsWith('${')) throw new Error(`Define secrets TF_${role.toUpperCase()}_USER and TF_${role.toUpperCase()}_PASSWORD for role "${role}"`);
  await page.goto('/login');
  await field(page, 'Email').or(field(page, 'Username')).first().fill(user);
  await field(page, 'Password').fill(pass);
  await clickable(page, 'Sign in').or(page.getByRole('button', { name: /log ?in/i })).first().click();
});

// ── Actions ────────────────────────────────────────────────
When('I click {string}', async ({ page, world }, name: string) => { await clickable(page, resolve(name, world)).click(); });
When('I click the {string} {word}', async ({ page, world }, name: string, role: string) => {
  await page.getByRole(asRole(role), { name: resolve(name, world), exact: false }).first().click();
});
When('I click the element with test id {string}', async ({ page }, id: string) => { await page.getByTestId(id).click(); });
When('I fill {string} with {string}', async ({ page, world }, name: string, value: string) => { await field(page, name).fill(resolve(value, world)); });
When('I clear {string}', async ({ page }, name: string) => { await field(page, name).clear(); });
When('I select {string} from {string}', async ({ page, world }, option: string, name: string) => {
  await page.getByLabel(name).or(page.getByRole('combobox', { name })).first().selectOption({ label: resolve(option, world) });
});
When('I check {string}', async ({ page }, name: string) => { await page.getByRole('checkbox', { name }).or(page.getByLabel(name)).first().check(); });
When('I uncheck {string}', async ({ page }, name: string) => { await page.getByRole('checkbox', { name }).or(page.getByLabel(name)).first().uncheck(); });
When('I press {string}', async ({ page }, key: string) => { await page.keyboard.press(key); });
When('I hover over {string}', async ({ page }, text: string) => { await page.getByText(text, { exact: false }).first().hover(); });
When('I upload {string} to {string}', async ({ page }, file: string, name: string) => { await field(page, name).setInputFiles(file); });
When('I remember the text of {string} as {string}', async ({ page, world }, testId: string, key: string) => {
  world.vars[key] = (await page.getByTestId(testId).innerText()).trim();
});

// ── Assertions ─────────────────────────────────────────────
Then('I should see {string}', async ({ page, world }, text: string) => {
  await expect(page.getByText(resolve(text, world), { exact: false }).first()).toBeVisible();
});
Then('I should not see {string}', async ({ page, world }, text: string) => {
  await expect(page.getByText(resolve(text, world), { exact: false })).toHaveCount(0);
});
Then('I should see the {string} {word}', async ({ page, world }, name: string, role: string) => {
  await expect(page.getByRole(asRole(role), { name: resolve(name, world), exact: false }).first()).toBeVisible();
});
Then('the {string} {word} should be disabled', async ({ page }, name: string, role: string) => {
  await expect(page.getByRole(asRole(role), { name, exact: false }).first()).toBeDisabled();
});
Then('the {string} {word} should be enabled', async ({ page }, name: string, role: string) => {
  await expect(page.getByRole(asRole(role), { name, exact: false }).first()).toBeEnabled();
});
Then('the element with test id {string} should contain {string}', async ({ page, world }, id: string, text: string) => {
  await expect(page.getByTestId(id)).toContainText(resolve(text, world));
});
Then('{string} should have the value {string}', async ({ page, world }, name: string, value: string) => {
  await expect(field(page, name)).toHaveValue(resolve(value, world));
});
Then('the URL should contain {string}', async ({ page, world }, part: string) => {
  await expect(page).toHaveURL(new RegExp(resolve(part, world).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});
Then('the page title should contain {string}', async ({ page }, text: string) => {
  await expect(page).toHaveTitle(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
});
Then('I should see {int} {string} items', async ({ page }, count: number, testId: string) => {
  await expect(page.getByTestId(testId)).toHaveCount(count);
});
Then('the page should have no serious accessibility violations', async ({ page, $testInfo }) => {
  const report = await auditA11y(page, $testInfo, new URL(page.url()).pathname);
  const serious = report.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious, formatViolations({ ...report, violations: serious })).toHaveLength(0);
});
