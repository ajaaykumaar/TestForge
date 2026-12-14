/**
 * Generic health checks for ANY native app (no app-specific locators), run on every Device Lab target:
 * launch, no crash/ANR dialog, survives background → foreground, rotation and relaunch.
 * Write app-specific journeys next to this file with the same fixture (byId / byText helpers).
 */
import { CRASH_TEXT, expect, test } from '../../fixtures/mobile-app.fixture';

test.describe('Native app health @mobile-app', () => {
  test('TC-5001 app launches to a rendered screen within 30s @smoke', async ({ app }) => {
    const started = Date.now();
    await app.waitUntil(async () => (await app.getPageSource()).length > 500, { timeout: 30_000, timeoutMsg: 'App UI did not render within 30s' });
    test.info().annotations.push({ type: 'launch-ms', description: String(Date.now() - started) });
    expect(await app.getPageSource()).not.toMatch(CRASH_TEXT);
  });

  test('TC-5002 the app is in the foreground after launch @smoke', async ({ app, platform }) => {
    if (platform === 'android') {
      const pkg = await app.getCurrentPackage();
      expect(pkg, 'foreground package').toBeTruthy();
      expect(pkg).not.toMatch(/launcher|systemui/i);
    } else {
      const state = await app.execute('mobile: activeAppInfo') as { bundleId?: string };
      expect(state?.bundleId, 'foreground bundle').toBeTruthy();
      expect(state.bundleId).not.toBe('com.apple.springboard');
    }
  });

  test('TC-5003 survives background → foreground without crashing @regression', async ({ app }) => {
    await app.background(3);
    await app.pause(1000);
    expect(await app.getPageSource()).not.toMatch(CRASH_TEXT);
  });

  test('TC-5004 survives rotation to landscape and back @regression', async ({ app }) => {
    const before = await app.getOrientation();
    try {
      await app.setOrientation('LANDSCAPE');
      await app.pause(800);
      expect(await app.getPageSource()).not.toMatch(CRASH_TEXT);
    } catch (e) {
      // Apps locked to portrait reject rotation: that is a product decision, not a bug.
      test.skip(/orientation|rotat|not supported|locked/i.test((e as Error).message), 'App does not support landscape');
      throw e;
    } finally {
      await app.setOrientation(before).catch(() => undefined);
    }
  });

  test('TC-5005 relaunch keeps the app healthy @regression', async ({ app, platform }) => {
    const caps = app.capabilities as Record<string, unknown>;
    const id = String(platform === 'android' ? caps['appPackage'] ?? caps['appium:appPackage'] ?? await app.getCurrentPackage() : caps['bundleId'] ?? caps['appium:bundleId'] ?? '');
    test.skip(!id, 'App id not known for relaunch');
    await app.terminateApp(id);
    await app.activateApp(id);
    await app.waitUntil(async () => (await app.getPageSource()).length > 500, { timeout: 30_000 });
    expect(await app.getPageSource()).not.toMatch(CRASH_TEXT);
  });
});
