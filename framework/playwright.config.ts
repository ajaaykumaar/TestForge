import { defineConfig, devices, type ReporterDescription } from '@playwright/test';
import path from 'node:path';
import { env } from './config/env';

/** Request-only API specs run once in the `api` project, never per browser. */
const API_ONLY = /tests[\\/]api[\\/].*\.api\.spec\.ts$/;
const SETUP = /.*\.setup\.ts$/;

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
  testIgnore: [API_ONLY, SETUP],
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
  ],
});
