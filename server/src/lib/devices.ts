/**
 * Device Lab: pure helpers (unit-tested).
 *  - Emulated devices for web testing: every Playwright device profile + admin-added custom devices.
 *  - Native-app targets: Android emulators/devices (adb), iOS simulators (simctl), BrowserStack real devices.
 */

export type Platform = 'ios' | 'android' | 'windows' | 'macos' | 'other';
export type FormFactor = 'phone' | 'tablet' | 'foldable' | 'desktop';
export type Engine = 'chromium' | 'webkit' | 'firefox';

export interface DeviceDescriptor {
  userAgent: string;
  viewport: { width: number; height: number };
  screen?: { width: number; height: number };
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
  defaultBrowserType: Engine;
}

export interface DeviceEntry {
  id: string;                 // slug, also the project suffix: device-<id>
  name: string;
  platform: Platform;
  formFactor: FormFactor;
  orientation: 'portrait' | 'landscape';
  engine: Engine;
  source: 'playwright' | 'custom';
  descriptor: DeviceDescriptor;
  addedAt?: string; addedBy?: string;
}

export const slugify = (s: string) => s.toLowerCase().replace(/\+/g, '-plus').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
export const DEVICE_ID_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
export const deviceProject = (id: string) => `device-${id}`;
export const appProject = (id: string) => `app-${id}`;

export function classify(name: string, d: DeviceDescriptor): { platform: Platform; formFactor: FormFactor; orientation: 'portrait' | 'landscape' } {
  const ua = d.userAgent;
  const platform: Platform = /iPhone|iPad|iPod/.test(ua) || /^i(Phone|Pad)/.test(name) ? 'ios'
    : /Android/.test(ua) ? 'android'
    : /Windows/.test(ua) ? 'windows'
    : /Macintosh/.test(ua) ? 'macos' : 'other';
  const shortSide = Math.min(d.viewport.width, d.viewport.height);
  const formFactor: FormFactor = !d.isMobile ? 'desktop'
    : /fold|flip/i.test(name) && !/cover/i.test(name) ? 'foldable'
    : /ipad|tab|nexus (7|10)|playbook|kindle/i.test(name) || shortSide >= 600 ? 'tablet' : 'phone';
  return { platform, formFactor, orientation: / landscape$/i.test(name) || d.viewport.width > d.viewport.height && d.isMobile ? 'landscape' : 'portrait' };
}

/** Playwright's `devices` map → Device Lab entries (desktop profiles are covered by the browser projects). */
export function playwrightCatalog(devices: Record<string, DeviceDescriptor>): DeviceEntry[] {
  return Object.entries(devices)
    .filter(([, d]) => d.isMobile)
    .map(([name, d]) => ({ id: slugify(name), name, ...classify(name, d), engine: d.defaultBrowserType, source: 'playwright' as const, descriptor: d }));
}

