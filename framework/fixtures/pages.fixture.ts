import { test as base } from '@playwright/test';
import { PageManager } from '../pages/PageManager';

/** Injects a PageManager bound to the test's (observability-instrumented) page. */
export const test = base.extend<{ pm: PageManager }>({
  pm: async ({ page }, use) => {
    await use(new PageManager(page));
  },
});
