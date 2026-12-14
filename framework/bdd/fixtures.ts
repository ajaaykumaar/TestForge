/**
 * Cucumber (playwright-bdd) entry point. Step definitions import { Given, When, Then } from here.
 * Fixtures: everything from ../fixtures (page, pm, api, actor, network, diagnostics) plus the Appium
 * `app` driver and `platform` for mobile projects, plus `world` — per-scenario scratch state.
 */
import { mergeTests } from '@playwright/test';
import { createBdd, test as bddTest } from 'playwright-bdd';
import { test as frameworkTest } from '../fixtures';
import { test as mobileTest } from '../fixtures/mobile-app.fixture';

export interface World {
  /** Values remembered by "I remember …" steps, used as <name> in later steps. */
  vars: Record<string, string>;
  /** Extra request headers for api.steps.ts. */
  headers: Record<string, string>;
  /** Last API response (api.steps.ts). */
  response?: { status: number; body: unknown; headers: Record<string, string> };
}

export const test = mergeTests(bddTest, frameworkTest, mobileTest).extend<{ world: World }>({
  world: async ({}, use) => { await use({ vars: {}, headers: {} }); },
});

export { expect } from '../fixtures';
export const { Given, When, Then, Before, After, Step } = createBdd(test);

/** Replaces <var> references with remembered values and ${ENV} with environment variables. */
export function resolve(text: string, world: World): string {
  return text
    .replace(/<([\w-]+)>/g, (m, k) => world.vars[k] ?? m)
    .replace(/\$\{([A-Z0-9_]+)\}/g, (m, k) => process.env[k] ?? m);
}
