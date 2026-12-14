import fs from 'node:fs';
import path from 'node:path';

export const ROOT_DIR = path.resolve(__dirname, '..', '..');
export const FRAMEWORK_DIR = path.join(ROOT_DIR, 'framework');
export const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
export const DATA_DIR = path.resolve(process.env.TF_DATA_DIR ?? path.join(ROOT_DIR, 'server', 'data'));
export const RUNS_DIR = path.join(DATA_DIR, 'runs');
export const GENERATED_DIR = path.join(FRAMEWORK_DIR, 'tests', 'generated');
export const DOCS_DIR = path.join(ROOT_DIR, 'docs');

// Minimal .env loader (no dependency): process env always wins.
const envFile = path.join(ROOT_DIR, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  /** Admin console port (separate listener, admin sign-in only). 0 disables it. */
  adminPort: Number(process.env.TF_ADMIN_PORT ?? 4001),
  /** Interface to listen on. Loopback by default; set 0.0.0.0 (Docker/shared) together with TF_API_TOKEN. */
  host: process.env.TF_HOST || '127.0.0.1',
  secretKey: process.env.TF_SECRET_KEY || 'testforge-dev-key-change-me',
  maxConcurrentRuns: Math.max(1, Number(process.env.TF_MAX_CONCURRENT_RUNS ?? 1)),
  maxWorkers: 8,
  triggerToken: process.env.TF_TRIGGER_TOKEN ?? '',
  workspace: process.env.TF_WORKSPACE ?? 'acme/web-e2e',
  liveScreencast: (process.env.TF_LIVE_SCREENCAST ?? '1') !== '0',
  /** URL teammates use to reach this control plane (for links in Slack messages). Empty = no links. */
  publicUrl: (process.env.TF_PUBLIC_URL ?? '').replace(/\/+$/, ''),
  demoBaseUrl: `http://localhost:${process.env.DEMO_PORT ?? 4100}`,
  github: {
    repo: process.env.GITHUB_REPO ?? '',
    baseBranch: process.env.GITHUB_BASE_BRANCH ?? '',
    specRoot: process.env.GITHUB_SPEC_ROOT ?? 'framework/tests/generated',
    apiUrl: process.env.GITHUB_API_URL ?? 'https://api.github.com',
  },
};

for (const d of [DATA_DIR, RUNS_DIR, GENERATED_DIR]) fs.mkdirSync(d, { recursive: true });

/** Maps UI test-type ids to Playwright tags. */
export const TYPE_TAGS: Record<string, string> = {
  smoke: '@smoke', sanity: '@sanity', e2e: '@e2e', regression: '@regression', api: '@api',
  visual: '@visual', a11y: '@a11y', perf: '@perf', crossbrowser: '@crossbrowser', security: '@security',
  integration: '@integration', health: '@health',
};

/** Playwright engines + branded browsers (installed Google Chrome / Microsoft Edge, stable channel). */
export const BROWSER_PROJECTS = ['chromium', 'firefox', 'webkit', 'mobile-chrome', 'mobile-safari', 'chrome', 'edge'] as const;
