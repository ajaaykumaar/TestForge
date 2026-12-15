/** Single sign-on: provider rules, role mapping, and the full OIDC flow against a mock provider. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, before, after } from 'node:test';
import { domainAllowed, issuerOf, mapRole, normaliseProvider, safeNext, verifiedEmail } from '../src/lib/sso';
import { startMockIdp } from './helpers/mock-idp';

process.env.TF_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-sso-'));

const TENANT = '3f1c2a4e-1b2c-4d5e-8f90-123456789abc';

describe('provider settings', () => {
  it('builds issuers from presets and validates each kind', () => {
    assert.equal(issuerOf({ kind: 'google' }), 'https://accounts.google.com');
    assert.equal(issuerOf(normaliseProvider({ kind: 'entra', clientId: 'c', tenant: TENANT })), `https://login.microsoftonline.com/${TENANT}/v2.0`);
    assert.equal(issuerOf(normaliseProvider({ kind: 'okta', clientId: 'c', domain: 'https://acme.okta.com/', authServer: 'default' })), 'https://acme.okta.com/oauth2/default');
    assert.throws(() => normaliseProvider({ kind: 'entra', clientId: 'c', tenant: 'common' }), /multi-tenant/);
    assert.throws(() => normaliseProvider({ kind: 'entra', clientId: 'c', tenant: 'contoso.com' }), /GUID/);
    assert.throws(() => normaliseProvider({ kind: 'oidc', clientId: 'c', issuer: 'http://idp.example.com' }), /https/);
    assert.doesNotThrow(() => normaliseProvider({ kind: 'oidc', clientId: 'c', issuer: 'http://127.0.0.1:9999' }));
    assert.throws(() => normaliseProvider({ kind: 'google' }), /Client id/);
    assert.throws(() => normaliseProvider({ kind: 'google', clientId: 'c', rules: [{ claim: 'groups', value: 'x', role: 'root' }] }), /role must be/);
    assert.throws(() => normaliseProvider({ kind: 'google', clientId: 'c', allowedDomains: 'not a domain' }), /not a domain/);
    const p = normaliseProvider({ kind: 'google', clientId: 'c', scopes: 'email profile', allowedDomains: '@Acme.com' });
    assert.deepEqual(p.scopes, ['openid', 'email', 'profile']);
    assert.deepEqual(p.allowedDomains, ['acme.com']);
    assert.equal(p.id, 'google');
  });

  it('maps claims to the highest matching role, else the default', () => {
    const rules = [
      { claim: 'groups', value: 'qa-*', role: 'runner' as const },
      { claim: 'groups', value: 'QA-Leads', role: 'admin' as const },
      { claim: 'realm_access.roles', value: 'tf-admin', role: 'admin' as const },
    ];
    assert.equal(mapRole({ rules, defaultRole: 'viewer' }, { groups: ['qa-team'] }).role, 'runner');
    assert.equal(mapRole({ rules, defaultRole: 'viewer' }, { groups: ['qa-team', 'qa-leads'] }).role, 'admin', 'case-insensitive, highest wins');
    assert.equal(mapRole({ rules, defaultRole: 'viewer' }, { realm_access: { roles: ['tf-admin'] } }).role, 'admin', 'dotted claim paths');
    assert.equal(mapRole({ rules, defaultRole: 'none' }, { groups: ['sales'] }).role, 'none');
    assert.equal(mapRole({ rules, defaultRole: 'viewer' }, {}).role, 'viewer');
  });

  it('trusts only verified emails, checks domains (and Google hd), and keeps return paths local', () => {
    assert.equal(verifiedEmail({ kind: 'oidc', trustEmail: false }, { email: 'A@x.io', email_verified: true }), 'a@x.io');
    assert.equal(verifiedEmail({ kind: 'oidc', trustEmail: false }, { email: 'a@x.io' }), '');
    assert.equal(verifiedEmail({ kind: 'entra', trustEmail: true }, { preferred_username: 'a@x.io' }), 'a@x.io');
    assert.equal(domainAllowed({ kind: 'oidc', allowedDomains: ['acme.com'] }, 'a@acme.com', {}), true);
    assert.equal(domainAllowed({ kind: 'oidc', allowedDomains: ['acme.com'] }, 'a@evil.com', {}), false);
    assert.equal(domainAllowed({ kind: 'google', allowedDomains: ['acme.com'] }, 'a@acme.com', { hd: 'other.com' }), false);
    assert.equal(safeNext('/#/runs/run_1'), '/#/runs/run_1');
    for (const bad of ['https://evil.example', '//evil.example', '/\\evil', 'javascript:alert(1)']) assert.equal(safeNext(bad), '/');
  });
});

describe('sign-in flow (mock OpenID provider)', () => {
  let idp: Awaited<ReturnType<typeof startMockIdp>>;
  before(async () => { idp = await startMockIdp({ clientId: 'tf-client', clientSecret: 'tf-secret' }); });
  after(() => idp.close());

  const REDIRECT = 'http://localhost:4000/api/auth/sso/corp/callback';
  /** Browser: follow /start → provider → our callback URL; returns what finish() needs. */
  async function signIn(svc: typeof import('../src/services/sso').sso, next?: string) {
    const { url, state } = await svc.start('corp', REDIRECT, next);
    const r = await fetch(url, { redirect: 'manual' });
    return { callback: new URL(r.headers.get('location')!), state };
  }

  it('creates the account with the mapped role, then signs the same identity in again', async () => {
    const { sso } = await import('../src/services/sso');
    const { users } = await import('../src/services/users');
    users.create({ username: 'boss', name: 'Boss', email: 'boss@acme.com', role: 'admin', password: 'a-long-password-1' }, 't');
    const view = sso.upsert({
      id: 'corp', kind: 'oidc', name: 'Acme SSO', issuer: idp.issuer, clientId: 'tf-client', clientSecret: 'tf-secret', enabled: true,
      autoCreate: true, defaultRole: 'viewer', allowedDomains: ['acme.com'], scopes: 'openid email profile groups',
      rules: [{ claim: 'groups', value: 'qa-engineers', role: 'runner' }],
    });
    assert.equal('clientSecret' in view, false, 'the secret is never returned');
    assert.equal(view.hasSecret, true);
    assert.deepEqual(await sso.test('corp').then((t) => [t.issuer, t.pkce]), [idp.issuer, true]);

    idp.next({ sub: 'u-100', email: 'quinn@acme.com', email_verified: true, name: 'Quinn QA', groups: ['qa-engineers'] });
    const a = await signIn(sso, '/#/runs');
    const authz = idp.lastAuthorize!;
    assert.equal(authz.get('code_challenge_method'), 'S256');
    assert.ok(authz.get('nonce') && authz.get('state'));
    const r1 = await sso.finish('corp', a.callback, a.state);
    assert.equal(r1.created, true);
    assert.equal(r1.next, '/#/runs');
    assert.equal(r1.user.role, 'runner');
    assert.equal(r1.user.username, 'quinn');
    assert.equal(r1.user.passwordless, true);
    assert.deepEqual(r1.user.sso!.map((l) => [l.provider, l.sub]), [['corp', 'u-100']]);

    // Same subject, email changed at the provider: still the same account (matched by subject).
    idp.next({ sub: 'u-100', email: 'quinn.new@acme.com', email_verified: true, groups: ['qa-engineers'] });
    const b = await signIn(sso);
    const r2 = await sso.finish('corp', b.callback, b.state);
    assert.equal(r2.user.id, r1.user.id);
    assert.equal(r2.created, false);

    // An existing account is linked by its verified email.
    idp.next({ sub: 'u-boss', email: 'boss@acme.com', email_verified: true });
    const c = await signIn(sso);
    const r3 = await sso.finish('corp', c.callback, c.state);
    assert.equal(r3.user.username, 'boss');
    assert.equal(r3.user.role, 'admin', "syncRole 'create' leaves existing roles alone");
  });

  it('refuses tampered tokens, replays, foreign browsers, cancelled sign-ins, and disallowed people', async () => {
    const { sso, SsoError } = await import('../src/services/sso');
    const { users } = await import('../src/services/users');
    const attempt = async (user: Record<string, unknown> | null, opts: { bound?: string | null } = {}) => {
      if (user) idp.next(user as never);
      const s = await signIn(sso);
      return sso.finish('corp', s.callback, opts.bound === undefined ? s.state : opts.bound ?? undefined);
    };
    const ok = { sub: 'u-200', email: 'pat@acme.com', email_verified: true };
    for (const t of ['nonce', 'aud', 'iss', 'signature', 'expired'] as const) {
      idp.tamper = t;
      await assert.rejects(attempt(ok), (e: Error) => e instanceof SsoError && /did not confirm/.test(e.message), `tampered ${t}`);
    }
    idp.tamper = null;
    await assert.rejects(attempt(ok, { bound: 'someone-elses-state' }), /another browser/);
    await assert.rejects(attempt(ok, { bound: null }), /another browser/);
    // Replay: the same callback twice.
    idp.next(ok);
    const s = await signIn(sso);
    await sso.finish('corp', s.callback, s.state);
    await assert.rejects(sso.finish('corp', s.callback, s.state), /expired or was already used/);
    await assert.rejects(attempt(null), /cancelled/);
    await assert.rejects(attempt({ sub: 'u-300', email: 'eve@evil.com', email_verified: true }), /evil\.com cannot sign in/);
    await assert.rejects(attempt({ sub: 'u-301', email: 'mallory@acme.com' }), /no verified email/, 'unverified email in an allowed domain');
    // A disabled account stays out.
    const pat = users.bySso('corp', 'u-200')!;
    users.update(pat.id, { disabled: true });
    await assert.rejects(attempt(ok), /disabled/);
  });

  it("applies role changes with syncRole 'always', and 'none' keeps unmatched people out", async () => {
    const { sso } = await import('../src/services/sso');
    sso.upsert({ syncRole: 'always', defaultRole: 'none', autoCreate: true, rules: [{ claim: 'groups', value: 'qa-engineers', role: 'runner' }, { claim: 'groups', value: 'qa-leads', role: 'admin' }] }, 'corp');
    idp.next({ sub: 'u-100', email: 'quinn@acme.com', email_verified: true, groups: ['qa-leads'] });
    let s = await signIn(sso);
    assert.equal((await sso.finish('corp', s.callback, s.state)).user.role, 'admin');
    idp.next({ sub: 'u-100', email: 'quinn@acme.com', email_verified: true, groups: [] });
    s = await signIn(sso);
    await assert.rejects(sso.finish('corp', s.callback, s.state), /no TestForge role/);
    idp.next({ sub: 'u-999', email: 'new@acme.com', email_verified: true, groups: ['marketing'] });
    s = await signIn(sso);
    await assert.rejects(sso.finish('corp', s.callback, s.state), /no TestForge role/);
    sso.upsert({ autoCreate: false, defaultRole: 'viewer' }, 'corp');
    idp.next({ sub: 'u-998', email: 'stranger@acme.com', email_verified: true });
    s = await signIn(sso);
    await assert.rejects(sso.finish('corp', s.callback, s.state), /no TestForge account for stranger@acme\.com/);
  });

  it('limits password sign-in to admins only while a provider is on', async () => {
    const { sso } = await import('../src/services/sso');
    sso.setPasswordLogin('admins');
    assert.equal(sso.passwordAllowed('runner'), false);
    assert.equal(sso.passwordAllowed('admin'), true);
    sso.upsert({ enabled: false }, 'corp');
    assert.equal(sso.passwordAllowed('runner'), true, 'no provider on: passwords work again');
    assert.deepEqual(sso.publicList().providers, []);
    assert.throws(() => sso.setPasswordLogin('admins'), /Turn on a sign-on provider/);
  });

  it('keeps the sign-in endpoints public and provider settings admin-only', async () => {
    const { requiredPermission, checkRequest, policyFromEnv, SessionStore } = await import('../src/lib/security');
    assert.equal(requiredPermission('GET', '/api/sso'), 'admin');
    assert.equal(requiredPermission('PUT', '/api/sso/providers/corp'), 'admin');
    const policy = policyFromEnv({ TF_API_TOKEN: 'x'.repeat(32) } as NodeJS.ProcessEnv, new SessionStore([], () => {}));
    const req = (method: string, p: string) => checkRequest({ method, path: p, headers: { host: 'localhost:4000' } }, policy);
    assert.equal(req('GET', '/api/auth/sso').ok, true);
    assert.equal(req('GET', '/api/auth/sso/corp/start').ok, true);
    assert.equal(req('GET', '/api/auth/sso/corp/callback').ok, true);
    assert.equal(req('GET', '/api/sso').ok, false);
    assert.equal(req('POST', '/api/auth/sso/corp/callback').ok, false, 'only GET is public');
  });
});
