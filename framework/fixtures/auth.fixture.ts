import { test as base, type BrowserContext, type Page } from '@playwright/test';
import fs from 'node:fs';
import { env, hasCredentials, storageStatePath, type Role } from '../config/env';
import { PageManager } from '../pages/PageManager';

export interface Actor {
  role: Role;
  context: BrowserContext;
  page: Page;
  pm: PageManager;
  username: string;
}

export type ActorFactory = (role: Role) => Promise<Actor>;

/**
 * `actor(role)` opens an *isolated* BrowserContext pre-authenticated from that role's storageState
 * (written by tests/setup/auth.setup.ts). Multi-role journeys create several actors in one test;
 * each has its own cookies/storage, exactly like separate users on separate machines.
 * Device emulation from the active project (viewport, UA, touch) is carried over.
 */
export const test = base.extend<{ actor: ActorFactory }>({
  actor: async ({ browser, baseURL, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, locale }, use, testInfo) => {
    const opened: BrowserContext[] = [];
    await use(async (role) => {
      if (!hasCredentials(role)) testInfo.skip(true, `No ${role} credentials configured for environment "${env.envId}"`);
      const state = storageStatePath(role);
      if (!fs.existsSync(state)) throw new Error(`storageState missing for ${role}: ${state}. Run the "setup" project (or Refresh Auth in the UI).`);
      const context = await browser.newContext({
        baseURL, storageState: state, viewport, userAgent, hasTouch, deviceScaleFactor, locale,
        ...(browser.browserType().name() === 'firefox' ? {} : { isMobile }),
      });
      opened.push(context);
      const page = await context.newPage();
      return { role, context, page, pm: new PageManager(page), username: env.credentials[role].username };
    });
    await Promise.all(opened.map((c) => c.close()));
  },
});
