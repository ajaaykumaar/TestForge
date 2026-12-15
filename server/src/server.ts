/**
 * TestForge control plane.
 *   /                      → the QA workspace (single-page app, frontend/index.html + /js, /css)
 *   :adminPort /           → the Admin console (frontend/admin.html), same API and sessions
 *   /api/*                 → REST API (runs, baselines, catalog, AI specs, work items, GitHub PRs, envs, secrets)
 *   /ws                    → WebSocket event stream
 *   /artifacts/<runId>/*   → screenshots, videos, traces, HTML report per run
 *   /trace-viewer/*        → Playwright's bundled trace viewer (opens trace.zip from /artifacts)
 */
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { config, DATA_DIR, FRAMEWORK_DIR, FRONTEND_DIR, ROOT_DIR, RUNS_DIR } from './config';
import { hub } from './lib/hub';
import { audit } from './lib/audit';
import { writeJsonAtomic } from './lib/json-store';
import {
  authRequired, checkRequest, identify, LOCAL_ADMIN, parseCookies, policyFromEnv, ROLE_PERMISSIONS, SESSION_COOKIE, SESSION_TTL_MS,
  SessionStore, tokenEntryFor, type Principal,
} from './lib/security';
import { api } from './routes';
import { core } from './api/core';
import { bddApi } from './api/bdd';
import { tcApi } from './api/testcases';
import { runApi } from './api/project-runs';
import { qualityApi } from './api/quality';
import { workspaceApi } from './api/workspace';
import { adminApi } from './api/admin';
import { ciApi } from './api/ci';
import { perfApi, toolsApi } from './api/perf';
import { securityApi } from './api/security';
import { releasesApi } from './api/releases';
import { buildOpenApi, postmanFrom } from './lib/openapi';
import { migrateSeedFeatures } from './services/testcases';
import { users, userFingerprint } from './services/users';
import { sso, SsoError, ssoSessionMs } from './services/sso';
import { BASELINES_DIR } from './services/runs';
import { reschedule } from './services/scheduler';
import { syncDigests } from './services/chat';
import { deviceLab, startDeviceWatch } from './services/devices';
import { startSelftestSchedule } from './services/selftest';
import { runs, runProject } from './services/runs';
import './services/notify-events';

const app = express();
app.disable('x-powered-by');

