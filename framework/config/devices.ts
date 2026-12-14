/**
 * Device Lab inputs from the control plane:
 *   TF_DEVICES      emulated devices for web tests → one `device-<id>` project each
 *   TF_APP_TARGETS  native-app targets (Appium)     → one `app-<id>` project each
 * Both are JSON arrays; empty/absent means "none".
 */

export interface DeviceProjectSpec {
  project: string;
  name: string;
  use: Record<string, unknown>;
}

export interface AppTarget {
  project: string;
  name: string;
  platform: 'android' | 'ios';
  provider: 'local' | 'browserstack';
  /** Appium server (local) or the BrowserStack hub. Credentials come from env, never from here. */
  server: string;
  capabilities: Record<string, unknown>;
}

const PROJECT_RE = /^(device|app)-[a-z0-9][a-z0-9-]{0,99}$/;

function parseList<T extends { project: string }>(raw: string | undefined, prefix: 'device' | 'app'): T[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((x) => x && typeof x.project === 'string' && PROJECT_RE.test(x.project) && x.project.startsWith(prefix + '-')) : [];
  } catch {
    return [];
  }
}

export const deviceProjects = parseList<DeviceProjectSpec>(process.env.TF_DEVICES, 'device');
export const appTargets = parseList<AppTarget>(process.env.TF_APP_TARGETS, 'app');
