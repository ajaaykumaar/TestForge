import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPrMessage, formatMentions, slackEscape, validWebhook, type PrNotice } from '../src/services/notify';

const notice = (over: Partial<PrNotice> = {}): PrNotice => ({
  repo: 'acme/web-e2e', base: 'main',
  story: { key: 'CHK-101', title: 'Promo <codes> & discounts', sprint: 'sprint-24', epic: 'CHK-12', branch: 'test/sprint-24/CHK-12/CHK-101-promo' },
  pr: { number: 42, url: 'https://github.com/acme/web-e2e/pull/42', draft: false, updated: false },
  files: ['framework/tests/generated/CHK-101/promo-codes.spec.ts'],
  commitSha: 'abcdef1234567',
  reviewers: ['qa-lead'],
  lastRun: { id: 'run_1', status: 'passed', passed: 4, failed: 0, flaky: 0, envName: 'Local Demo' },
  ...over,
});
const json = (m: unknown) => JSON.stringify(m);

describe('Slack PR message', () => {
  it('carries the PR link, story, sprint/epic, specs, last run and a Review button', () => {
    const m = buildPrMessage(notice());
    assert.match(m.text, /PR #42 opened for CHK-101/);
    const s = json(m.blocks);
    for (const part of ['<https://github.com/acme/web-e2e/pull/42|#42', 'sprint-24', 'CHK-12', 'promo-codes.spec.ts', '4 passed', 'Review PR', 'abcdef1']) {
      assert.ok(s.includes(part), part);
    }
  });

  it('escapes user text so titles cannot inject Slack markup or mentions', () => {
    const s = json(buildPrMessage(notice({ story: { ...notice().story, title: '<!channel> <https://evil|click>' } })).blocks);
    assert.ok(!s.includes('<!channel>'));
    assert.ok(s.includes('&lt;!channel&gt;'));
    assert.equal(slackEscape('a & <b>'), 'a &amp; &lt;b&gt;');
  });

  it('distinguishes updates and drafts, and handles missing runs', () => {
    assert.match(buildPrMessage(notice({ pr: { ...notice().pr, updated: true } })).text, /updated/);
    assert.match(buildPrMessage(notice({ pr: { ...notice().pr, draft: true } })).text, /opened as draft/);
    assert.ok(json(buildPrMessage(notice({ lastRun: null })).blocks).includes('No TestForge run yet'));
  });

  it('adds an "Open TestForge run" link only when a public URL is configured', () => {
    assert.ok(!json(buildPrMessage(notice()).blocks).includes('Open TestForge run'));
    assert.ok(json(buildPrMessage(notice({ publicUrl: 'https://testforge.acme.dev/' })).blocks)
      .includes('https://testforge.acme.dev/reports-coverage/ReportsCoverage.html?run=run_1'));
  });

  it('truncates long spec lists', () => {
    const files = Array.from({ length: 12 }, (_, i) => `spec-${i}.spec.ts`);
    assert.ok(json(buildPrMessage(notice({ files })).blocks).includes('and 4 more'));
  });

  it('puts mentions at the start of the message', () => {
    assert.ok(json(buildPrMessage(notice(), '<!here>').blocks).includes('<!here> *<https://github.com'));
  });
});

describe('mentions', () => {
  it('converts @here/@channel, user ids and user-group ids; drops anything else', () => {
    assert.equal(formatMentions('@here, U0123ABCD S0456EFGH'), '<!here> <@U0123ABCD> <!subteam^S0456EFGH>');
    assert.equal(formatMentions('@channel'), '<!channel>');
    assert.equal(formatMentions('@everyone <script> john'), '');
  });
});

describe('webhook validation', () => {
  it('accepts only https://hooks.slack.com webhooks', () => {
    assert.ok(validWebhook('https://hooks.slack.com/services/T000/B000/XXXX'));
    assert.ok(validWebhook('https://hooks.slack.com/triggers/T000/123/abc'));
    for (const bad of ['http://hooks.slack.com/services/x', 'https://hooks.slack.com.evil.io/services/x', 'https://evil.io/services/x',
      'https://hooks.slack.com/api/x', 'http://169.254.169.254/latest', 'not a url', undefined]) {
      assert.equal(validWebhook(bad), false, String(bad));
    }
  });
});
