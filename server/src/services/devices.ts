/**
 * Device Lab.
 *
 * Mobile web: every Playwright device profile (the installed framework's Playwright) plus devices an admin
 * adds for phones launched after that release. Each selected device becomes a `device-<id>` project.
 *
 * Native apps (Android / iOS) through Appium:
 *   local         Android emulators (AVDs) and connected devices (adb), iOS simulators (simctl, macOS only),
 *                 driven by an Appium server (setting appiumUrl, default http://127.0.0.1:4723)
 *   browserstack  BrowserStack App Automate real devices (secrets BROWSERSTACK_USERNAME / BROWSERSTACK_ACCESS_KEY)
 * Each selected target becomes an `app-<id>` project that runs tests/mobile-app/**.
 *
 * New device profiles, newly discovered emulators/simulators/cloud devices and devices added by an admin
 * raise an admin notification.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Cron } from 'croner';
import { DATA_DIR, FRAMEWORK_DIR } from '../config';
import {
  APP_EXT, ACTIVITY_RE, appCapabilities, appProject, deviceProject, newIds, PACKAGE_RE, parseAdbDevices, parseAvds, parseBrowserStack,
  parseSimctl, playwrightCatalog, validateCustomDevice, type AppBuild, type AppTarget, type DeviceDescriptor, type DeviceEntry,
} from '../lib/devices';
import { JsonStore } from '../lib/json-store';
import { notifications } from './notifications';
import { integrations, secrets } from './settings';

const APPS_DIR = path.join(DATA_DIR, 'apps');
fs.mkdirSync(APPS_DIR, { recursive: true });

interface LabState {
  custom: DeviceEntry[];
  knownProfiles: string[] | null;   // Playwright profile ids seen so far (null = first start)
  knownTargets: string[] | null;    // native targets seen so far
  targets: AppTarget[];             // last discovery
  discoveredAt?: string;
  discovery: { android: string; ios: string; appium: string; browserstack: string };
  builds: AppBuild[];
}
const store = new JsonStore<LabState>('devices.json', () => ({
  custom: [], knownProfiles: null, knownTargets: null, targets: [], builds: [],
  discovery: { android: 'not checked', ios: 'not checked', appium: 'not checked', browserstack: 'not checked' },
}));

// ── Emulated devices (web) ──────────────────────────────────────────
let profiles: DeviceEntry[] | null = null;
function playwrightProfiles(): DeviceEntry[] {
  if (!profiles) {
    const req = createRequire(path.join(FRAMEWORK_DIR, 'package.json'));
    const { devices } = req('@playwright/test') as { devices: Record<string, DeviceDescriptor> };
    profiles = playwrightCatalog(devices);
  }
  return profiles;
}

export const deviceLab = {
  catalogue(): DeviceEntry[] {
    return [...store.get().custom, ...playwrightProfiles()];
  },
  get: (id: string) => deviceLab.catalogue().find((d) => d.id === id),

  async addCustom(input: Record<string, unknown>, actor: string) {
    const entry = { ...validateCustomDevice(input, deviceLab.catalogue().map((d) => d.id)), addedAt: new Date().toISOString(), addedBy: actor };
    store.update((d) => { d.custom.push(entry); });
    await notifications.push({
      kind: 'device', title: `New device added: ${entry.name}`, link: '/test-matrix-runner/TestMatrixRunner.html#device-lab',
      body: `${actor} added ${entry.name} (${entry.platform}, ${entry.formFactor}, ${entry.descriptor.viewport.width}×${entry.descriptor.viewport.height} @${entry.descriptor.deviceScaleFactor}x, ${entry.engine}). It is available in the Device Lab for web runs.`,
    });
    return entry;
  },
  removeCustom(id: string) {
    if (!store.get().custom.some((d) => d.id === id)) {
      // A built-in profile exists but is read-only (400); anything else is simply unknown (404).
      if (playwrightProfiles().some((p) => p.id === id)) throw new Error('Built-in Playwright profiles cannot be removed; only devices added by admins can');
      throw new Error('Custom device not found');
    }
    store.update((d) => { d.custom = d.custom.filter((x) => x.id !== id); });
  },

  /** Notifies admins about Playwright device profiles that appeared since the last start (e.g. after an upgrade). */
  async checkNewProfiles() {
    const ids = playwrightProfiles().map((p) => p.id);
    const known = store.get().knownProfiles;
    store.update((d) => { d.knownProfiles = ids; });
    if (!known) return [];
    const fresh = newIds(known, ids).map((id) => playwrightProfiles().find((p) => p.id === id)!).filter((p) => p.orientation === 'portrait');
    if (fresh.length) {
      await notifications.push({
        kind: 'device', title: `${fresh.length} new device profile${fresh.length > 1 ? 's' : ''} available`, link: '/test-matrix-runner/TestMatrixRunner.html#device-lab',
        body: `Playwright now emulates: ${fresh.map((p) => p.name).join(', ')}. Add them to your QA agents and nightly runs where they matter.`,
      });
    }
    return fresh;
  },

  // ── Native targets ────────────────────────────────────────────────
  settings() {
    const s = integrations.get('device-lab')?.settings ?? {};
    return { appiumUrl: s.appiumUrl || 'http://127.0.0.1:4723', androidSdk: s.androidSdk || '', browserstack: s.browserstack !== 'false' };
  },
  targets: () => store.get().targets,
  status() {
    const s = store.get();
    return { discoveredAt: s.discoveredAt, discovery: s.discovery, counts: count(s.targets), settings: deviceLab.settings() };
  },

  /** Finds emulators, simulators, USB devices and BrowserStack devices. Notifies admins about new ones. */
  async discover() {
    const found: AppTarget[] = [];
    const discovery = { android: '', ios: '', appium: '', browserstack: '' };

    const sdk = androidSdk(deviceLab.settings().androidSdk);
    if (sdk.emulator || sdk.adb) {
      const avds = sdk.emulator ? parseAvds(await run(sdk.emulator, ['-list-avds']).catch(() => '')) : [];
      const adb = sdk.adb ? parseAdbDevices(await run(sdk.adb, ['devices', '-l']).catch(() => '')) : [];
      found.push(...avds, ...adb);
      discovery.android = `${avds.length} AVD(s), ${adb.length} connected (${sdk.root})`;
    } else discovery.android = 'Android SDK not found (set ANDROID_HOME or the SDK path in Device Lab settings)';

    if (process.platform === 'darwin') {
      const sims = parseSimctl(await run('xcrun', ['simctl', 'list', 'devices', 'available', '--json']).catch(() => '{}'));
      found.push(...sims);
      discovery.ios = `${sims.length} simulator(s)`;
    } else discovery.ios = 'iOS simulators need macOS with Xcode (use BrowserStack for iOS from this host)';

    discovery.appium = await appiumStatus(deviceLab.settings().appiumUrl);

    const bsUser = secrets.value('BROWSERSTACK_USERNAME');
    const bsKey = secrets.value('BROWSERSTACK_ACCESS_KEY');
    if (!deviceLab.settings().browserstack) discovery.browserstack = 'disabled';
    else if (!bsUser || !bsKey) discovery.browserstack = 'add secrets BROWSERSTACK_USERNAME and BROWSERSTACK_ACCESS_KEY';
    else {
      try {
        const res = await fetch('https://api-cloud.browserstack.com/app-automate/devices.json', {
          headers: { Authorization: `Basic ${Buffer.from(`${bsUser}:${bsKey}`).toString('base64')}` }, redirect: 'error', signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bs = parseBrowserStack(await res.json() as never);
        found.push(...bs);
        discovery.browserstack = `${bs.length} real device(s)`;
      } catch (e) { discovery.browserstack = `BrowserStack: ${(e as Error).message}`; }
    }

    const unique = [...new Map(found.map((t) => [t.id, t])).values()];
    const known = store.get().knownTargets;
    store.update((d) => {
      d.targets = unique; d.discovery = discovery; d.discoveredAt = new Date().toISOString();
      d.knownTargets = [...new Set([...(d.knownTargets ?? []), ...unique.map((t) => t.id)])];
    });
    if (known) {
      // Running-emulator (adb) entries come and go; only AVDs, simulators, USB and cloud devices count as "new".
      const fresh = newIds(known, unique.map((t) => t.id)).map((id) => unique.find((t) => t.id === id)!).filter((t) => !(t.kind === 'emulator' && t.id.startsWith('adb-')));
      if (fresh.length) {
        await notifications.push({
          kind: 'device', title: `${fresh.length} new app-testing device${fresh.length > 1 ? 's' : ''} found`, link: '/test-matrix-runner/TestMatrixRunner.html#device-lab',
          body: fresh.slice(0, 15).map((t) => `${t.name} · ${t.kind}${t.provider === 'browserstack' ? ' (BrowserStack)' : ''}`).join('\n') + (fresh.length > 15 ? `\n…and ${fresh.length - 15} more` : ''),
        });
      }
    }
    return { ...deviceLab.status(), targets: unique };
  },

  // ── App builds ────────────────────────────────────────────────────
  builds: () => store.get().builds,
  build: (id: string) => store.get().builds.find((b) => b.id === id),

  saveBinary(fileName: string, data: Buffer, actor: string) {
    const ext = path.extname(fileName).toLowerCase();
    const platform = APP_EXT[ext];
    if (!platform) throw new Error('Upload an .apk / .aab (Android) or .ipa / zipped .app (iOS simulator)');
    if (data.length < 1024) throw new Error('File is too small to be an app');
    const magic = data.subarray(0, 4).toString('hex');
    if (magic !== '504b0304') throw new Error('Not a valid app archive (apk, aab, ipa and zipped .app are all zip files)');
    const id = 'app_' + randomBytes(4).toString('hex');
    const file = `${id}${ext}`;
    fs.writeFileSync(path.join(APPS_DIR, file), data);
    const build: AppBuild = {
      id, name: path.basename(fileName).replace(/[^\w.() -]/g, '_').slice(0, 80), platform, kind: 'binary', file, size: data.length,
      sha256: createHash('sha256').update(data).digest('hex'), uploadedAt: new Date().toISOString(), uploadedBy: actor,
    };
    store.update((d) => { d.builds.unshift(build); });
    return build;
  },

  saveInstalled(input: Record<string, unknown>, actor: string) {
    const platform = input.platform === 'ios' ? 'ios' : input.platform === 'android' ? 'android' : null;
    if (!platform) throw new Error('platform is android or ios');
    const name = String(input.name ?? '').trim();
    if (!/^[\w .()-]{2,60}$/.test(name)) throw new Error('Name: 2-60 characters');
    const build: AppBuild = { id: 'app_' + randomBytes(4).toString('hex'), name, platform, kind: 'installed', uploadedAt: new Date().toISOString(), uploadedBy: actor };
    if (platform === 'android') {
      if (!PACKAGE_RE.test(String(input.appPackage ?? ''))) throw new Error('appPackage looks like com.example.app');
      if (input.appActivity && !ACTIVITY_RE.test(String(input.appActivity))) throw new Error('appActivity looks like .MainActivity');
      build.appPackage = String(input.appPackage); build.appActivity = input.appActivity ? String(input.appActivity) : undefined;
    } else {
      if (!PACKAGE_RE.test(String(input.bundleId ?? ''))) throw new Error('bundleId looks like com.example.app');
      build.bundleId = String(input.bundleId);
    }
    store.update((d) => { d.builds.unshift(build); });
    return build;
  },

  removeBuild(id: string) {
    const b = deviceLab.build(id);
    if (!b) throw new Error('App build not found');
    if (b.file) fs.rmSync(path.join(APPS_DIR, b.file), { force: true });
    store.update((d) => { d.builds = d.builds.filter((x) => x.id !== id); });
  },

  /**
   * Run-time resolution (called when a run spawns): emulated device descriptors and native-app targets,
   * with capabilities. BrowserStack binaries are uploaded once per build and cached (bs:// url).
   */
  async resolveForRun(req: { devices?: string[]; app?: { buildId: string; targets: string[] } }, runId: string, label: string) {
    const devices = (req.devices ?? []).map((id) => {
      const d = deviceLab.get(id);
      if (!d) throw new Error(`Unknown device ${id}`);
      return { project: deviceProject(d.id), name: d.name, use: d.descriptor };
    });
    const apps: { project: string; name: string; platform: string; provider: string; server: string; capabilities: Record<string, unknown> }[] = [];
    if (req.app) {
      const build = deviceLab.build(req.app.buildId);
      if (!build) throw new Error('App build not found');
      for (const tid of req.app.targets) {
        const t = deviceLab.targets().find((x) => x.id === tid);
        if (!t) throw new Error(`Device ${tid} is not in the lab any more. Refresh the Device Lab.`);
        let appPath: string | undefined;
        if (build.kind === 'binary') appPath = t.provider === 'browserstack' ? await browserstackUpload(build) : path.join(APPS_DIR, build.file!);
        apps.push({
          project: appProject(t.id), name: t.name, platform: t.platform, provider: t.provider,
          server: t.provider === 'browserstack' ? 'https://hub-cloud.browserstack.com/wd/hub' : deviceLab.settings().appiumUrl,
          capabilities: appCapabilities(t, build, { appPath, runId, label }),
        });
      }
    }
    return { devices, apps };
  },
};

function count(targets: AppTarget[]) {
  return {
    android: targets.filter((t) => t.platform === 'android').length,
    ios: targets.filter((t) => t.platform === 'ios').length,
    cloud: targets.filter((t) => t.provider === 'browserstack').length,
    local: targets.filter((t) => t.provider === 'local').length,
  };
}

function androidSdk(configured: string) {
  const roots = [configured, process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    path.join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk'), path.join(os.homedir(), 'Library', 'Android', 'sdk'), path.join(os.homedir(), 'Android', 'Sdk')]
    .filter((r): r is string => !!r);
  const exe = process.platform === 'win32' ? '.exe' : '';
  for (const root of roots) {
    const emulator = path.join(root, 'emulator', `emulator${exe}`);
    const adb = path.join(root, 'platform-tools', `adb${exe}`);
    if (fs.existsSync(emulator) || fs.existsSync(adb)) return { root, emulator: fs.existsSync(emulator) ? emulator : '', adb: fs.existsSync(adb) ? adb : '' };
  }
  return { root: '', emulator: '', adb: '' };
}

function run(cmd: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile(cmd, args, { timeout: 15_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

async function appiumStatus(url: string) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return 'Appium URL must be http(s)';
    const res = await fetch(`${url.replace(/\/+$/, '')}/status`, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    const data = await res.json().catch(() => ({})) as { value?: { build?: { version?: string } } };
    return res.ok ? `Appium ${data.value?.build?.version ?? ''} ready at ${url}`.replace('  ', ' ') : `Appium at ${url} answered ${res.status}`;
  } catch {
    return `Appium not reachable at ${url}. Start it from Device Lab → Appium (or run your own Appium server and set its URL).`;
  }
}

async function browserstackUpload(build: AppBuild): Promise<string> {
  if (build.browserstackUrl) return build.browserstackUrl;
  const user = secrets.value('BROWSERSTACK_USERNAME');
  const key = secrets.value('BROWSERSTACK_ACCESS_KEY');
  if (!user || !key) throw new Error('BrowserStack secrets are missing');
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(path.join(APPS_DIR, build.file!))]), build.name);
  form.append('custom_id', `testforge-${build.id}`);
  const res = await fetch('https://api-cloud.browserstack.com/app-automate/upload', {
    method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(10 * 60_000),
    headers: { Authorization: `Basic ${Buffer.from(`${user}:${key}`).toString('base64')}` },
  });
  const data = await res.json().catch(() => ({})) as { app_url?: string; error?: string };
  if (!res.ok || !data.app_url) throw new Error(`BrowserStack upload failed: ${data.error ?? res.status}`);
  store.update((d) => { const b = d.builds.find((x) => x.id === build.id); if (b) b.browserstackUrl = data.app_url; });
  return data.app_url;
}

/** Startup + every 6 hours: new Playwright profiles and new emulators / simulators / cloud devices. */
export function startDeviceWatch() {
  deviceLab.checkNewProfiles().catch((e) => console.warn(`[devices] ${(e as Error).message}`));
  deviceLab.discover().catch((e) => console.warn(`[devices] ${(e as Error).message}`));
  return new Cron('17 */6 * * *', { protect: true }, () => { deviceLab.discover().catch(() => undefined); });
}
