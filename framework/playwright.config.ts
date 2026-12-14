import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
import { env } from './config/env';
import { appTargets, deviceProjects } from './config/devices';
import { reporters } from './config/reporters';

/** Request-only API specs run once in the `api` project, never per browser. */
const API_ONLY = /tests[\\/]api[\\/].*\.api\.spec\.ts$/;
const SETUP = /.*\.setup\.ts$/;
/** Native-app specs (Appium) run only in app-<target> projects. */
const MOBILE_APP = /[\\/]tests[\\/]mobile-app[\\/]/;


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
