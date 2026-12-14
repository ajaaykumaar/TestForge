import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  can, checkRequest, hostAllowed, identify, originAllowed, policyFromEnv, requiredPermission, SESSION_COOKIE, SESSION_IDLE_MS, SESSION_TTL_MS, SessionStore, tokenFingerprint, type SessionRecord,
} from '../src/lib/security';

const open = policyFromEnv({});
const teamEnv = {
  TF_API_TOKEN: 'admin-token-0001',
  TF_RUNNER_TOKEN: 'runner-token-001',
  TF_VIEWER_TOKEN: 'viewer-token-001',
  TF_ACCESS_TOKENS: 'alice:admin:alice-token-0001, bob:runner:bob-token-00001,pm:viewer:pm-token-000001',
  TF_ALLOWED_HOSTS: 'testforge.acme.internal',
};
const team = policyFromEnv(teamEnv);
const H = (h: Record<string, string>) => h;
const bearer = (t: string) => ({ host: 'localhost:4000', authorization: `Bearer ${t}` });
const req = (method: string, path: string, headers: Record<string, string>) => checkRequest({ method, path, headers }, team);

describe('host allow-list (DNS rebinding)', () => {
  it('accepts loopback hosts with or without port', () => {
    for (const h of ['localhost:4000', '127.0.0.1:4000', '[::1]:4000', 'LOCALHOST']) assert.ok(hostAllowed(h, open), h);
  });
  it('rejects foreign hosts unless allow-listed', () => {
    assert.equal(hostAllowed('evil.example:4000', open), false);
    assert.equal(hostAllowed(undefined, open), false);
    assert.ok(hostAllowed('testforge.acme.internal', team));
  });
});

describe('origin check (CSRF)', () => {
  it('allows same-origin and non-browser clients', () => {
    assert.ok(originAllowed('http://localhost:4000', 'localhost:4000'));
    assert.ok(originAllowed(undefined, 'localhost:4000'));
  });
  it('blocks other origins, other ports and opaque origins', () => {
    assert.equal(originAllowed('https://evil.example', 'localhost:4000'), false);
    assert.equal(originAllowed('http://localhost:3000', 'localhost:4000'), false);
    assert.equal(originAllowed('null', 'localhost:4000'), false);
  });
});

describe('token configuration', () => {
  it('reads simple role tokens and named users', () => {
    assert.deepEqual(team.tokens.map((t) => `${t.name}:${t.role}`), ['admin:admin', 'runner:runner', 'viewer:viewer', 'alice:admin', 'bob:runner', 'pm:viewer']);
  });
  it('rejects short, reused and malformed tokens', () => {
    assert.throws(() => policyFromEnv({ TF_API_TOKEN: 'short' }), /too short/);
    assert.throws(() => policyFromEnv({ TF_API_TOKEN: 'same-token-0001', TF_VIEWER_TOKEN: 'same-token-0001' }), /reused/);
    assert.throws(() => policyFromEnv({ TF_ACCESS_TOKENS: 'carol:superuser:carol-token-001' }), /name:viewer\|runner\|admin:token/);
  });
  it('local mode (no tokens) treats everyone as admin', () => {
    assert.deepEqual(identify({ headers: {} }, open), { name: 'local', role: 'admin' });
    assert.ok(checkRequest({ method: 'POST', path: '/api/secrets', headers: H({ host: 'localhost:4000' }) }, open).ok);
  });
});

describe('identity', () => {
  it('maps bearer tokens and session cookies to the right user', () => {
    assert.deepEqual(identify({ headers: { authorization: 'Bearer bob-token-00001' } }, team), { name: 'bob', role: 'runner' });
    const sid = team.sessions.create({ fp: tokenFingerprint('pm-token-000001') });
    assert.deepEqual(identify({ headers: { cookie: `x=1; ${SESSION_COOKIE}=${sid}` } }, team), { name: 'pm', role: 'viewer' });
  });
  it('rejects unknown tokens and raw tokens in the cookie', () => {
    assert.equal(identify({ headers: { authorization: 'Bearer nope-nope-nope' } }, team), null);
    assert.equal(identify({ headers: { cookie: `${SESSION_COOKIE}=admin-token-0001` } }, team), null);
    assert.equal(identify({ headers: {} }, team), null);
  });
});

