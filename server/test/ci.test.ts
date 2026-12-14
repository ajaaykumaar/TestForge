/** CI integration: context validation, commit-status states, JUnit output. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanContext, junitXml, stateOf, triggerLabel } from '../src/services/ci';
import { requiredPermission } from '../src/lib/security';

describe('CI context', () => {
  it('keeps only well-formed values', () => {
    const c = cleanContext({ provider: 'github', repo: 'acme/shop', sha: 'ABCDEF1234567', ref: 'feature/x', pr: '42', buildUrl: 'https://ci.example/1', comment: 'false' });
    assert.deepEqual(c, { provider: 'github', repo: 'acme/shop', sha: 'abcdef1234567', ref: 'feature/x', pr: 42, buildUrl: 'https://ci.example/1', comment: false });
    const bad = cleanContext({ provider: 'evil', repo: '../../x', sha: 'zzz', ref: 'a b;rm', pr: -1, buildUrl: 'javascript:alert(1)' });
    assert.deepEqual(bad, { provider: 'other' });
  });
  it('labels the trigger and maps run status to commit status', () => {
    assert.equal(triggerLabel({ provider: 'gitlab', pr: 7 }), 'CI · gitlab · PR #7');
    assert.equal(triggerLabel({ provider: 'other', ref: 'refs/heads/main' }), 'CI · pipeline · main');
    assert.deepEqual(['queued', 'running', 'passed', 'flaky', 'failed', 'aborted', 'error'].map(stateOf), ['pending', 'pending', 'success', 'success', 'failure', 'error', 'error']);
  });
  it('pipelines need the QA engineer role to start, viewers can poll', () => {
    assert.equal(requiredPermission('POST', '/api/projects/web/ci/runs'), 'run');
    assert.equal(requiredPermission('GET', '/api/projects/web/ci/runs/ci_0123456789'), 'view');
  });
});

describe('JUnit XML', () => {
  it('reports passes, failures, skips and flaky tests with escaped text', () => {
    const t = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ id, title: `Case ${id} <&>`, titlePath: ['', 'Checkout', `Case ${id}`], file: 'checkout.feature.spec.js', line: 1, project: 'chromium', tags: [`@ACME-TC-000${id}`], annotations: [], state: 'done', status, duration: 1500, attempts: [{ retry: 0, startTime: 0, workerIndex: 0, steps: [], attachments: [], logs: [], errors: status === 'failed' ? [{ message: 'expect(locator).toBeVisible()\nfailed "here"' }] : [] }], ...extra });
    const run = { id: 'run_abc123', total: 4, durationMs: 6000, counts: { passed: 2, failed: 1, flaky: 1, skipped: 0, running: 0 }, request: {}, tests: { a: t('1', 'passed'), b: t('2', 'failed'), c: t('3', 'skipped'), d: t('4', 'passed', { outcome: 'flaky' }) } };
    const xml = junitXml(run as never);
    assert.match(xml, /<testsuite name="chromium › Checkout" tests="4" failures="1" skipped="1"/);
    assert.match(xml, /name="ACME-TC-0001 Case 1 &lt;&amp;&gt;"/);
    assert.match(xml, /<failure message="expect\(locator\).toBeVisible\(\)">expect\(locator\).toBeVisible\(\)\nfailed &quot;here&quot;<\/failure>/);
    assert.equal((xml.match(/<failure/g) ?? []).length, 1);
    assert.match(xml, /Flaky: passed on retry/);
  });
});
