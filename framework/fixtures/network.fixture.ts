import { test as base, type BrowserContext, type Page, type Route } from '@playwright/test';

type Matcher = string | RegExp;

/**
 * Declarative network chaos for browser tests, built on page.route() / context.setOffline().
 * Every mock is registered on the test's page and torn down automatically.
 */
export class NetworkMocker {
  private hits = new Map<string, number>();

  constructor(private readonly page: Page, private readonly context: BrowserContext) {}

  private count(key: string) {
    this.hits.set(key, (this.hits.get(key) ?? 0) + 1);
  }

  /** How many requests a given mock intercepted (assert the mock was actually exercised). */
  hitCount(url: Matcher) {
    return this.hits.get(String(url)) ?? 0;
  }

  /** Respond with an HTTP error (default 500) and a JSON error body. */
  async failWith(url: Matcher, status = 500, body: unknown = { error: 'Injected failure' }, opts: { times?: number } = {}) {
    await this.page.route(url, async (route) => {
      this.count(String(url));
      await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    }, { times: opts.times });
  }

  /** Delay the real response by `ms` (simulated latency; the test itself never sleeps). */
  async delay(url: Matcher, ms: number) {
    await this.page.route(url, async (route: Route) => {
      this.count(String(url));
      const response = await route.fetch();
      await new Promise((r) => setTimeout(r, ms));
      await route.fulfill({ response });
    });
  }

  /** Replace the response body with fixed JSON (contract stubs, edge-case data). */
  async fulfillJson(url: Matcher, json: unknown, status = 200) {
    await this.page.route(url, async (route) => {
      this.count(String(url));
      await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(json) });
    });
  }

  /** Abort matching requests at the network layer (DNS failure, connection reset...). */
  async abort(url: Matcher, errorCode: Parameters<Route['abort']>[0] = 'failed') {
    await this.page.route(url, async (route) => {
      this.count(String(url));
      await route.abort(errorCode);
    });
  }

  async goOffline() {
    await this.context.setOffline(true);
  }

  async goOnline() {
    await this.context.setOffline(false);
  }

  async reset() {
    await this.page.unrouteAll({ behavior: 'ignoreErrors' });
    await this.context.setOffline(false);
  }
}

export const test = base.extend<{ network: NetworkMocker }>({
  network: async ({ page, context }, use) => {
    const mocker = new NetworkMocker(page, context);
    await use(mocker);
    await mocker.reset();
  },
});