describe('permission map', () => {
  it('reads are view, except secrets and audit', () => {
    assert.equal(requiredPermission('GET', '/api/runs'), 'view');
    assert.equal(requiredPermission('GET', '/api/secrets'), 'admin');
    assert.equal(requiredPermission('GET', '/api/audit'), 'admin');
  });
  it('run-level writes', () => {
    for (const [m, p] of [['POST', '/api/runs/start'], ['POST', '/api/runs/run_1/abort'], ['POST', '/api/runs/run_1/tests/abc-1/flag'],
      ['POST', '/api/workitems/CHK-1/run'], ['POST', '/api/workitems/branch'], ['POST', '/api/workitems/CHK-1/pr'],
      ['POST', '/api/environments/local/auth/refresh'], ['POST', '/api/environments/local/probe'], ['POST', '/api/generated'], ['POST', '/api/generated/validate']]) {
      assert.equal(requiredPermission(m, p), 'run', `${m} ${p}`);
    }
  });
  it('everything else that writes is admin (deny by default)', () => {
    for (const [m, p] of [['POST', '/api/baselines/update'], ['POST', '/api/quarantine'], ['DELETE', '/api/quarantine'], ['POST', '/api/environments'],
      ['PUT', '/api/environments/local'], ['DELETE', '/api/environments/local'], ['POST', '/api/secrets'], ['PATCH', '/api/integrations/slack-pr'],
      ['POST', '/api/integrations/slack-pr/test'], ['DELETE', '/api/generated'], ['POST', '/api/some/new/endpoint'], ['PATCH', '/api/runs/start']]) {
      assert.equal(requiredPermission(m, p), 'admin', `${m} ${p}`);
    }
  });
  it('roles include the ones below them', () => {
    assert.ok(can({ name: 'a', role: 'admin' }, 'run'));
    assert.ok(can({ name: 'r', role: 'runner' }, 'view'));
    assert.equal(can({ name: 'r', role: 'runner' }, 'admin'), false);
    assert.equal(can({ name: 'v', role: 'viewer' }, 'run'), false);
    assert.equal(can(null, 'view'), false);
  });
});

describe('checkRequest with roles', () => {
  it('viewer: can read runs, reports and artifacts; cannot run or see secrets', () => {
    const v = bearer('pm-token-000001');
    assert.ok(req('GET', '/api/runs', v).ok);
    assert.ok(req('GET', '/artifacts/run_1/report/html/index.html', v).ok);
    const run = req('POST', '/api/runs/start', v);
    assert.equal(!run.ok && run.status, 403);
    assert.match(!run.ok ? run.error : '', /viewer.*runner role/);
    assert.equal(req('GET', '/api/secrets', v).ok, false);
  });
  it('runner: can run, author specs and raise PRs; cannot approve baselines or touch settings', () => {
    const r = bearer('bob-token-00001');
    for (const p of ['/api/runs/start', '/api/generated', '/api/workitems/CHK-1/pr']) assert.ok(req('POST', p, r).ok, p);
    for (const [m, p] of [['POST', '/api/baselines/update'], ['POST', '/api/secrets'], ['PATCH', '/api/integrations/github'], ['POST', '/api/quarantine']]) {
      assert.equal(req(m, p, r).ok, false, `${m} ${p}`);
    }
  });
  it('admin: everything', () => {
    const a = bearer('alice-token-0001');
    for (const [m, p] of [['POST', '/api/baselines/update'], ['POST', '/api/secrets'], ['GET', '/api/audit'], ['DELETE', '/api/environments/x']]) {
      assert.ok(req(m, p, a).ok, `${m} ${p}`);
    }
  });
  it('anonymous: 401 on API/artifacts/ws; the app shell, login, health and the CI hook stay public', () => {
    const anon = (m: string, p: string) => req(m, p, { host: 'localhost:4000' });
    assert.equal(anon('GET', '/api/runs').ok, false);
    assert.equal(anon('GET', '/artifacts/run_1/trace.zip').ok, false);
    assert.equal(checkRequest({ method: 'GET', path: '/ws', headers: H({ host: 'localhost:4000' }) }, team, true).ok, false);
    for (const p of ['/', '/js/app.js', '/css/app.css', '/api/auth/status', '/api/health']) assert.ok(anon('GET', p).ok, p);
    assert.ok(anon('POST', '/api/hooks/trigger').ok);
    for (const p of ['/dashboard/Dashboard.html', '/app/core.js']) assert.equal(anon('GET', p).ok, false, p);
  });
  it('cross-site requests are blocked before roles are even considered', () => {
    const v = req('POST', '/api/runs/start', { ...bearer('alice-token-0001'), origin: 'https://evil.example' });
    assert.equal(!v.ok && v.status, 403);
    assert.equal(!v.ok && v.error, 'Cross-origin request blocked');
    const ws = checkRequest({ method: 'GET', path: '/ws', headers: H({ host: 'localhost:4000', origin: 'https://evil.example' }) }, open, true);
    assert.equal(ws.ok, false);
  });
  it('rebinding hosts get 421', () => {
    const v = checkRequest({ method: 'GET', path: '/api/runs', headers: H({ host: 'attacker.example' }) }, open);
    assert.equal(!v.ok && v.status, 421);
  });
});

