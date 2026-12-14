import { expect, test } from '../../fixtures';
import { env } from '../../config/env';
import { explore } from '../../utils/explorer';

/**
 * @explore: exploratory testing. Started from the control plane (Explore panel, agents or MCP),
 * which passes settings in TF_EXPLORE. One test per role; every finding is attached as
 * `explore-findings` JSON with screenshots, and critical/major findings fail the test.
 */
const cfg = env.explore;

test.describe('Exploratory testing', { tag: ['@explore'] }, () => {
  test.skip(!cfg, 'Exploratory testing runs only when started from TestForge (TF_EXPLORE)');
  test.describe.configure({ mode: 'parallel' });

  for (const role of cfg?.roles ?? ['anonymous']) {
    test(`explore as ${role}`, { annotation: { type: 'TC', description: 'TC-EXPLORE' } }, async ({ page, actor }, testInfo) => {
      test.setTimeout(30 * 60_000);
      const target = role === 'anonymous' ? page : (await actor(role)).page;
      const result = await explore(target, testInfo, cfg!, role);
      await testInfo.attach('explore-findings', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
      const bad = result.findings.filter((f) => f.severity !== 'minor');
      testInfo.annotations.push({ type: 'explore', description: `${result.pagesVisited.length} pages, ${result.actions} actions, ${result.findings.length} findings (${bad.length} critical/major)` });
      expect(bad.map((f) => `[${f.severity}] ${f.title} @ ${new URL(f.url).pathname}`), `${role}: bugs found`).toEqual([]);
    });
  }
});
