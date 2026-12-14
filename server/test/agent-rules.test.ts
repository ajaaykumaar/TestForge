import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSchedule, evaluateGates, normaliseAgent, TEMPLATES } from '../src/lib/agent-rules';
import { requiredPermission } from '../src/lib/security';

const opts = { envExists: (id: string) => id === 'local', maxWorkers: 8 };
const base = { name: 'Nightly', envId: 'local', suites: ['smoke'], browsers: ['chromium'] };

test('normaliseAgent fills defaults and keeps canonical order', () => {
  const a = normaliseAgent({ ...base, suites: ['api', 'smoke'], checks: ['gates', 'preflight'] }, opts);
  assert.deepEqual(a.suites, ['smoke', 'api']);
  assert.deepEqual(a.checks, ['preflight', 'gates']);
  assert.equal(a.workers, 4);
  assert.equal(a.retries, 1);
  assert.equal(a.gates.minPassRate, 100);
  assert.equal(a.schedule.enabled, false);
});

test('normaliseAgent rejects bad input', () => {
  assert.throws(() => normaliseAgent({ ...base, name: '' }, opts), /Name is required/);
  assert.throws(() => normaliseAgent({ ...base, envId: 'prod' }, opts), /Unknown environment/);
  assert.throws(() => normaliseAgent({ ...base, suites: ['fuzz'] }, opts), /Unknown suite: fuzz/);
  assert.throws(() => normaliseAgent({ ...base, suites: [] }, opts), /at least one suite/);
  assert.throws(() => normaliseAgent({ ...base, browsers: [] }, opts), /at least one browser/);
  assert.throws(() => normaliseAgent({ ...base, scope: { files: ['../secrets.ts'] } }, opts), /Test scope must be/);
  assert.throws(() => normaliseAgent({ ...base, scope: { files: ['tests/a.ts'] } }, opts), /Test scope must be/);
  assert.equal(normaliseAgent({ ...base, scope: { files: ['tests/smoke', 'tests/e2e/'] } }, opts).scope.files?.length, 2);
  assert.throws(() => normaliseAgent({ ...base, scope: { grep: '(' } }, opts), /not a valid pattern/);
  assert.throws(() => normaliseAgent({ ...base, schedule: { enabled: true, cron: '' } }, opts), /Enter a cron/);
});

test('API-only agents need no browser; test-case scope replaces suites', () => {
  assert.equal(normaliseAgent({ ...base, suites: ['api'], browsers: [] }, opts).browsers.length, 0);
  const scoped = normaliseAgent({ ...base, suites: [], scope: { files: 'framework/tests/smoke/home.spec.ts:12\ntests/e2e/cart.spec.ts' } }, opts);
  assert.deepEqual(scoped.scope.files, ['tests/smoke/home.spec.ts:12', 'tests/e2e/cart.spec.ts']);
});

test('edits merge onto the existing agent and clamp numbers', () => {
  const cur = normaliseAgent(base, opts);
  const next = normaliseAgent({ workers: 99, gates: { maxFlaky: 7 } }, { ...opts, base: cur });
  assert.equal(next.name, 'Nightly');
  assert.equal(next.workers, 8);
  assert.equal(next.gates.maxFlaky, 7);
  assert.equal(next.gates.minPassRate, 100);
});

test('schedules: valid cron, timezone, and a 5-minute floor', () => {
  assert.ok(checkSchedule('0 2 * * *', 'Asia/Kolkata') > Date.now());
  assert.throws(() => checkSchedule('* * * * *'), /at most every 5 minutes/);
  assert.throws(() => checkSchedule('not a cron'), /Invalid schedule/);
  assert.throws(() => checkSchedule('0 2 * * *', 'Mars/Olympus'), /Invalid schedule/);
  for (const t of TEMPLATES) assert.doesNotThrow(() => checkSchedule(t.schedule.cron, t.schedule.timezone), t.id);
});

test('evaluateGates: triage turns recovered failures into flaky', () => {
  const o = { counts: { passed: 95, failed: 3, flaky: 2, skipped: 4 }, durationMs: 12 * 60_000 };
  const strict = { minPassRate: 100, maxFailures: 0, maxFlaky: 3, maxDurationMin: 10 };
  const plain = evaluateGates(o, strict);
  assert.deepEqual(plain.map((g) => g.ok), [false, false, true, false]);
  const triaged = evaluateGates(o, strict, { confirmedFailures: 0, recovered: 3 });
  assert.deepEqual(triaged.map((g) => g.ok), [true, true, false, false]);
  assert.equal(triaged[2].actual, 5);
  assert.equal(evaluateGates({ counts: { passed: 0, failed: 0, flaky: 0, skipped: 2 }, durationMs: 0 }, strict)[0].ok, false);
});

test('agent endpoints need the run permission', () => {
  assert.equal(requiredPermission('GET', '/api/agents'), 'view');
  assert.equal(requiredPermission('POST', '/api/agents'), 'run');
  assert.equal(requiredPermission('PATCH', '/api/agents/agt_1a2b3c4d'), 'run');
  assert.equal(requiredPermission('DELETE', '/api/agents/agt_1a2b3c4d'), 'run');
  assert.equal(requiredPermission('POST', '/api/agents/agt_1a2b3c4d/run'), 'run');
  assert.equal(requiredPermission('POST', '/api/agents/agt_1a2b3c4d/abort'), 'run');
  assert.equal(requiredPermission('POST', '/api/agents/agt_1a2b3c4d/other'), 'admin');
});

test('project agents: types from the project, no environment needed, mobile needs no browsers', () => {
  const project = { types: ['smoke', 'regression', 'accessibility'], mobile: false };
  const a = normaliseAgent({ name: 'Nightly', suites: ['regression', 'accessibility'], browsers: ['chromium'] }, { ...opts, project });
  assert.equal(a.envId, '');
  assert.deepEqual(a.suites, ['smoke', 'regression', 'accessibility'].filter((s) => a.suites.includes(s)));
  assert.throws(() => normaliseAgent({ name: 'x', suites: ['perf'], browsers: ['chromium'] }, { ...opts, project }), /Unknown type of testing/);
  assert.throws(() => normaliseAgent({ name: 'x', suites: ['smoke'], browsers: ['chromium'], envId: 'nope' }, { ...opts, project }), /Unknown environment/);
  assert.throws(() => normaliseAgent({ name: 'x', suites: ['smoke'], browsers: ['chromium'], scope: { files: ['tests/smoke'] } }, { ...opts, project }), /by type or tag/);
  const m = normaliseAgent({ name: 'Android smoke', suites: ['smoke'] }, { ...opts, project: { ...project, mobile: true } });
  assert.deepEqual(m.browsers, []);
});
