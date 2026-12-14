/**
 * Native Android / iOS app testing through Appium (WebdriverIO client).
 *
 *   import { test, expect, byId, byText } from '../../fixtures/mobile-app.fixture';
 *   test('login @mobile-app @smoke', async ({ app, platform }) => { await app.$(byId('email')).setValue('a@b.c'); await app.$(byText('Sign in', platform)).click(); });
 *
 * Each `app-<target>` project (chosen in Device Lab → Native app) passes `appTarget`: the Appium server
 * (local, or the BrowserStack hub) and the capabilities, including the app under test. BrowserStack
 * credentials come from the secrets vault as BROWSERSTACK_USERNAME / BROWSERSTACK_ACCESS_KEY.
 * Failures attach a device screenshot and the UI hierarchy; BrowserStack sessions get pass/fail status.
 */
import { test as base, expect } from '@playwright/test';
import { remote } from 'webdriverio';
import type { AppTarget } from '../config/devices';

export type AppDriver = Awaited<ReturnType<typeof remote>>;
export type MobilePlatform = 'android' | 'ios';

/** Cross-platform locator by accessibility id (content-desc on Android, accessibilityIdentifier on iOS). */
export const byId = (id: string) => `~${id}`;
/** Element whose visible text equals `text`. */
export const byText = (text: string, platform: MobilePlatform) =>
  platform === 'android'
    ? `android=new UiSelector().text("${text.replace(/"/g, '\\"')}")`
    : `-ios predicate string:label == "${text.replace(/"/g, '\\"')}" OR value == "${text.replace(/"/g, '\\"')}"`;
/** Element whose visible text contains `text`. */
export const byTextContains = (text: string, platform: MobilePlatform) =>
  platform === 'android'
    ? `android=new UiSelector().textContains("${text.replace(/"/g, '\\"')}")`
    : `-ios predicate string:label CONTAINS "${text.replace(/"/g, '\\"')}"`;

/** Typical crash / ANR dialogs, checked by the app-health suite. */
export const CRASH_TEXT = /has stopped|keeps stopping|isn't responding|is not responding|unfortunately,? .* has stopped/i;

type Fixtures = { app: AppDriver; platform: MobilePlatform };
type WorkerFixtures = { appTarget: AppTarget | undefined };

export const test = base.extend<Fixtures, WorkerFixtures>({
  appTarget: [undefined, { option: true, scope: 'worker' }],

  platform: async ({ appTarget }, use) => {
    await use(appTarget?.platform ?? 'android');
  },

  app: async ({ appTarget }, use, testInfo) => {
    test.skip(!appTarget, 'Native-app tests run only on Device Lab app targets (Runner → Device Lab → Native app).');
    const t = appTarget!;
    const u = new URL(t.server);
    const browserstack = t.provider === 'browserstack';
    const driver = await remote({
      protocol: u.protocol.replace(':', '') as 'http' | 'https',
      hostname: u.hostname,
      port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)),
      path: u.pathname === '/' ? '/' : u.pathname,
      ...(browserstack ? { user: process.env.BROWSERSTACK_USERNAME, key: process.env.BROWSERSTACK_ACCESS_KEY } : {}),
      capabilities: t.capabilities as WebdriverIO.Capabilities,
      logLevel: 'warn',
      connectionRetryCount: 1,
      connectionRetryTimeout: 4 * 60_000, // emulator boot + app install can be slow
    });
    testInfo.annotations.push({ type: 'device', description: `${t.name} (${t.platform}, ${t.provider})` });
    try {
      await use(driver);
    } finally {
      const failed = testInfo.status !== testInfo.expectedStatus;
      if (failed) {
        const png = await driver.takeScreenshot().catch(() => '');
        if (png) await testInfo.attach('device-screenshot', { body: Buffer.from(png, 'base64'), contentType: 'image/png' });
        const source = await driver.getPageSource().catch(() => '');
        if (source) await testInfo.attach('ui-hierarchy.xml', { body: source, contentType: 'application/xml' });
      }
      if (browserstack) {
        const reason = failed ? (testInfo.error?.message ?? 'failed').split('\n')[0].slice(0, 250) : 'passed';
        await driver.execute(`browserstack_executor: ${JSON.stringify({ action: 'setSessionStatus', arguments: { status: failed ? 'failed' : 'passed', reason } })}`).catch(() => undefined);
      }
      await driver.deleteSession().catch(() => undefined);
    }
  },
});

export { expect };
