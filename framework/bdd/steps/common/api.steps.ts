/**
 * Shared API steps (Playwright APIRequestContext). Paths are relative to the project's base URL
 * unless absolute. Usable from web and mobile projects (backend checks).
 */
import { Given, When, Then, expect, resolve } from '../../fixtures';

Given('the request header {string} is {string}', async ({ world }, name: string, value: string) => {
  world.headers[name] = resolve(value, world);
});
When('I send a {word} request to {string}', async ({ request, world }, method: string, path: string) => {
  const res = await request.fetch(resolve(path, world), { method: method.toUpperCase(), headers: world.headers });
  world.response = { status: res.status(), headers: res.headers(), body: await res.json().catch(async () => res.text()) };
});
When('I send a {word} request to {string} with body:', async ({ request, world }, method: string, path: string, body: string) => {
  const res = await request.fetch(resolve(path, world), { method: method.toUpperCase(), headers: { 'content-type': 'application/json', ...world.headers }, data: JSON.parse(resolve(body, world)) });
  world.response = { status: res.status(), headers: res.headers(), body: await res.json().catch(async () => res.text()) };
});
Then('the response status should be {int}', async ({ world }, status: number) => {
  expect(world.response, 'no request was sent').toBeTruthy();
  expect(world.response!.status).toBe(status);
});
Then('the response body should contain {string}', async ({ world }, text: string) => {
  expect(JSON.stringify(world.response?.body)).toContain(resolve(text, world));
});
Then('the response field {string} should equal {string}', async ({ world }, field: string, value: string) => {
  const got = field.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], world.response?.body);
  expect(String(got)).toBe(resolve(value, world));
});
Then('I remember the response field {string} as {string}', async ({ world }, field: string, key: string) => {
  world.vars[key] = String(field.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], world.response?.body));
});