// ── Access control: Host allow-list, same-origin writes, tokens + roles, audit ──
// Sessions survive a restart; only hashed ids and token fingerprints are written.
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const savedSessions = (() => { try { return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')); } catch { return []; } })();
const policy = policyFromEnv(process.env, new SessionStore(savedSessions, (records) => {
  try { writeJsonAtomic(SESSIONS_FILE, records); } catch (e) { console.error('[auth] could not save sessions:', (e as Error).message); }
}));
// User accounts. TF_AUTH=off keeps the old single-user local mode (no sign-in) for solo/dev use.
const AUTH_OFF = (process.env.TF_AUTH ?? '').toLowerCase() === 'off';
policy.accounts = {
  enabled: !AUTH_OFF,
  credentials: () => users.credentials(),
  principalForApiToken: (raw) => users.principalForApiToken(raw),
};
const onAdminPort = (req: express.Request) => !!config.adminPort && req.socket.localPort === config.adminPort;
const isLoopback = (ip?: string) => !!ip && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip);
app.use((req, res, next) => {
  const v = checkRequest({ method: req.method, path: req.path, headers: req.headers }, policy);
  if (v.ok) {
    res.locals.principal = v.principal;
    // The Admin console port serves admins only (sign-in and status stay open so the login page works).
    if (onAdminPort(req) && req.path.startsWith('/api/') && !req.path.startsWith('/api/auth/') && authRequired(policy) && v.principal?.role !== 'admin') {
      return res.status(403).json({ error: 'The Admin console is for admins. Use the workspace instead.' });
    }
    // Audit every state change (and every denied one below) with who did it.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.path.startsWith('/api/') && !req.path.startsWith('/api/auth/')) {
      const fullPath = req.path; // capture now: routers rewrite req.path for mounted sub-apps
      res.on('finish', () => audit({ actor: v.principal?.name ?? 'anonymous', role: v.principal?.role ?? '-', method: req.method, path: fullPath, status: res.statusCode, ip: req.socket.remoteAddress }));
    }
    return next();
  }
  if (v.status === 403 && authRequired(policy)) {
    const who = identify(req, policy);
    if (who) audit({ actor: who.name, role: who.role, method: req.method, path: req.path, status: 403, ip: req.socket.remoteAddress, detail: 'denied by role' });
  }
  res.status(v.status);
  return req.path.startsWith('/api/') ? res.json({ error: v.error }) : res.type('text').send(v.error);
});
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.get('/api/auth/status', (req, res) => {
  const p = res.locals.principal as Principal | null;
  const setupRequired = !AUTH_OFF && users.count() === 0;
  res.json({
    required: authRequired(policy),
    authenticated: !!p && !setupRequired,
    setupRequired,
    tokensEnabled: policy.tokens.length > 0,
    user: p ? { id: p.id, name: p.name, role: p.role } : null,
    permissions: p && !setupRequired ? ROLE_PERMISSIONS[p.role] : [],
    workspacePort: config.port,
    adminUrl: config.adminPort ? `${req.protocol}://${(req.headers.host ?? 'localhost').replace(/:\d+$/, '')}:${config.adminPort}/` : null,
  });
});

/**
 * First run: create the initial admin. Only while no user exists, and only from this machine
 * (loopback) or with the TF_API_TOKEN admin token, so nobody on the network can claim the install.
 */
app.post('/api/auth/setup', express.json({ limit: '4kb' }), (req, res) => {
  if (AUTH_OFF || users.count() > 0) return res.status(409).json({ error: 'Setup is already complete. Sign in instead.' });
  // In containers the browser is never on loopback: the TF_API_TOKEN admin token (header or form field) proves ownership.
  const bearer = (req.headers.authorization ?? '').replace(/^Bearer\s+/, '') || String(req.body?.setupToken ?? '');
  const adminToken = !!bearer && tokenEntryFor(bearer, policy)?.role === 'admin';
  if (!isLoopback(req.socket.remoteAddress) && !adminToken) {
    return res.status(403).json({ error: 'Create the first admin from the server itself (http://localhost), or send the TF_API_TOKEN admin token.' });
  }
  try {
    const { setupToken: _t, ...input } = req.body ?? {};
    const u = users.create({ ...input, role: 'admin', projects: ['*'] }, 'setup');
    const rec = users.get(u.id)!;
    const sid = policy.sessions.create({ fp: userFingerprint(rec) });
    setSessionCookie(req, res, sid);
    audit({ actor: u.name, role: 'admin', method: 'POST', path: '/api/auth/setup', status: 200, ip: req.socket.remoteAddress });
    return res.json({ ok: true, user: u });
  } catch (e) { return res.status(400).json({ error: (e as Error).message }); }
});
function setSessionCookie(req: express.Request, res: express.Response, sid: string, maxAgeMs = SESSION_TTL_MS) {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure}`);
}

// Login brute-force guard: 10 failed attempts per IP per 10 minutes.
const failures = new Map<string, { count: number; until: number }>();
app.post('/api/auth/login', express.json({ limit: '4kb' }), (req, res) => {
  if (!authRequired(policy)) return res.json({ ok: true, required: false, user: LOCAL_ADMIN });
  const ip = req.socket.remoteAddress ?? '?';
  const f = failures.get(ip);
  if (f && f.count >= 10 && f.until > Date.now()) return res.status(429).json({ error: 'Too many failed sign-in attempts. Try again in a few minutes.' });
  const viaPassword = req.body?.username !== undefined;
  const user = viaPassword ? users.authenticate(String(req.body.username ?? ''), String(req.body.password ?? '')) : null;
  const entry = viaPassword ? (user ? { name: user.name, role: user.role, id: user.id, fp: userFingerprint(user) } : null) : tokenEntryFor(String(req.body?.token ?? ''), policy);
  if (!entry) {
    const cur = f && f.until > Date.now() ? f : { count: 0, until: Date.now() + 10 * 60_000 };
    cur.count++;
    failures.set(ip, cur);
    audit({ actor: 'anonymous', role: '-', method: 'POST', path: '/api/auth/login', status: 401, ip, detail: viaPassword ? 'invalid credentials' : 'invalid token' });
    return res.status(401).json({ error: viaPassword ? 'Wrong username or password, or the account is disabled.' : 'Invalid access token' });
  }
  failures.delete(ip);
  if (viaPassword && !sso.passwordAllowed(entry.role)) {
    audit({ actor: entry.name, role: entry.role, method: 'POST', path: '/api/auth/login', status: 403, ip, detail: 'password sign-in limited to admins' });
    return res.status(403).json({ error: 'Sign in with your organization account (single sign-on).' });
  }
  const principal: Principal = { name: entry.name, role: entry.role, ...(entry.id ? { id: entry.id } : {}) };
  // Signing in again replaces this browser's previous session rather than leaving it valid.
  policy.sessions.revoke(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
  setSessionCookie(req, res, policy.sessions.create(entry));
  audit({ actor: principal.name, role: principal.role, method: 'POST', path: '/api/auth/login', status: 200, ip });
  return res.json({ ok: true, user: principal });
});
// ── Single sign-on (OpenID Connect) ──
const SSO_COOKIE = 'tf_sso';
const ssoRedirectUri = (req: express.Request, id: string) => `${config.publicUrl || `${req.protocol}://${req.headers.host}`}/api/auth/sso/${id}/callback`;
/** A tiny page that moves the browser on: a same-site navigation, so the SameSite=Strict session cookie is sent. */
const ssoLanding = (res: express.Response, to: string) => res
  .set({ 'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'none'", 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  .type('html').send(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${to.replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c]!)}"><title>Signing in…</title><p>Signing in…</p>`);
