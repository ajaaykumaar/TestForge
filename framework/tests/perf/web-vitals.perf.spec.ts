import { ProductCard } from '../../components/ProductCard';
import { env } from '../../config/env';
import { expect, test } from '../../fixtures';
import { attachVitals, installVitals, readCdpMetrics, readVitals } from '../../utils/perf';

/**
 * @perf — client-side Navigation Timing + Core Web Vitals (LCP, CLS, INP) via PerformanceObserver,
 * plus CDP Performance.getMetrics on Chromium. Budgets come from TF_PERF_* env vars.
 * Metrics an engine does not expose (e.g. LCP/INP on WebKit) are annotated, not failed.
 */
test.describe('Web Vitals budgets', { tag: ['@perf'] }, () => {
  for (const route of ['/', '/catalog']) {
    test(`vitals within budget: ${route}`, { annotation: { type: 'TC', description: 'TC-5001' } }, async ({ page, browserName }, testInfo) => {
      await installVitals(page);
      await page.goto(route);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      // One real interaction so INP has an event to measure.
      await new ProductCard(page.getByTestId('product-card').first()).addToCart();

      const { metrics, supported } = await readVitals(page);
      const cdp = await readCdpMetrics(page);
      await attachVitals(testInfo, { route, project: testInfo.project.name, browser: browserName, metrics, budgets: env.budgets, supported, cdp });

      for (const [k, ok] of Object.entries(supported)) if (!ok) testInfo.annotations.push({ type: 'perf', description: `${k.toUpperCase()} not exposed by ${browserName}` });

      expect.soft(metrics.ttfb).toBeWithinBudget(env.budgets.ttfbMs, 'TTFB (ms)');
      // Core Web Vitals are Chromium-defined; lab budgets are enforced there and recorded for other engines.
      if (browserName !== 'chromium') {
        testInfo.annotations.push({ type: 'perf', description: `LCP ${metrics.lcp ?? 'n/a'}ms · CLS ${metrics.cls ?? 'n/a'} · INP ${metrics.inp ?? 'n/a'}ms (recorded, budgets enforced on Chromium)` });
        return;
      }
      if (supported.lcp) expect.soft(metrics.lcp).toBeWithinBudget(env.budgets.lcpMs, 'LCP (ms)');
      if (supported.cls) expect.soft(metrics.cls).toBeWithinBudget(env.budgets.cls, 'CLS');
      if (supported.inp && metrics.inp !== null) expect.soft(metrics.inp).toBeWithinBudget(env.budgets.inpMs, 'INP (ms)');
    });
  }
});
