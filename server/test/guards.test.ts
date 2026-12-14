/** The PR-only GitHub guard and the AI-spec guardrails: the two places that must never regress. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normaliseSource, staticChecks } from '../src/services/generated';
import { assertWritable, BRANCH_RE, branchName } from '../src/services/github';
import { buildArgs } from '../src/services/runs';

describe('GitHub: PR-only branch guard', () => {
  it('builds story branch names', () => {
    assert.equal(branchName('24', 'chk-12', 'chk-101', 'Promo codes: SAVE20!'), 'test/sprint-24/CHK-12/CHK-101-promo-codes-save20');
    assert.equal(branchName('Sprint 7', 'PAY-3', 'PAY-30'), 'test/sprint-7/PAY-3/PAY-30');
  });
  it('rejects malformed keys', () => {
    assert.throws(() => branchName('24', 'main', 'x'));
    assert.throws(() => branchName('24', 'CHK-12', '../../etc'));
  });
  it('refuses protected and non-story branches', () => {
    for (const b of ['main', 'master', 'develop', 'release/1.2', 'hotfix/x', 'gh-pages', 'feature/foo', 'trunk']) {
      assert.throws(() => assertWritable(b, 'trunk'), /protected|only story branches/, b);
    }
    assert.doesNotThrow(() => assertWritable('test/sprint-24/CHK-12/CHK-101-promo', 'main'));
    assert.ok(!BRANCH_RE.test('test/sprint-24/CHK-12/CHK-101/../../main'));
  });
});

describe('AI spec guardrails', () => {
  const good = `import { test, expect } from '../../fixtures';
test('applies promo @regression @story-CHK-101', { annotation: { type: 'TC', description: 'TC-1' } }, async ({ pm }) => {
  await pm.cart.open();
  await expect(pm.cart.total).toBeVisible();
});`;

  it('accepts a contract-compliant spec', () => {
    assert.deepEqual(staticChecks(normaliseSource(good), 'CHK-101').filter((i) => i.level === 'error'), []);
  });

  it('strips markdown fences and fixes import depth for the story folder', () => {
    const out = normaliseSource('```ts\n' + good + '\n```');
    assert.ok(!out.includes('```'));
    assert.match(out, /from '\.\.\/\.\.\/\.\.\/fixtures'/);
  });

  const rules = (code: string) => staticChecks(code, 'CHK-101').filter((i) => i.level === 'error').map((i) => i.rule);
  it('flags hard waits, .only, raw @playwright/test, missing tags and hard-coded passwords', () => {
    assert.ok(rules(good.replace('await pm.cart.open();', 'await page.waitForTimeout(500);')).includes('no-hard-wait'));
    assert.ok(rules(good.replace("test('", "test.only('")).includes('no-only'));
    assert.ok(rules(good.replace("'../../fixtures'", "'@playwright/test'")).includes('framework-import'));
    assert.ok(rules(good.replace('@regression ', '')).includes('type-tag'));
    assert.ok(rules(good.replace('await pm.cart.open();', "const password = 'hunter22';")).includes('no-secrets'));
  });
});

describe('run argument builder', () => {
  it('ANDs type tags with the extra grep and excludes @destructive on read-only envs', () => {
    const { args } = buildArgs({ types: ['smoke', 'e2e'], grep: '@story-CHK-101', browsers: ['chromium'] }, true);
    const grep = args[args.indexOf('--grep') + 1];
    assert.equal(grep, '(?=.*(@smoke|@e2e)\\b)(?=.*@story-CHK-101)');
    assert.equal(args[args.indexOf('--grep-invert') + 1], '@destructive');
  });
  it('drops file arguments that try to escape the test dir', () => {
    const { args } = buildArgs({ files: ['tests/smoke/app-health.spec.ts:3', '../../secrets.txt', 'tests/x.ts;rm -rf /'] }, false);
    assert.ok(args.includes('tests/smoke/app-health.spec.ts:3'));
    assert.ok(!args.some((a) => a.includes('..') || a.includes(';')));
  });
});
