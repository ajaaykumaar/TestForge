import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normaliseProject, executionEngine } from '../src/services/projects';
import { checkPasswordStrength, hashPassword, normaliseRole, userFingerprint, verifyPassword } from '../src/services/users';
import { checkRequest, policyFromEnv, requiredPermission, SessionStore, type TokenEntry } from '../src/lib/security';

const web = { name: 'Shop', key: 'SHOP', platforms: ['web'], baseUrl: 'https://shop.test/' };

describe('project rules', () => {
  it('defaults web projects to Playwright + Cucumber and trims the base URL', () => {
    const p = normaliseProject(web);
    assert.equal(p.tool, 'playwright');
    assert.equal(p.bdd, true);
    assert.equal(p.baseUrl, 'https://shop.test');
    assert.equal(executionEngine(p), 'playwright');
  });
  it('forces Appium for mobile and rejects web tools there', () => {
    assert.equal(normaliseProject({ name: 'App', key: 'APP', platforms: ['android', 'ios'] }).tool, 'appium');
    assert.throws(() => normaliseProject({ name: 'App', key: 'APP', platforms: ['android'], tool: 'cypress' }), /Appium/);
  });
  it('rejects Appium on web and web+mobile mixes', () => {
    assert.throws(() => normaliseProject({ ...web, tool: 'appium' }), /Web projects use/);
    assert.throws(() => normaliseProject({ ...web, platforms: ['web', 'ios'] }), /either a web app or a mobile app/);
  });
  it('keeps the language valid for the tool', () => {
    assert.equal(normaliseProject({ ...web, tool: 'selenium' }).language, 'java');
    assert.equal(normaliseProject({ ...web, tool: 'cypress', language: 'java' }).language, 'typescript');
  });
  it('validates keys, URLs and app ids', () => {
    assert.throws(() => normaliseProject({ ...web, key: '1X' }), /key/);
    assert.throws(() => normaliseProject({ ...web, baseUrl: 'ftp://x' }), /http/);
    assert.throws(() => normaliseProject({ name: 'App', key: 'APP', platforms: ['android'], app: { androidPackage: 'not a pkg' } }), /package/);
  });
});

describe('passwords and roles', () => {
  it('hashes with scrypt and verifies', () => {
    const h = hashPassword('correct horse battery');
    assert.match(h, /^scrypt\$/);
    assert.ok(verifyPassword('correct horse battery', h));
    assert.equal(verifyPassword('wrong horse battery', h), false);
  });
  it('rejects weak passwords', () => {
    assert.throws(() => checkPasswordStrength('short'), /at least/);
    assert.throws(() => checkPasswordStrength('aaaaaaaaaaaa'), /easy/);
  });
  it('maps qa → runner', () => {
    assert.equal(normaliseRole('QA'), 'runner');
    assert.throws(() => normaliseRole('root'));
  });
});

describe('user-account sessions', () => {
  const user = { id: 'usr_1', name: 'Ana', role: 'runner' as const, pwdVersion: 1 };
  const cred = (v: number): TokenEntry => ({ id: user.id, name: user.name, role: user.role, token: '', fp: userFingerprint({ ...user, pwdVersion: v }) });
  it('requires sign-in once accounts are enabled, even without env tokens', () => {
    const policy = policyFromEnv({});
    policy.accounts = { enabled: true, credentials: () => [], principalForApiToken: () => null };
    const v = checkRequest({ method: 'GET', path: '/api/runs', headers: { host: 'localhost:4000' } }, policy);
    assert.equal(v.ok, false);
    assert.equal(checkRequest({ method: 'POST', path: '/api/auth/setup', headers: { host: 'localhost:4000' } }, policy).ok, true);
  });
  it('resolves a session to the user and ends it when the password version changes', () => {
    const store = new SessionStore();
    let creds = [cred(1)];
    const policy = { ...policyFromEnv({}), sessions: store, accounts: { enabled: true, credentials: () => creds, principalForApiToken: () => null } };
    const sid = store.create(cred(1));
    const ok = checkRequest({ method: 'GET', path: '/api/runs', headers: { host: 'localhost:4000', cookie: `tf_cp_session=${sid}` } }, policy);
    assert.ok(ok.ok && ok.principal?.id === 'usr_1');
    creds = [cred(2)];
    assert.equal(checkRequest({ method: 'GET', path: '/api/runs', headers: { host: 'localhost:4000', cookie: `tf_cp_session=${sid}` } }, policy).ok, false);
  });
  it('keeps the user list admin-only and own-account writes open to everyone', () => {
    assert.equal(requiredPermission('GET', '/api/users'), 'admin');
    assert.equal(requiredPermission('POST', '/api/auth/password'), 'view');
    assert.equal(requiredPermission('POST', '/api/projects'), 'admin');
  });
});
