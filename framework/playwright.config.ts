import { defineConfig, devices, type ReporterDescription } from '@playwright/test';
import path from 'node:path';
import { env } from './config/env';
import { appTargets, deviceProjects } from './config/devices';

/** Request-only API specs run once in the `api` project, never per browser. */
const API_ONLY = /tests[\\/]api[\\/].*\.api\.spec\.ts$/;
const SETUP = /.*\.setup\.ts$/;
/** Native-app specs (Appium) run only in app-<target> projects. */
const MOBILE_APP = /[\\/]tests[\\/]mobile-app[\\/]/;

const reportDir = path.resolve(__dirname, env.reportDir);

const reporters: ReporterDescription[] = [
  // When the control plane drives the run, the NDJSON stream reporter owns stdout exclusively
  // (it re-emits plain worker output as `log` events), so terminal reporters are left out.
  env.stream ? ['./utils/reporters/stream-reporter.ts'] : ['list'],
  ['html', { outputFolder: path.join(reportDir, 'html'), open: 'never' }],
  ['json', { outputFile: path.join(reportDir, 'results.json') }],
  ['./utils/reporters/summary-reporter.ts', { outputFile: path.join(reportDir, 'summary.json') }],
];
// CI: inline PR annotations, plus blob output per shard so `merge-reports` can build one HTML report.
if (process.env.GITHUB_ACTIONS === 'true') reporters.push(['github']);
if (process.env.TF_BLOB === '1') {
  reporters.push(['blob', { outputDir: path.join(reportDir, 'blob'), fileName: `report-${process.env.TF_BLOB_NAME ?? 'local'}.zip` }]);
}

/** Browser projects all wait for the auth `setup` project, which refreshes storageState per environment. */
const browserProject = (name: string, use: Record<string, unknown>) => ({
  name,
  use,
  dependencies: ['setup'],
  // The explorer only runs when the control plane starts it (TF_EXPLORE); keep it out of normal suites.
  testIgnore: [API_ONLY, SETUP, MOBILE_APP, ...(process.env.TF_EXPLORE ? [] : [/[\\/]tests[\\/]explore[\\/]/])],
});

export default defineConfig({
  testDir: './tests',
  outputDir: path.resolve(__dirname, env.outputDir),
  // Baselines are committed and namespaced per project + OS (font rendering differs per platform).
  snapshotPathTemplate: '{testDir}/../baselines/{projectName}/{testFilePath}/{arg}-{platform}{ext}',
  fullyParallel: true,
  forbidOnly: env.ci,
  retries: env.retries,
  workers: env.workers,
  timeout: 45_000,
  // First run of a new visual spec writes its baseline instead of failing.
  updateSnapshots: 'missing',
  expect: {
    timeout: 7_000,
    toHaveScreenshot: {
      maxDiffPixelRatio: env.visual.maxDiffPixelRatio,
      threshold: env.visual.threshold,
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
    },
  },
  reporter: reporters,
  use: {
    baseURL: env.baseURL,
    headless: !env.headed,
    testIdAttribute: 'data-testid',
    trace: env.trace,
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
  },
  projects: [
    { name: 'setup', testMatch: SETUP },
    {
      name: 'api',
      testMatch: API_ONLY,
      use: { extraHTTPHeaders: { Accept: 'application/json' } },
    },
    browserProject('chromium', { ...devices['Desktop Chrome'] }),
    browserProject('firefox', { ...devices['Desktop Firefox'] }),
    browserProject('webkit', { ...devices['Desktop Safari'] }),
    browserProject('mobile-chrome', { ...devices['Pixel 7'] }),
    browserProject('mobile-safari', { ...devices['iPhone 15'] }),
    // Branded browsers: the Chrome / Edge your users actually run (installed stable channel).
    browserProject('chrome', { ...devices['Desktop Chrome'], channel: 'chrome' }),
    browserProject('edge', { ...devices['Desktop Edge'], channel: 'msedge' }),
    // Device Lab: any emulated device chosen in the UI (Playwright profiles + admin-added devices).
    ...deviceProjects.map((d) => browserProject(d.project, { ...d.use, browserName: d.use.defaultBrowserType })),
    // Native Android / iOS apps through Appium (local emulators/simulators/devices or BrowserStack).
    ...appTargets.map((t) => ({
      name: t.project,
      testMatch: MOBILE_APP,
      timeout: 5 * 60_000,
      use: { appTarget: t } as Record<string, unknown>,
    })),
  ],
});
