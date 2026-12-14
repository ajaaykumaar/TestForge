// End-to-end tests of TestForge itself (the workspace and the Admin console), not of an app under test.
// Start the server first (npm start), then: npm run test:e2e
// TF_E2E_URL / TF_E2E_ADMIN_URL point at the two ports; TF_E2E_USER / TF_E2E_PASSWORD are an admin account.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.e2e.ts',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list'], ['html', { outputFolder: '../test-results/e2e-report', open: 'never' }]],
  outputDir: '../test-results/e2e',
  use: {
    baseURL: process.env.TF_E2E_URL ?? 'http://localhost:4000',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
});
