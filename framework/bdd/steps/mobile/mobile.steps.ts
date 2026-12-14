/**
 * Shared mobile step library (Appium via WebdriverIO). Elements are found by accessibility id first,
 * then by visible text, so the same scenario runs on Android and iOS.
 */
import { Given, When, Then, expect, resolve } from '../../fixtures';
import { byId, byText, byTextContains, CRASH_TEXT, type AppDriver, type MobilePlatform } from '../../../fixtures/mobile-app.fixture';

async function find(app: AppDriver, platform: MobilePlatform, target: string, timeout = 15_000) {
  const candidates = [byId(target), byText(target, platform), byTextContains(target, platform)];
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const sel of candidates) {
      const el = await app.$(sel);
      if (await el.isExisting()) return el;
    }
    await app.pause(300); // polling interval while the UI settles (not a fixed wait)
  }
  throw new Error(`No element with accessibility id or text "${target}" within ${timeout / 1000}s`);
}

Given('the app is launched', async ({ app }) => {
  expect(await app.getPageSource()).toBeTruthy();
});
Given('I restart the app', async ({ app, appTarget }) => {
  const id = (appTarget?.capabilities as Record<string, string> | undefined)?.['appium:appPackage'] ?? (appTarget?.capabilities as Record<string, string> | undefined)?.['appium:bundleId'];
  if (!id) throw new Error('Restart needs appium:appPackage (Android) or appium:bundleId (iOS) in the app build');
  await app.terminateApp(id);
  await app.activateApp(id);
});
When('I tap {string}', async ({ app, platform, world }, target: string) => {
  await (await find(app, platform, resolve(target, world))).click();
});
When('I type {string} into {string}', async ({ app, platform, world }, value: string, target: string) => {
  await (await find(app, platform, resolve(target, world))).setValue(resolve(value, world));
});
When('I clear {string}', async ({ app, platform }, target: string) => {
  await (await find(app, platform, target)).clearValue();
});
When('I swipe {word}', async ({ app }, dir: string) => {
  const { width, height } = await app.getWindowSize();
  const d = dir.toLowerCase();
  const [x1, y1, x2, y2] = d === 'up' ? [width / 2, height * 0.75, width / 2, height * 0.25]
    : d === 'down' ? [width / 2, height * 0.25, width / 2, height * 0.75]
    : d === 'left' ? [width * 0.85, height / 2, width * 0.15, height / 2]
    : [width * 0.15, height / 2, width * 0.85, height / 2];
  await app.action('pointer', { parameters: { pointerType: 'touch' } }).move({ x: Math.round(x1), y: Math.round(y1) }).down().move({ x: Math.round(x2), y: Math.round(y2), duration: 300 }).up().perform();
});
When('I press the back button', async ({ app, platform }) => {
  if (platform === 'android') await app.back(); else throw new Error('iOS has no back button; tap the navigation bar back item instead');
});
When('I hide the keyboard', async ({ app }) => { if (await app.isKeyboardShown()) await app.hideKeyboard(); });

Then('I should see {string}', async ({ app, platform, world }, target: string) => {
  expect(await (await find(app, platform, resolve(target, world))).isDisplayed()).toBe(true);
});
Then('I should not see {string}', async ({ app, platform }, target: string) => {
  const els = await Promise.all([app.$(byId(target)), app.$(byText(target, platform))]);
  for (const el of els) expect(await el.isExisting()).toBe(false);
});
Then('the app should not crash', async ({ app }) => {
  expect(await app.getPageSource()).not.toMatch(CRASH_TEXT);
});