describe('UI sessions (AUTH-011)', () => {
  const setup = () => {
    let now = 1_000_000;
    let saved: SessionRecord[] = [];
    const store = new SessionStore([], (r) => { saved = r; }, () => now);
    const policy = policyFromEnv(teamEnv, store);
    const cookie = (sid: string) => ({ headers: { cookie: `${SESSION_COOKIE}=${sid}` } });
    return { policy, store, cookie, saved: () => saved, tick: (ms: number) => { now += ms; } };
  };
  const bobFp = tokenFingerprint('bob-token-00001');

  it('session ids are random and differ per sign-in, and never contain the token', () => {
    const { store } = setup();
    const a = store.create({ fp: bobFp });
    const b = store.create({ fp: bobFp });
    assert.notEqual(a, b);
    assert.match(a, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(!a.includes('bob-token'));
  });
  it('sign-out revokes the session: the same cookie stops working', () => {
    const { policy, store, cookie } = setup();
    const sid = store.create({ fp: bobFp });
    assert.deepEqual(identify(cookie(sid), policy), { name: 'bob', role: 'runner' });
    assert.equal(store.revoke(sid), true);
    assert.equal(identify(cookie(sid), policy), null);
    assert.equal(store.revoke(sid), false);
  });
  it('expires after the idle limit and after the absolute lifetime', () => {
    const { policy, store, cookie, tick } = setup();
    const idle = store.create({ fp: bobFp });
    tick(SESSION_IDLE_MS + 1);
    assert.equal(identify(cookie(idle), policy), null);
    const busy = store.create({ fp: bobFp });
    for (let used = 0; used < SESSION_TTL_MS; used += SESSION_IDLE_MS / 2) { assert.ok(identify(cookie(busy), policy)); tick(SESSION_IDLE_MS / 2); }
    tick(1);
    assert.equal(identify(cookie(busy), policy), null, 'kept alive by use, still ends at the absolute limit');
  });
  it('a session dies when its token is removed from the configuration', () => {
    const { store, cookie } = setup();
    const sid = store.create({ fp: bobFp });
    const withoutBob = policyFromEnv({ ...teamEnv, TF_ACCESS_TOKENS: 'alice:admin:alice-token-0001' }, store);
    assert.equal(identify(cookie(sid), withoutBob), null);
  });
  it('persists only hashes and restores them after a restart', () => {
    const { store, saved } = setup();
    const sid = store.create({ fp: bobFp });
    const json = JSON.stringify(saved());
    assert.ok(!json.includes(sid) && !json.includes('bob-token'));
    const restarted = policyFromEnv(teamEnv, new SessionStore(JSON.parse(json), undefined, () => 1_000_000));
    assert.deepEqual(identify({ headers: { cookie: `${SESSION_COOKIE}=${sid}` } }, restarted), { name: 'bob', role: 'runner' });
    assert.equal(new SessionStore([{ idHash: 'x', fp: 1 }, 'junk', null]).size, 0, 'malformed records are dropped');
  });
});
it('admin console API is admin-only; project agents are QA (runner) actions', () => {
  assert.equal(requiredPermission('GET', '/api/admin/overview'), 'admin');
  assert.equal(requiredPermission('POST', '/api/admin/assignments'), 'admin');
  assert.equal(requiredPermission('GET', '/api/projects/web/agents'), 'view');
  assert.equal(requiredPermission('POST', '/api/projects/web/agents'), 'run');
  assert.equal(requiredPermission('POST', '/api/projects/web/agents/agt_1a2b3c4d/run'), 'run');
  assert.equal(requiredPermission('PATCH', '/api/projects/web/agents/agt_1a2b3c4d'), 'run');
  assert.equal(requiredPermission('DELETE', '/api/projects/web/agents/agt_1a2b3c4d'), 'run');
});