/** Validates an admin-added device (e.g. a phone launched after this Playwright release). */
export function validateCustomDevice(input: Record<string, unknown>, existingIds: string[]): DeviceEntry {
  const name = String(input.name ?? '').trim();
  if (!/^[\w ()+.'-]{2,60}$/.test(name)) throw new Error('Name: 2-60 letters, digits, spaces, ( ) + . \' -');
  const id = slugify(name);
  if (existingIds.includes(id)) throw new Error(`A device called "${name}" already exists`);
  const num = (k: string, min: number, max: number) => {
    const v = Number(input[k]);
    if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${k} must be between ${min} and ${max}`);
    return v;
  };
  const width = Math.round(num('width', 200, 3000));
  const height = Math.round(num('height', 200, 3000));
  const deviceScaleFactor = num('deviceScaleFactor', 1, 5);
  const platform = String(input.platform ?? '') as Platform;
  if (!['ios', 'android', 'windows', 'macos', 'other'].includes(platform)) throw new Error('platform is ios, android, windows, macos or other');
  const formFactor = String(input.formFactor ?? 'phone') as FormFactor;
  if (!['phone', 'tablet', 'foldable', 'desktop'].includes(formFactor)) throw new Error('formFactor is phone, tablet, foldable or desktop');
  const engine = (String(input.engine ?? (platform === 'ios' || platform === 'macos' ? 'webkit' : 'chromium'))) as Engine;
  if (!['chromium', 'webkit', 'firefox'].includes(engine)) throw new Error('engine is chromium, webkit or firefox');
  const userAgent = String(input.userAgent ?? '').trim();
  if (userAgent.length < 10 || userAgent.length > 400 || /[\r\n]/.test(userAgent)) throw new Error('userAgent: 10-400 characters, one line');
  const isMobile = engine === 'firefox' ? false : input.isMobile !== false; // Firefox has no isMobile emulation
  return {
    id, name, platform, formFactor, engine, source: 'custom',
    orientation: width > height ? 'landscape' : 'portrait',
    descriptor: { userAgent, viewport: { width, height }, screen: { width, height }, deviceScaleFactor, isMobile, hasTouch: input.hasTouch !== false, defaultBrowserType: engine },
  };
}

/** Ids present now but not in the previous snapshot ("new devices"). */
export const newIds = (known: string[], current: string[]) => { const k = new Set(known); return current.filter((c) => !k.has(c)); };

// ── Native-app targets ──────────────────────────────────────────────
export type AppProvider = 'local' | 'browserstack';
export interface AppTarget {
  id: string;            // avd-pixel-8-api-35 / adb-emulator-5554 / sim-<udid> / bs-<slug>
  name: string;
  platform: 'android' | 'ios';
  kind: 'emulator' | 'device' | 'simulator' | 'cloud';
  provider: AppProvider;
  osVersion?: string;
  state?: string;        // running / offline / booted / shutdown / available
  caps: Record<string, unknown>; // target-specific Appium capabilities (no app, no secrets)
}

/** `emulator -list-avds` output → AVD targets (Appium boots the AVD itself via appium:avd). */
export function parseAvds(stdout: string): AppTarget[] {
  return stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[\w.-]+$/.test(l)).map((avd) => ({
    id: `avd-${slugify(avd)}`, name: avd.replace(/_/g, ' '), platform: 'android', kind: 'emulator', provider: 'local', state: 'available',
    caps: { platformName: 'Android', 'appium:automationName': 'UiAutomator2', 'appium:avd': avd, 'appium:deviceName': avd },
  }));
}

/** `adb devices -l` output → connected emulators / USB devices. */
export function parseAdbDevices(stdout: string): AppTarget[] {
  const out: AppTarget[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(/^(\S+)\s+(device|offline|unauthorized)\b(.*)$/);
    if (!m) continue;
    const [, serial, state, rest] = m;
    const model = rest.match(/model:(\S+)/)?.[1]?.replace(/_/g, ' ');
    const emulator = serial.startsWith('emulator-');
    out.push({
      id: `adb-${slugify(serial)}`, name: `${model ?? serial}${emulator ? ' (running emulator)' : ' (USB device)'}`, platform: 'android',
      kind: emulator ? 'emulator' : 'device', provider: 'local', state: state === 'device' ? 'running' : state,
      caps: { platformName: 'Android', 'appium:automationName': 'UiAutomator2', 'appium:udid': serial, 'appium:deviceName': model ?? serial },
    });
  }
  return out;
}

/** `xcrun simctl list devices available --json` → iOS / iPadOS simulators. */
export function parseSimctl(json: string): AppTarget[] {
  let data: { devices?: Record<string, { udid: string; name: string; state: string; isAvailable?: boolean }[]> };
  try { data = JSON.parse(json); } catch { return []; }
  const out: AppTarget[] = [];
  for (const [runtime, list] of Object.entries(data.devices ?? {})) {
    const m = runtime.match(/SimRuntime\.(iOS)-(\d+)-(\d+)/);
    if (!m) continue; // watchOS / tvOS / visionOS are out of scope
    const osVersion = `${m[2]}.${m[3]}`;
    for (const d of list) {
      if (d.isAvailable === false) continue;
      out.push({
        id: `sim-${d.udid.toLowerCase()}`, name: `${d.name} (iOS ${osVersion})`, platform: 'ios', kind: 'simulator', provider: 'local', osVersion,
        state: d.state.toLowerCase(),
        caps: { platformName: 'iOS', 'appium:automationName': 'XCUITest', 'appium:udid': d.udid, 'appium:deviceName': d.name, 'appium:platformVersion': osVersion },
      });
    }
  }
  return out;
}

/** BrowserStack App Automate `devices.json` → real-device cloud targets. */
export function parseBrowserStack(list: { os: string; os_version: string; device: string; realMobile?: boolean }[]): AppTarget[] {
  return (Array.isArray(list) ? list : [])
    .filter((d) => /^(android|ios)$/i.test(d.os) && d.device && d.os_version)
    .map((d) => {
      const platform = d.os.toLowerCase() as 'android' | 'ios';
      return {
        id: `bs-${slugify(`${d.device}-${d.os_version}`)}`, name: `${d.device} (${platform === 'ios' ? 'iOS' : 'Android'} ${d.os_version})`,
        platform, kind: 'cloud' as const, provider: 'browserstack' as const, osVersion: d.os_version, state: 'available',
        caps: { platformName: platform === 'ios' ? 'iOS' : 'Android', 'appium:automationName': platform === 'ios' ? 'XCUITest' : 'UiAutomator2', 'bstack:options': { deviceName: d.device, osVersion: d.os_version } },
      };
    });
}

export interface AppBuild {
  id: string; name: string; platform: 'android' | 'ios';
  /** Binary uploaded to TestForge (apk / aab / ipa / zipped .app), or an app already installed on the device. */
  kind: 'binary' | 'installed';
  file?: string; size?: number; sha256?: string;
  appPackage?: string; appActivity?: string; bundleId?: string;
  browserstackUrl?: string; uploadedAt: string; uploadedBy: string;
}

export const APP_EXT: Record<string, 'android' | 'ios'> = { '.apk': 'android', '.aab': 'android', '.ipa': 'ios', '.zip': 'ios' };
export const PACKAGE_RE = /^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/;
export const ACTIVITY_RE = /^\.?[a-zA-Z][\w]*(\.[a-zA-Z][\w$]*)*$/;

/** Full capability set for one build on one target. `appPath` is the local file or BrowserStack bs:// url. */
export function appCapabilities(target: AppTarget, build: AppBuild, opts: { appPath?: string; runId: string; label: string }) {
  if (build.platform !== target.platform) throw new Error(`${build.name} is an ${build.platform} app; ${target.name} runs ${target.platform}`);
  const caps: Record<string, unknown> = { ...target.caps, 'appium:newCommandTimeout': 240 };
  if (build.kind === 'binary') {
    if (!opts.appPath) throw new Error(`${build.name} has no binary for ${target.provider}`);
    caps['appium:app'] = opts.appPath;
  } else if (build.platform === 'android') {
    caps['appium:appPackage'] = build.appPackage;
    if (build.appActivity) caps['appium:appActivity'] = build.appActivity;
  } else {
    caps['appium:bundleId'] = build.bundleId;
  }
  if (target.platform === 'android') caps['appium:autoGrantPermissions'] = true;
  if (target.provider === 'browserstack') {
    caps['bstack:options'] = { ...(target.caps['bstack:options'] as object), projectName: 'TestForge', buildName: opts.label.slice(0, 200), sessionName: opts.runId, debug: true, networkLogs: true };
  }
  return caps;
}
