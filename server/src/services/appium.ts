/**
 * Managed Appium server: the control plane can run Appium (installed in the framework workspace) on
 * 127.0.0.1, install its drivers, and stop it again. External Appium servers still work: set the Appium URL
 * in Device Lab settings and leave this one stopped.
 *
 *   drivers  uiautomator2 (Android, any OS)  ·  xcuitest (iOS, macOS only)
 *   home     APPIUM_HOME = server/data/appium (drivers live there, not in the user profile)
 */
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, FRAMEWORK_DIR } from '../config';
import { killTree, runNode, spawnNode } from '../lib/proc';
import { integrations } from './settings';

const APPIUM_HOME = path.join(DATA_DIR, 'appium');
fs.mkdirSync(APPIUM_HOME, { recursive: true });
export const DRIVERS = { uiautomator2: 'Android (UiAutomator2)', xcuitest: 'iOS (XCUITest, macOS only)' } as const;
export type DriverName = keyof typeof DRIVERS;

let proc: ChildProcess | null = null;
let port = 4723;
const log: string[] = [];
let installing: string | null = null;

function cli(): string | null {
  try {
    const pkg = require.resolve('appium/package.json', { paths: [FRAMEWORK_DIR] });
    return path.join(path.dirname(pkg), 'index.js');
  } catch {
    return null;
  }
}

/** Appium needs ANDROID_HOME for UiAutomator2: use the Device Lab SDK path when the host env has none. */
const env = () => {
  const sdk = integrations.get('device-lab')?.settings?.androidSdk;
  return { ...process.env, APPIUM_HOME, ...(sdk && !process.env.ANDROID_HOME ? { ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk } : {}) };
};
const push = (s: string) => { for (const l of s.split(/\r?\n/)) if (l.trim()) log.push(l.slice(0, 500)); if (log.length > 300) log.splice(0, log.length - 300); };

export const appium = {
  url: () => `http://127.0.0.1:${port}`,

  async status() {
    const script = cli();
    let drivers: Record<string, { installed: boolean; version?: string }> = {};
    if (script) {
      const out = await runNode(script, ['driver', 'list', '--installed', '--json'], { env: env(), timeoutMs: 60_000 });
      try {
        const parsed = JSON.parse(out.stdout) as Record<string, { version?: string }>;
        drivers = Object.fromEntries(Object.keys(DRIVERS).map((d) => [d, { installed: !!parsed[d], version: parsed[d]?.version }]));
      } catch { drivers = Object.fromEntries(Object.keys(DRIVERS).map((d) => [d, { installed: false }])); }
    }
    return {
      installed: !!script,
      version: script ? JSON.parse(fs.readFileSync(path.join(path.dirname(script), 'package.json'), 'utf8')).version as string : undefined,
      running: !!proc && proc.exitCode === null,
      url: appium.url(), port, home: APPIUM_HOME, installing, drivers,
      log: log.slice(-60),
    };
  },

  /** Installs (or updates) an Appium driver into APPIUM_HOME. */
  async installDriver(name: string) {
    if (!(name in DRIVERS)) throw new Error(`Driver is one of ${Object.keys(DRIVERS).join(', ')}`);
    if (name === 'xcuitest' && process.platform !== 'darwin') throw new Error('The XCUITest driver needs macOS with Xcode. Use BrowserStack for iOS from this host.');
    const script = cli();
    if (!script) throw new Error('Appium is not installed in the framework workspace (npm install -w framework -D appium)');
    if (installing) throw new Error(`Already installing ${installing}`);
    installing = name;
    try {
      push(`$ appium driver install ${name}`);
      let out = await runNode(script, ['driver', 'install', name], { env: env(), timeoutMs: 10 * 60_000 });
      if (out.code !== 0 && /already installed/i.test(out.stdout + out.stderr)) out = await runNode(script, ['driver', 'update', name], { env: env(), timeoutMs: 10 * 60_000 });
      push(out.stdout); push(out.stderr);
      if (out.code !== 0 && !/already installed|no updates? (available|found)/i.test(out.stdout + out.stderr)) throw new Error(`Driver install failed: ${(out.stderr || out.stdout).split('\n').filter(Boolean).slice(-3).join(' ')}`);
      return appium.status();
    } finally {
      installing = null;
    }
  },

  /** Starts Appium on 127.0.0.1:<port> (loopback only). */
  async start(p = 4723) {
    if (proc && proc.exitCode === null) return appium.status();
    const script = cli();
    if (!script) throw new Error('Appium is not installed in the framework workspace (npm install -w framework -D appium)');
    if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new Error('Port must be 1024-65535');
    port = p;
    log.length = 0;
    proc = spawnNode(script, ['server', '--address', '127.0.0.1', '--port', String(port), '--relaxed-security', '--log-no-colors', '--log-level', 'info'], { env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout!.on('data', (c: Buffer) => push(c.toString('utf8')));
    proc.stderr!.on('data', (c: Buffer) => push(c.toString('utf8')));
    proc.on('exit', (code) => { push(`Appium exited (${code})`); });
    // Wait until it answers /status (or exits).
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (proc.exitCode !== null) throw new Error(`Appium exited: ${log.slice(-3).join(' ')}`);
      const ok = await fetch(`${appium.url()}/status`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok).catch(() => false);
      if (ok) return appium.status();
    }
    throw new Error('Appium did not become ready within 20s');
  },

  stop() {
    if (proc) killTree(proc);
    proc = null;
    return { running: false };
  },
};

process.on('exit', () => { if (proc) killTree(proc); });