const ssoFail = (res: express.Response, msg: string) => ssoLanding(res, `/?sso_error=${encodeURIComponent(msg.slice(0, 200))}`);
app.get('/api/auth/sso', (_req, res) => res.json(sso.publicList()));
app.get('/api/auth/sso/:id/start', async (req, res) => {
  try {
    const { url, state } = await sso.start(String(req.params.id), ssoRedirectUri(req, String(req.params.id)), req.query.next);
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    // Lax: the provider sends the browser back with a cross-site redirect, which Strict cookies do not survive.
    res.setHeader('Set-Cookie', `${SSO_COOKIE}=${state}; HttpOnly; SameSite=Lax; Path=/api/auth/sso; Max-Age=600${secure}`);
    res.set('Cache-Control', 'no-store').redirect(302, url);
  } catch (e) {
    console.warn(`[sso] ${req.params.id}: ${(e as Error).message}`);
    ssoFail(res, e instanceof SsoError || /not found/.test((e as Error).message) ? (e as Error).message : 'The sign-on provider is not reachable right now. Try again, or ask an admin to check its settings.');
  }
});
app.get('/api/auth/sso/:id/callback', async (req, res) => {
  const id = String(req.params.id);
  const ip = req.socket.remoteAddress;
  res.setHeader('Set-Cookie', `${SSO_COOKIE}=; HttpOnly; SameSite=Lax; Path=/api/auth/sso; Max-Age=0`);
  try {
    const url = new URL(ssoRedirectUri(req, id));
    url.search = new URL(req.originalUrl, 'http://x').search;
    const r = await sso.finish(id, url, parseCookies(req.headers.cookie)[SSO_COOKIE]);
    const entry = { name: r.user.name, role: r.user.role, id: r.user.id, fp: userFingerprint(r.user) };
    policy.sessions.revoke(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    // Shorter than a password session: the provider is asked again after sessionHours (someone who left is out by then).
    const ttl = ssoSessionMs(id);
    setSessionCookie(req, res, policy.sessions.create(entry, ttl), ttl);
    res.append('Set-Cookie', `${SSO_COOKIE}=; HttpOnly; SameSite=Lax; Path=/api/auth/sso; Max-Age=0`);
    audit({ actor: r.user.name, role: r.user.role, method: 'GET', path: `/api/auth/sso/${id}`, status: 200, ip, detail: r.created ? 'account created by single sign-on' : 'single sign-on' });
    ssoLanding(res, r.next);
  } catch (e) {
    const msg = (e as Error).message;
    audit({ actor: 'anonymous', role: '-', method: 'GET', path: `/api/auth/sso/${id}`, status: 401, ip, detail: msg.slice(0, 200) });
    ssoFail(res, e instanceof SsoError || /not found/.test(msg) ? msg : 'Sign-in failed. Try again.');
    if (!(e instanceof SsoError)) console.warn(`[sso] ${id}: ${msg}`);
  }
});

app.post('/api/auth/logout', (req, res) => {
  // Delete the session server-side: a copied cookie must not keep working after sign-out.
  const p = res.locals.principal as Principal | null;
  if (policy.sessions.revoke(parseCookies(req.headers.cookie)[SESSION_COOKIE]) && p) {
    audit({ actor: p.name, role: p.role, method: 'POST', path: '/api/auth/logout', status: 200, ip: req.socket.remoteAddress });
  }
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
  res.json({ ok: true });
});

// ── Single-page workspace (docs/design.md) ──
const NODE_MODULES = path.join(ROOT_DIR, 'node_modules');
const SPA_CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self'",
  "img-src 'self' data: blob:", "media-src 'self' blob:", "connect-src 'self' ws: wss:", "frame-src 'self'",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'self'",
].join('; ');
app.get('/', (_req, res) => {
  res.set({ 'Content-Security-Policy': SPA_CSP, 'Cache-Control': 'no-store' }).sendFile(path.join(FRONTEND_DIR, 'index.html'));
});
app.use('/css', express.static(path.join(FRONTEND_DIR, 'css'), { maxAge: 0 }));
app.use('/js', express.static(path.join(FRONTEND_DIR, 'js'), { maxAge: 0 }));
for (const pkg of ['red-hat-text', 'instrument-sans', 'red-hat-mono']) {
  app.use('/vendor/fonts', express.static(path.join(NODE_MODULES, '@fontsource', pkg, 'files'), { immutable: true, maxAge: '30d' }));
}
app.use('/vendor/icons', express.static(path.join(NODE_MODULES, 'material-symbols'), { immutable: true, maxAge: '30d' }));
// Project access for run-level routes that are not under /api/projects/:pid (run detail, live frames,
// artifacts, traces): a QA who cannot open the project cannot read or act on its runs either.
const RUN_PATH = /^\/(?:api\/runs|artifacts)\/(run_[a-f0-9]+)(?:\/|$)/;
app.use((req, res, next) => {
  const m = RUN_PATH.exec(req.path);
  const who = res.locals.principal as Principal | null;
  if (!m || !who) return next();
  const run = runs.get(m[1]);
  if (run && !users.canAccess(who, runProject(run))) return res.status(404).json({ error: 'Run not found' });
  next();
});
// API description generated from the routers below (any signed-in user may read it).
const API_MOUNTS: [string, express.Router][] = [['/api', core], ['/api/projects/:pid/bdd', bddApi], ['/api/projects/:pid', tcApi], ['/api/projects/:pid', runApi], ['/api/projects/:pid', qualityApi], ['/api/projects/:pid', workspaceApi], ['/api/projects/:pid', ciApi], ['/api/projects/:pid', perfApi], ['/api/projects/:pid', securityApi], ['/api/projects/:pid', releasesApi], ['/api', toolsApi], ['/api', adminApi], ['/api', api]];
const apiVersion = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'server', 'package.json'), 'utf8')).version as string; } catch { return '0.0.0'; } })();
const openApiDoc = (req: express.Request) => buildOpenApi(API_MOUNTS, { version: apiVersion, serverUrl: config.publicUrl || `${req.protocol}://${req.headers.host}` });
app.get('/api/openapi.json', (req, res) => res.json(openApiDoc(req)));
app.get('/api/openapi/postman.json', (req, res) => res.attachment('testforge-api.postman_collection.json').json(postmanFrom(openApiDoc(req))));
app.use('/api', core);
app.use('/api/projects/:pid/bdd', bddApi);
app.use('/api/projects/:pid', tcApi);
app.use('/api/projects/:pid', runApi);
app.use('/api/projects/:pid', qualityApi);
app.use('/api/projects/:pid', workspaceApi);
app.use('/api/projects/:pid', ciApi);
app.use('/api/projects/:pid', perfApi);
app.use('/api/projects/:pid', securityApi);
app.use('/api/projects/:pid', releasesApi);
app.use('/api', toolsApi);
app.use('/api', adminApi);
app.use('/api', api);
app.use('/artifacts', express.static(RUNS_DIR, {
  dotfiles: 'deny',
  setHeaders: (res, p) => { if (p.endsWith('.zip')) res.setHeader('Access-Control-Allow-Origin', '*'); },
}));

