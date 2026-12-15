/** Connection checks: Jira, GitHub Issues, the PR repository and BrowserStack against a stubbed fetch; result storage, alerts, access. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, before, after, beforeEach } from 'node:test';
import { requiredPermission } from '../src/lib/security';
import { runStep, worst, type CheckStep } from '../src/lib/checks';

process.env.TF_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-selftest-'));
process.env.TF_SELFTEST_HOURS = '0';

type Reply = { status?: number; body?: unknown };
let routes: Record<string, Reply | ((init?: RequestInit) => Reply)> = {};
const calls: { url: string; method: string; auth: string }[] = [];
const realFetch = globalThis.fetch;

before(() => {
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, auth: String((init?.headers as Record<string, string> | undefined)?.Authorization ?? '') });
    const key = Object.keys(routes).find((k) => url.split('?')[0] === k);
    if (!key) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    const r = typeof routes[key] === 'function' ? (routes[key] as (i?: RequestInit) => Reply)(init) : routes[key] as Reply;
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });
beforeEach(() => { routes = {}; calls.length = 0; });

const levels = (steps: CheckStep[]) => steps.map((s) => `${s.label}:${s.level}`);

describe('check helpers', () => {
  it('turns errors into failed steps and reports the worst level', async () => {
    const steps: CheckStep[] = [];
    assert.equal(await runStep(steps, 'a', async () => ({ detail: 'fine' })), true);
    assert.equal(await runStep(steps, 'b', async () => ({ level: 'warn', detail: 'hmm' })), true);
    assert.equal(worst(steps), 'warn');
    assert.equal(await runStep(steps, 'c', async () => { throw new Error('boom'); }), false);
    assert.deepEqual(steps.at(-1), { label: 'c', level: 'fail', detail: 'boom' });
    assert.equal(worst(steps), 'fail');
    assert.equal(worst([]), 'fail', 'nothing checked is not a pass');
  });
});

describe('integration checks', () => {
  it('Jira: settings first, then sign-in, project, issue types, permissions and fields (read-only)', async () => {
    const { checkTracker, configureTracker } = await import('../src/services/trackers');
    const { secrets } = await import('../src/services/settings');
    assert.deepEqual(levels(await checkTracker('jira')), ['Settings:fail'], 'nothing is called before the settings are complete');
    assert.equal(calls.length, 0);

    configureTracker('jira', { enabled: true, baseUrl: 'https://acme.atlassian.net', project: 'CHK', email: 'qa@acme.com', storyTypes: 'Story', bugType: 'Bug', sprintField: 'customfield_10020' });
    secrets.set('JIRA_API_TOKEN', 'jira-token');
    const J = 'https://acme.atlassian.net/rest/api/3';
    routes[`${J}/myself`] = { body: { displayName: 'QA Bot' } };
    routes[`${J}/project/CHK`] = { body: { name: 'Checkout', issueTypes: [{ name: 'Story' }, { name: 'Task' }] } };
    routes[`${J}/mypermissions`] = { body: { permissions: { BROWSE_PROJECTS: { havePermission: true }, CREATE_ISSUES: { havePermission: true }, ADD_COMMENTS: { havePermission: true }, TRANSITION_ISSUES: { havePermission: false }, ASSIGN_ISSUES: { havePermission: true } } } };
    routes[`${J}/field`] = { body: [{ id: 'customfield_10020', name: 'Sprint' }] };
    const steps = await checkTracker('jira');
    assert.deepEqual(levels(steps), ['Sign in:ok', 'Project CHK:ok', 'Issue types:fail', 'Permissions:warn', 'Custom fields:ok']);
    assert.match(steps[0].detail!, /QA Bot/);
    assert.match(steps[2].detail!, /Bug not in CHK/);
    assert.match(steps[3].detail!, /TRANSITION_ISSUES/);
    assert.ok(calls.every((c) => c.method === 'GET'), 'a check never writes');
    assert.ok(calls.every((c) => c.auth === `Basic ${Buffer.from('qa@acme.com:jira-token').toString('base64')}`));

    routes[`${J}/myself`] = { status: 401, body: { errorMessages: ['Unauthorized'] } };
    const bad = await checkTracker('jira');
    assert.deepEqual(levels(bad), ['Sign in:fail'], 'stops at the first failing step');
    assert.match(bad[0].detail!, /401/);
  });

  it('GitHub Issues: repository access and labels', async () => {
    const { checkTracker, configureTracker } = await import('../src/services/trackers');
    const { secrets } = await import('../src/services/settings');
    configureTracker('github-issues', { enabled: true, repo: 'acme/shop', epicLabel: 'epic', storyLabel: 'story', keyPrefix: 'GH' });
    secrets.set('GITHUB_ISSUES_TOKEN', 'gh-issues');
    const R = 'https://api.github.com/repos/acme/shop';
    routes[`${R}/labels/epic`] = { body: { name: 'epic' } };
    routes[R] = { body: { full_name: 'acme/shop', private: true, has_issues: true, permissions: { push: false, triage: false } } };
    const steps = await checkTracker('github-issues');
    assert.deepEqual(levels(steps), ['Repository acme/shop:warn', 'Epic label:ok', 'Story label:warn']);
    assert.match(steps[0].detail!, /read only/);
    assert.match(steps[2].detail!, /does not exist/);
    assert.ok(calls.every((c) => c.auth === 'Bearer gh-issues'));
  });

  it('GitHub repository: push access, base branch, projects folder', async () => {
    const { github } = await import('../src/services/github');
    const { integrations, secrets } = await import('../src/services/settings');
    assert.deepEqual(levels(await github.check()), ['Settings:fail']);
    integrations.update('github', { enabled: true, settings: { repo: 'acme/tests', baseBranch: '', projectsRoot: 'framework/projects' } });
    secrets.set('GITHUB_TOKEN', 'gh-pr');
    const R = 'https://api.github.com/repos/acme/tests';
    routes[`${R}/branches/develop`] = { body: { protected: true } };
    routes[R] = { body: { full_name: 'acme/tests', default_branch: 'develop', private: false, permissions: { push: true } } };
    const steps = await github.check();
    assert.deepEqual(levels(steps), ['Repository acme/tests:ok', 'Base branch develop:ok', 'Projects folder framework/projects:warn'], 'default branch used; a missing folder is only a warning');
    assert.match(steps[1].detail!, /protected/);
    routes[R] = { body: { full_name: 'acme/tests', default_branch: 'develop', permissions: { push: false } } };
    assert.deepEqual(levels(await github.check()), ['Repository acme/tests:fail']);
  });

  it('BrowserStack: plan and parallel sessions', async () => {
    const { selftest } = await import('../src/services/selftest');
    const { secrets } = await import('../src/services/settings');
    const r0 = await selftest.run('browserstack', 'tester');
    assert.equal(r0.level, 'fail');
    secrets.set('BROWSERSTACK_USERNAME', 'bsuser');
    secrets.set('BROWSERSTACK_ACCESS_KEY', 'bskey');
    routes['https://api-cloud.browserstack.com/app-automate/plan.json'] = { body: { automate_plan: 'Team', parallel_sessions_running: 1, parallel_sessions_max_allowed: 5 } };
    const r = await selftest.run('browserstack', 'tester');
    assert.equal(r.steps[0].level, 'ok');
    assert.match(r.steps[0].detail!, /Team · 1\/5/);
    routes['https://api-cloud.browserstack.com/app-automate/plan.json'] = { status: 401 };
    assert.match((await selftest.run('browserstack', 'tester')).steps[0].detail!, /refused/);
  });

  it('email: settings are checked before connecting', async () => {
    const { mailer } = await import('../src/services/mailer');
    const steps = await mailer.check();
    assert.deepEqual(levels(steps), ['Settings:fail']);
    assert.match(steps[0].detail!, /host missing/);
  });
});

describe('selftest service', () => {
  it('lists checks, keeps the last result, and skips sending checks in "Run all"', async () => {
    const { selftest } = await import('../src/services/selftest');
    const list = selftest.list();
    const ids = list.map((c) => c.id);
    for (const id of ['storage', 'tools', 'jira', 'github-issues', 'github', 'email', 'browserstack', 'chat-gchat', 'chat-teams', 'slack-pr', 'ai-claude']) assert.ok(ids.includes(id), id);
    assert.equal(list.find((c) => c.id === 'chat-teams')!.sends, true);
    assert.equal(list.find((c) => c.id === 'ai-claude')!.sends, true);
    assert.equal(list.find((c) => c.id === 'browserstack')!.last?.by, 'tester');

    const all = await selftest.runAll('admin');
    const ran = all.results.map((r) => r.id).sort();
    assert.ok(ran.includes('storage') && ran.includes('jira') && ran.includes('github'), ran.join());
    assert.ok(!ran.some((id) => id.startsWith('chat-') || id.startsWith('ai-') || id === 'slack-pr'), 'never sends a message or a paid request');
    assert.ok(!ran.includes('email'), 'unconfigured checks are skipped');
    await assert.rejects(selftest.run('nope', 'x'), /not found/);
  });

  it('scheduled runs notify admins once when a check starts failing, and when it recovers', async () => {
    const { selftest } = await import('../src/services/selftest');
    const { notifications } = await import('../src/services/notifications');
    const { users } = await import('../src/services/users');
    if (!users.list().some((u) => u.role === 'admin')) users.create({ username: 'boss', name: 'Boss', email: 'boss@acme.com', role: 'admin', password: 'Sup3r-secret-pw', projects: ['*'] }, 'test');
    const admin = users.list().find((u) => u.role === 'admin')!;
    const titles = () => notifications.list({ id: admin.id, name: admin.name, role: 'admin' }).map((n) => n.title).filter((t) => t.includes('GitHub repository'));
    const R = 'https://api.github.com/repos/acme/tests';
    routes[R] = { body: { full_name: 'acme/tests', default_branch: 'main', permissions: { push: true } } };
    routes[`${R}/branches/main`] = { body: { protected: false } };
    routes[`${R}/contents/framework/projects`] = { body: [] };
    assert.equal((await selftest.run('github', 'schedule')).level, 'ok');
    routes[R] = { status: 401, body: { message: 'Bad credentials' } };
    await selftest.run('github', 'schedule');
    await selftest.run('github', 'schedule');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(titles()[0], 'Connection check failed: GitHub repository (pull requests)');
    assert.equal(titles().filter((t) => t.includes('failed')).length, 1, 'one notice, not one per run');
    routes[R] = { body: { full_name: 'acme/tests', default_branch: 'main', permissions: { push: true } } };
    await selftest.run('github', 'schedule');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(titles()[0], 'Connection check passes again: GitHub repository (pull requests)');
  });

  it('is admin only', () => {
    assert.equal(requiredPermission('GET', '/api/selftest'), 'admin');
    assert.equal(requiredPermission('POST', '/api/selftest'), 'admin');
    assert.equal(requiredPermission('POST', '/api/selftest/jira'), 'admin');
  });
});
