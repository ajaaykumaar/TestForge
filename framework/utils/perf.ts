import type { Page, TestInfo } from '@playwright/test';
import { env } from '../config/env';

export interface WebVitals {
  lcp: number | null;   // ms
  cls: number | null;   // unitless
  inp: number | null;   // ms (max interaction duration observed; approximates p98 for short sessions)
  fcp: number | null;   // ms
  ttfb: number | null;  // ms (responseStart)
  domContentLoaded: number | null;
  load: number | null;
  transferKb: number | null;
}

export interface VitalsReport {
  route: string;
  project: string;
  browser: string;
  metrics: WebVitals;
  budgets: typeof env.budgets;
  supported: { lcp: boolean; cls: boolean; inp: boolean };
  cdp?: Record<string, number>;
}

/**
 * Installed before navigation via addInitScript so buffered entries are captured from t=0.
 * Uses only standard PerformanceObserver APIs; unsupported entry types are skipped, never thrown.
 */
function vitalsInitScript() {
  type V = { lcp: number | null; cls: number; inp: number | null; fcp: number | null; supported: Record<string, boolean> };
  const w = window as unknown as { __tfVitals: V };
  const types: readonly string[] = (PerformanceObserver as unknown as { supportedEntryTypes?: string[] }).supportedEntryTypes ?? [];
  const v: V = { lcp: null, cls: 0, inp: null, fcp: null, supported: { lcp: types.includes('largest-contentful-paint'), cls: types.includes('layout-shift'), inp: types.includes('event') } };
  w.__tfVitals = v;
  const observe = (type: string, cb: (e: PerformanceEntry & Record<string, any>) => void, extra: Record<string, unknown> = {}) => {
    if (!types.includes(type)) return;
    new PerformanceObserver((list) => list.getEntries().forEach((e) => cb(e as any))).observe({ type, buffered: true, ...extra } as PerformanceObserverInit);
  };
  observe('largest-contentful-paint', (e) => { v.lcp = e.renderTime || e.loadTime || e.startTime; });
  observe('layout-shift', (e) => { if (!e.hadRecentInput) v.cls += e.value; });
  observe('event', (e) => { if (e.interactionId) v.inp = Math.max(v.inp ?? 0, e.duration); }, { durationThreshold: 16 });
  observe('paint', (e) => { if (e.name === 'first-contentful-paint') v.fcp = e.startTime; });
}

export async function installVitals(page: Page) {
  await page.addInitScript(vitalsInitScript);
}

/** Resolves after two animation frames: lets the browser flush pending paint/LCP entries (state-based, no sleeps). */
async function settleFrames(page: Page) {
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
}

export async function readVitals(page: Page): Promise<{ metrics: WebVitals; supported: VitalsReport['supported'] }> {
  await page.waitForLoadState('load');
  await settleFrames(page);
  return page.evaluate(() => {
    const w = window as unknown as { __tfVitals?: { lcp: number | null; cls: number; inp: number | null; fcp: number | null; supported: { lcp: boolean; cls: boolean; inp: boolean } } };
    const v = w.__tfVitals;
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const round = (n: number | null | undefined, d = 0) => (n == null ? null : Number(n.toFixed(d)));
    return {
      supported: v?.supported ?? { lcp: false, cls: false, inp: false },
      metrics: {
        lcp: round(v?.lcp),
        cls: v?.supported.cls ? round(v.cls, 4) : null,
        inp: round(v?.inp),
        fcp: round(v?.fcp),
        ttfb: round(nav?.responseStart),
        domContentLoaded: round(nav?.domContentLoadedEventEnd),
        load: round(nav?.loadEventEnd),
        transferKb: nav ? round(nav.transferSize / 1024, 1) : null,
      },
    };
  });
}

/** Chromium-only: CDP Performance.getMetrics (heap, DOM nodes, layout/script durations). */
export async function readCdpMetrics(page: Page): Promise<Record<string, number> | undefined> {
  if (page.context().browser()?.browserType().name() !== 'chromium') return undefined;
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Performance.enable');
    const { metrics } = await cdp.send('Performance.getMetrics');
    const pick = ['JSHeapUsedSize', 'Nodes', 'LayoutCount', 'RecalcStyleCount', 'ScriptDuration', 'TaskDuration'];
    return Object.fromEntries(metrics.filter((m) => pick.includes(m.name)).map((m) => [m.name, Number(m.value.toFixed(3))]));
  } finally {
    await cdp.detach();
  }
}

export async function attachVitals(testInfo: TestInfo, report: VitalsReport) {
  await testInfo.attach('web-vitals', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
}