app.use('/baselines', express.static(BASELINES_DIR, { dotfiles: 'deny', etag: false, maxAge: 0 }));

try {
  const core = path.dirname(require.resolve('playwright-core/package.json', { paths: [FRAMEWORK_DIR] }));
  const viewer = path.join(core, 'lib', 'vite', 'traceViewer');
  if (fs.existsSync(path.join(viewer, 'index.html'))) app.use('/trace-viewer', express.static(viewer));
} catch { /* trace viewer optional: UI falls back to trace.playwright.dev */ }

const server = http.createServer(app);

// ── Admin console: a separate port, same API and sessions. Its root serves admin.html instead of the workspace. ──
const adminApp = express();
adminApp.disable('x-powered-by');
adminApp.get('/', (_req, res) => {
  res.set({ 'Content-Security-Policy': SPA_CSP, 'Cache-Control': 'no-store', 'X-Frame-Options': 'SAMEORIGIN', 'X-Content-Type-Options': 'nosniff' }).sendFile(path.join(FRONTEND_DIR, 'admin.html'));
});
adminApp.use(app);
const adminServer = config.adminPort && config.adminPort !== config.port ? http.createServer(adminApp) : null;
// AI generation (model call + up to 3 validate/repair rounds) can outlast Node's 5-minute default.
server.requestTimeout = 20 * 60_000;
hub.setAccess({
  canSee: (c, projectId) => !c.principal || users.canAccess(c.principal as Principal, projectId),
  projectOfRun: (runId) => { const r = runs.get(runId); return r ? runProject(r) : undefined; },
});
hub.attach(server, (req) => {
  const v = checkRequest({ method: 'GET', path: '/ws', headers: req.headers }, policy, true);
  return v.ok ? { ok: true, ctx: { principal: v.principal } } : { ok: false, status: v.status };
});
reschedule();
try { migrateSeedFeatures(); } catch (e) { console.warn('[testcases] seed migration:', (e as Error).message); }
syncDigests();
runs.setDeviceResolver((req, id, label) => deviceLab.resolveForRun(req, id, label));
startDeviceWatch();
startSelftestSchedule();

