import { test as base, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import { env } from '../config/env';
import { tfEmit } from '../utils/tf-channel';

export interface Diagnostics {
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
  /** Asserts the page produced no console errors, uncaught exceptions or failed same-origin requests. */
  expectClean(opts?: { ignore?: RegExp[] }): void;
}

interface NetEntry { method: string; url: string; status: number | null; ms: number | null; resourceType: string; failure?: string; ts: number }

/**
 * Overrides the built-in `page` fixture so every UI test gets, at zero cost to the spec author:
 *  - console / pageerror / network capture → streamed live to the control plane and attached as JSON
 *  - optional Chromium CDP screencast → live "browser stream" pane in the UI
 * Quarantine is an auto fixture with no browser dependency, so it also covers API-only tests.
 */
export const test = base.extend<{ diagnostics: Diagnostics; _quarantine: void }>({
  _quarantine: [async ({}, use, testInfo) => {
    if (env.quarantineFile && fs.existsSync(env.quarantineFile)) {
      const q: { tests?: { testId: string; reason?: string }[] } = JSON.parse(fs.readFileSync(env.quarantineFile, 'utf8'));
      const hit = q.tests?.find((t) => t.testId === testInfo.testId);
      if (hit) {
        testInfo.annotations.push({ type: 'quarantined', description: hit.reason ?? 'Quarantined from the TestForge UI' });
        testInfo.skip(true, `Quarantined: ${hit.reason ?? 'flaky'}`);
      }
    }
    await use();
  }, { auto: true }],

  diagnostics: async ({}, use) => {
    // Filled by the `page` override below; a test that never touches `page` gets empty arrays.
    const d: Diagnostics = {
      consoleErrors: [],
      pageErrors: [],
      failedRequests: [],
      expectClean(opts = {}) {
        const keep = (s: string) => !(opts.ignore ?? []).some((re) => re.test(s));
        expect.soft(d.pageErrors.filter(keep), 'uncaught page errors').toEqual([]);
        expect.soft(d.consoleErrors.filter(keep), 'console errors').toEqual([]);
        expect(d.failedRequests.filter(keep), 'failed same-origin requests').toEqual([]);
      },
    };
    await use(d);
  },

  page: async ({ page, diagnostics, browserName }, use, testInfo) => {
    const consoleLog: { level: string; text: string; location?: string; ts: number }[] = [];
    const network: NetEntry[] = [];
    const started = new Map<object, number>();
    const origin = safeOrigin(testInfo.project.use.baseURL ?? env.baseURL);

    page.on('console', (msg) => {
      const loc = msg.location();
      const entry = { level: msg.type(), text: msg.text(), location: loc.url ? `${loc.url}:${loc.lineNumber}` : undefined, ts: Date.now() };
      consoleLog.push(entry);
      if (entry.level === 'error') diagnostics.consoleErrors.push(entry.text);
      tfEmit({ type: 'console', ...entry });
    });
    page.on('pageerror', (err) => {
      diagnostics.pageErrors.push(`${err.name}: ${err.message}`);
      consoleLog.push({ level: 'pageerror', text: err.stack ?? err.message, ts: Date.now() });
      tfEmit({ type: 'pageerror', text: `${err.name}: ${err.message}`, ts: Date.now() });
    });
    page.on('request', (req) => started.set(req, Date.now()));
    page.on('requestfinished', async (req) => {
      const res = await req.response().catch(() => null);
      const t0 = started.get(req);
      const e: NetEntry = { method: req.method(), url: req.url(), status: res?.status() ?? null, ms: t0 ? Date.now() - t0 : null, resourceType: req.resourceType(), ts: Date.now() };
      network.push(e);
      if (e.status && e.status >= 400 && sameOrigin(e.url, origin) && !/favicon/.test(e.url)) diagnostics.failedRequests.push(`${e.status} ${e.method} ${e.url}`);
      if (e.resourceType === 'document' || e.resourceType === 'fetch' || e.resourceType === 'xhr' || (e.status ?? 0) >= 400) tfEmit({ type: 'network', ...e });
    });
    page.on('requestfailed', (req) => {
      const t0 = started.get(req);
      const e: NetEntry = { method: req.method(), url: req.url(), status: null, ms: t0 ? Date.now() - t0 : null, resourceType: req.resourceType(), failure: req.failure()?.errorText, ts: Date.now() };
      network.push(e);
      tfEmit({ type: 'network', ...e });
    });

    const stopScreencast = env.liveScreencast && browserName === 'chromium' ? await startScreencast(page) : undefined;

    await use(page);

    await stopScreencast?.();
    await testInfo.attach('console-log', { body: JSON.stringify(consoleLog, null, 2), contentType: 'application/json' });
    await testInfo.attach('network-log', { body: JSON.stringify(network, null, 2), contentType: 'application/json' });
  },
});

function safeOrigin(u: string) {
  try { return new URL(u).origin; } catch { return ''; }
}
function sameOrigin(url: string, origin: string) {
  return !!origin && url.startsWith(origin);
}

/** Streams ~3 fps JPEG frames over the tf-channel using CDP Page.startScreencast (Chromium only). */
async function startScreencast(page: Page): Promise<() => Promise<void>> {
  const cdp = await page.context().newCDPSession(page);
  let last = 0;
  cdp.on('Page.screencastFrame', (f: { data: string; sessionId: number; metadata: { deviceWidth: number; deviceHeight: number } }) => {
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
    const now = Date.now();
    if (now - last < 330) return;
    last = now;
    tfEmit({ type: 'frame', data: f.data, width: f.metadata.deviceWidth, height: f.metadata.deviceHeight, url: page.url(), ts: now });
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 45, maxWidth: 960, maxHeight: 720, everyNthFrame: 1 });
  return async () => {
    await cdp.send('Page.stopScreencast').catch(() => {});
    await cdp.detach().catch(() => {});
  };
}
