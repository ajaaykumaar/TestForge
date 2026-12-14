import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appCapabilities, classify, newIds, parseAdbDevices, parseAvds, parseBrowserStack, parseSimctl, playwrightCatalog, slugify, validateCustomDevice,
  type AppBuild, type DeviceDescriptor,
} from '../src/lib/devices';
import { requiredPermission } from '../src/lib/security';
import { buildArgs } from '../src/services/runs';

const phone = (ua: string, w = 393, h = 852): DeviceDescriptor => ({ userAgent: ua, viewport: { width: w, height: h }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, defaultBrowserType: 'webkit' });

test('Playwright catalogue: mobile only, classified by platform and form factor', () => {
  const cat = playwrightCatalog({
    'iPhone 17 Pro': phone('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'),
    'iPhone 17 Pro landscape': phone('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 852, 393),
    'Galaxy Z Fold 7': { ...phone('Mozilla/5.0 (Linux; Android 15; SM-F966B)', 344, 882), defaultBrowserType: 'chromium' },
    'iPad Pro 11': phone('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', 834, 1194),
    'Desktop Chrome': { ...phone('Mozilla/5.0 (Windows NT 10.0)', 1280, 720), isMobile: false, defaultBrowserType: 'chromium' },
  });
  assert.deepEqual(cat.map((d) => [d.id, d.platform, d.formFactor, d.orientation]), [
    ['iphone-17-pro', 'ios', 'phone', 'portrait'],
    ['iphone-17-pro-landscape', 'ios', 'phone', 'landscape'],
    ['galaxy-z-fold-7', 'android', 'foldable', 'portrait'],
    ['ipad-pro-11', 'ios', 'tablet', 'portrait'],
  ]);
  assert.equal(slugify('Galaxy S9+'), 'galaxy-s9-plus');
  assert.equal(classify('Galaxy Z Fold 7 Cover', phone('Android')).formFactor, 'phone');
});

test('custom devices are validated (new phones launched after the Playwright release)', () => {
  const ok = validateCustomDevice({ name: 'iPhone 18 Pro', platform: 'ios', formFactor: 'phone', width: 402, height: 874, deviceScaleFactor: 3, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)' }, []);
  assert.equal(ok.id, 'iphone-18-pro');
  assert.equal(ok.engine, 'webkit');
  assert.equal(ok.descriptor.isMobile, true);
  assert.throws(() => validateCustomDevice({ ...ok, name: 'iPhone 18 Pro', width: 402, height: 874, deviceScaleFactor: 3, userAgent: ok.descriptor.userAgent }, ['iphone-18-pro']), /already exists/);
  assert.throws(() => validateCustomDevice({ name: 'X1', platform: 'ios', width: 50, height: 800, deviceScaleFactor: 3, userAgent: 'Mozilla/5.0 x' }, []), /width/);
  assert.throws(() => validateCustomDevice({ name: 'X1', platform: 'ios', width: 400, height: 800, deviceScaleFactor: 3, userAgent: 'evil\r\nHeader: x' }, []), /userAgent/);
  assert.throws(() => validateCustomDevice({ name: '<script>', platform: 'ios', width: 400, height: 800, deviceScaleFactor: 3, userAgent: 'Mozilla/5.0 x' }, []), /Name/);
  // Firefox cannot emulate isMobile.
  assert.equal(validateCustomDevice({ name: 'Fx Phone', platform: 'android', engine: 'firefox', width: 400, height: 800, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 Android Firefox' }, []).descriptor.isMobile, false);
  assert.deepEqual(newIds(['a', 'b'], ['a', 'b', 'c']), ['c']);
});

test('emulators, devices and simulators are discovered from tool output', () => {
  assert.deepEqual(parseAvds('Pixel_8_API_35\nINFO    | something\nMedium_Phone\n').map((t) => [t.id, t.caps['appium:avd']]), [['avd-pixel-8-api-35', 'Pixel_8_API_35'], ['avd-medium-phone', 'Medium_Phone']]);
  const adb = parseAdbDevices('List of devices attached\nemulator-5554          device product:sdk_gphone64 model:sdk_gphone64_x86_64 device:emu64xa\nR58N1234ABC  unauthorized usb:1-1\n');
  assert.deepEqual(adb.map((t) => [t.id, t.kind, t.state]), [['adb-emulator-5554', 'emulator', 'running'], ['adb-r58n1234abc', 'device', 'unauthorized']]);
  const sims = parseSimctl(JSON.stringify({ devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [{ udid: 'AAAA-1', name: 'iPhone 16 Pro', state: 'Shutdown', isAvailable: true }],
    'com.apple.CoreSimulator.SimRuntime.watchOS-11-0': [{ udid: 'W-1', name: 'Apple Watch', state: 'Shutdown' }],
  } }));
  assert.deepEqual(sims.map((t) => [t.id, t.osVersion, t.caps['appium:automationName']]), [['sim-aaaa-1', '18.2', 'XCUITest']]);
  assert.deepEqual(parseSimctl('not json'), []);
  const bs = parseBrowserStack([{ os: 'ios', os_version: '18', device: 'iPhone 16', realMobile: true }, { os: 'android', os_version: '15.0', device: 'Samsung Galaxy S25' }, { os: 'Windows', os_version: '11', device: 'x' }]);
  assert.deepEqual(bs.map((t) => [t.id, t.platform, t.provider]), [['bs-iphone-16-18', 'ios', 'browserstack'], ['bs-samsung-galaxy-s25-15-0', 'android', 'browserstack']]);
});

test('Appium capabilities per build and target', () => {
  const [avd] = parseAvds('Pixel_8\n');
  const apk: AppBuild = { id: 'app_1', name: 'shop.apk', platform: 'android', kind: 'binary', file: 'app_1.apk', uploadedAt: '', uploadedBy: 'qa' };
  const caps = appCapabilities(avd, apk, { appPath: 'C:/data/apps/app_1.apk', runId: 'run_1', label: 'App' });
  assert.equal(caps['appium:app'], 'C:/data/apps/app_1.apk');
  assert.equal(caps['appium:autoGrantPermissions'], true);
  const settings: AppBuild = { id: 'app_2', name: 'Settings', platform: 'android', kind: 'installed', appPackage: 'com.android.settings', appActivity: '.Settings', uploadedAt: '', uploadedBy: 'qa' };
  assert.equal(appCapabilities(avd, settings, { runId: 'r', label: 'l' })['appium:appPackage'], 'com.android.settings');
  const [bs] = parseBrowserStack([{ os: 'android', os_version: '15.0', device: 'Pixel 9' }]);
  const bsCaps = appCapabilities(bs, apk, { appPath: 'bs://abc', runId: 'run_9', label: 'Nightly' }) as Record<string, any>;
  assert.equal(bsCaps['bstack:options'].deviceName, 'Pixel 9');
  assert.equal(bsCaps['bstack:options'].sessionName, 'run_9');
  const ipa: AppBuild = { ...apk, platform: 'ios', name: 'shop.ipa' };
  assert.throws(() => appCapabilities(avd, ipa, { appPath: 'x', runId: 'r', label: 'l' }), /ios app/);
});

test('runs: devices and app targets become projects; no default browser added', () => {
  const web = buildArgs({ types: ['smoke'], devices: ['iphone-17-pro', 'bad id!'] }, false);
  assert.deepEqual(web.projects, ['device-iphone-17-pro']);
  const app = buildArgs({ files: ['tests/mobile-app'], app: { buildId: 'app_1', targets: ['avd-pixel-8'] } }, false);
  assert.deepEqual(app.projects, ['app-avd-pixel-8']);
  const both = buildArgs({ types: ['crossbrowser'], browsers: ['chromium', 'chrome', 'edge'], devices: ['pixel-10'] }, false);
  assert.deepEqual(both.projects, ['chromium', 'chrome', 'edge', 'device-pixel-10']);
});

test('permissions: devices, apps, Appium and the inbox', () => {
  assert.equal(requiredPermission('POST', '/api/devices'), 'admin');
  assert.equal(requiredPermission('DELETE', '/api/devices/pixel-11-pro'), 'admin');
  assert.equal(requiredPermission('POST', '/api/devices/lab/refresh'), 'run');
  assert.equal(requiredPermission('POST', '/api/apps/upload'), 'run');
  assert.equal(requiredPermission('POST', '/api/appium/start'), 'admin');
  assert.equal(requiredPermission('POST', '/api/appium/drivers/uiautomator2'), 'admin');
  assert.equal(requiredPermission('GET', '/api/notifications'), 'view'); // per-user inbox: each user sees only their own notices
  assert.equal(requiredPermission('GET', '/api/devices'), 'view');
});