adminServer?.listen(config.adminPort, config.host, () => {
  const shown = ['127.0.0.1', '::1'].includes(config.host) ? 'localhost' : config.host;
  console.log(`[testforge] admin console on http://${shown}:${config.adminPort}`);
}).on('error', (e) => console.error(`[testforge] admin console could not listen on ${config.adminPort}: ${e.message}`));
server.listen(config.port, config.host, () => {
  const shown = ['127.0.0.1', '::1'].includes(config.host) ? 'localhost' : config.host;
  console.log(`[testforge] control plane on http://${shown}:${config.port}  (ws: /ws)`);
  const byRole = (r: string) => policy.tokens.filter((t) => t.role === r).length;
  console.log(`[testforge] access: ${!AUTH_OFF
    ? `user accounts (${users.count()} users${policy.tokens.length ? `, ${policy.tokens.length} service tokens` : ''})`
    : authRequired(policy) ? `tokens required (${byRole('admin')} admin, ${byRole('runner')} runner, ${byRole('viewer')} viewer)`
    : 'TF_AUTH=off: local single-user mode, full access'}; hosts: ${policy.allowedHosts.join(', ')}`);
  if (!AUTH_OFF && users.count() === 0) console.log(`[testforge] first run: open http://localhost:${config.port}/ on this machine to create the admin account`);
  if (AUTH_OFF && authRequired(policy) && !byRole('admin')) {
    console.warn('[testforge] WARNING: no admin token configured; environments, secrets and integrations cannot be changed. Set TF_API_TOKEN or add an admin to TF_ACCESS_TOKENS.');
  }
  if (!['127.0.0.1', '::1', 'localhost'].includes(config.host) && !authRequired(policy)) {
    console.warn('[testforge] WARNING: listening on a non-loopback interface without access tokens. Anyone who can reach this port can start runs and raise PRs.');
  }
  if (!process.env.TF_SECRET_KEY) {
    console.warn('[testforge] WARNING: TF_SECRET_KEY is not set; stored credentials use a built-in development key. Set it in .env.');
  }
});
