/**
 * Cucumber (playwright-bdd) runs for one TestForge project.
 *
 *   TF_BDD_PROJECT=<project id>   features in projects/<id>/features, custom steps in projects/<id>/steps
 *   TF_BDD_PLATFORM=web|mobile    which shared step library to load
 *
 * The control plane sets both, runs `bddgen` (feature → spec generation, fails on undefined steps),
 * then `playwright test -c playwright.bdd.config.ts`. Web projects get the browser/device projects;
 * mobile projects get one app-<target> project per Device Lab target.
 */
import { defineConfig, devices } from '@playwright/test';
import { defineBddConfig } from 'playwright-bdd';
import path from 'node:path';
import { env } from './config/env';
import { appTargets, deviceProjects } from './config/devices';
import { reporters } from './config/reporters';

const project = (process.env.TF_BDD_PROJECT || 'default').replace(/[^a-z0-9-]/g, '');
const platform = process.env.TF_BDD_PLATFORM === 'mobile' ? 'mobile' : 'web';
const root = `projects/${project}`;

const testDir = defineBddConfig({
  features: `${root}/features/**/*.feature`,
  steps: [`bdd/fixtures.ts`, `bdd/steps/common/**/*.ts`, `bdd/steps/${platform}/**/*.ts`, `${root}/steps/**/*.ts`],
  outputDir: `.features-gen/${project}`,
  missingSteps: 'fail-on-gen',
  featuresRoot: `${root}/features`,
  disableWarnings: { importTestFrom: true },
});

const web = (name: string, use: Record<string, unknown>) => ({ name, use });

export default defineConfig({
  testDir,
  outputDir: path.resolve(__dirname, env.outputDir),
  fullyParallel: true,
  forbidOnly: env.ci,
  retries: env.retries,
  workers: env.workers,
  timeout: platform === 'mobile' ? 5 * 60_000 : 60_000,
  expect: { timeout: 7_000 },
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
  projects: platform === 'mobile'
    ? appTargets.map((t) => ({ name: t.project, use: { appTarget: t } as Record<string, unknown> }))
    : [
        web('chromium', { ...devices['Desktop Chrome'] }),
        web('firefox', { ...devices['Desktop Firefox'] }),
        web('webkit', { ...devices['Desktop Safari'] }),
        web('mobile-chrome', { ...devices['Pixel 7'] }),
        web('mobile-safari', { ...devices['iPhone 15'] }),
        web('chrome', { ...devices['Desktop Chrome'], channel: 'chrome' }),
        web('edge', { ...devices['Desktop Edge'], channel: 'msedge' }),
        ...deviceProjects.map((d) => web(d.project, { ...d.use, browserName: d.use.defaultBrowserType })),
      ],
});
