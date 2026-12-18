/**
 * Coach Hub project steps (Playwright + TypeScript). The shared library covers the UI, API, data and accessibility
 * steps; these add what this product needs: API sign-in per role (bearer token), lockout attempts and visual baselines.
 * Credentials come from the secrets vault as TF_<ROLE>_USER / TF_<ROLE>_PASSWORD.
 */
import { Given, When, Then, expect } from '../../../bdd/fixtures';

function secret(role: string, kind: 'USER' | 'PASSWORD'): string {
  const key = `TF_${role.toUpperCase()}_${kind}`;
  const value = process.env[key];
  if (!value) throw new Error(`Define secret ${key} for role "${role}"`);
  return value;
}

Given('I am signed in to the API as {string}', async ({ request, world }, role: string) => {
  const res = await request.post('/api/login', { data: { email: secret(role, 'USER'), password: secret(role, 'PASSWORD') } });
  expect(res.status(), `API sign-in as ${role}`).toBe(200);
  const body = await res.json();
  world.headers.authorization = `Bearer ${body.token}`;
  world.vars.userId = body.user.id;
});

When('I try to sign in to the API as {string} with a wrong password {int} times', async ({ request, world }, role: string, times: number) => {
  for (let i = 1; i <= times; i++) {
    const res = await request.post('/api/login', { data: { email: secret(role, 'USER'), password: `${secret('wrong', 'PASSWORD')}-${i}` } });
    world.response = { status: res.status(), headers: res.headers(), body: await res.json().catch(() => ({})) };
  }
});

Then('the response body should not contain {string}', async ({ world }, text: string) => {
  expect(world.response, 'no request was sent').toBeTruthy();
  expect(JSON.stringify(world.response!.body)).not.toContain(text);
});

Then('the page should match the visual baseline {string}', async ({ page }, name: string) => {
  // The first run records the baseline; later runs compare against it (1% pixel tolerance, animations off).
  await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true, maxDiffPixelRatio: 0.01, animations: 'disabled' });
});
