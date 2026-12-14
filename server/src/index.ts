/**
 * TestForge control plane.
 *   /                      → redirect to the Stitch dashboard
 *   /<screen>/<File>.html  → original Stitch HTML, served unmodified except: inline demo scripts are
 *                            removed and the screen's bridge module (/app/<screen>.js) is injected.
 *   /app/*                 → frontend bridge modules (live data wiring)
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
import { BASELINES_DIR } from './services/runs';
import { reschedule } from './services/scheduler';
import { syncDigests } from './services/chat';
import { deviceLab, startDeviceWatch } from './services/devices';
import { runs } from './services/runs';

const app = express();
app.disable('x-powered-by');

// ── Access control: Host allow-list, same-origin writes, tokens + roles, audit ──
// Sessions survive a restart; only hashed ids and token fingerprints are written.
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const savedSessions = (() => { try { return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')); } catch { return []; } })();
const policy = policyFromEnv(process.env, new SessionStore(savedSessions, (records) => {
  try { writeJsonAtomic(SESSIONS_FILE, records); } catch (e) { console.error('[auth] could not save sessions:', (e as Error).message); }
}));
app.use((req, res, next) => {
  const v = checkRequest({ method: req.method, path: req.path, headers: req.headers }, policy);
  if (v.ok) {
    res.locals.principal = v.principal;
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

app.get('/api/auth/status', (_req, res) => {
  const p = res.locals.principal as Principal | null;
  res.json({
    required: authRequired(policy),
    authenticated: !!p,
    user: p ? { name: p.name, role: p.role } : null,
    permissions: p ? ROLE_PERMISSIONS[p.role] : [],
  });
});

// Login brute-force guard: 10 failed attempts per IP per 10 minutes.
const failures = new Map<string, { count: number; until: number }>();
app.post('/api/auth/login', express.json({ limit: '4kb' }), (req, res) => {
  if (!authRequired(policy)) return res.json({ ok: true, required: false, user: LOCAL_ADMIN });
  const ip = req.socket.remoteAddress ?? '?';
  const f = failures.get(ip);
  if (f && f.count >= 10 && f.until > Date.now()) return res.status(429).json({ error: 'Too many failed sign-in attempts. Try again in a few minutes.' });
  const entry = tokenEntryFor(String(req.body?.token ?? ''), policy);
  if (!entry) {
    const cur = f && f.until > Date.now() ? f : { count: 0, until: Date.now() + 10 * 60_000 };
    cur.count++;
    failures.set(ip, cur);
    audit({ actor: 'anonymous', role: '-', method: 'POST', path: '/api/auth/login', status: 401, ip, detail: 'invalid token' });
    return res.status(401).json({ error: 'Invalid access token' });
  }
  failures.delete(ip);
  const principal: Principal = { name: entry.name, role: entry.role };
  // Signing in again replaces this browser's previous session rather than leaving it valid.
  policy.sessions.revoke(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
  const sid = policy.sessions.create(entry);
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure}`);
  audit({ actor: principal.name, role: principal.role, method: 'POST', path: '/api/auth/login', status: 200, ip });
  return res.json({ ok: true, user: principal });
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

const STITCH_DIR = path.join(FRONTEND_DIR, 'stitch');
const SCREENS: Record<string, string> = {
  'dashboard': 'dashboard',
  'test-matrix-runner': 'runner',
  'test-cases-suites': 'cases',
  'live-execution-trace': 'live',
  'reports-coverage': 'reports',
  'environments-ci-config': 'environments',
};

/** Serves a Stitch screen: keeps markup + Tailwind config, swaps the static demo script for the live bridge. */
function serveScreen(dir: string, file: string, res: express.Response) {
  const abs = path.join(STITCH_DIR, dir, file);
  if (!abs.startsWith(STITCH_DIR) || !fs.existsSync(abs)) return res.status(404).send('Not found');
  const html = fs.readFileSync(abs, 'utf8')
    .replace(/<script>[\s\S]*?<\/script>/g, '') // bare inline demo scripts only (tailwind config has an id, CDN has src)
    .replace('</body>', `  <script type="module" src="/app/${SCREENS[dir]}.js"></script>\n</body>`);
  res.type('html').set('Cache-Control', 'no-store').send(html);
}

// ── Single-page workspace (docs/design.md). Legacy Stitch screens stay reachable until Part 10. ──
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
app.get('/:dir/:file', (req, res, next) => {
  const { dir, file } = req.params;
  if (!SCREENS[dir] || !file.endsWith('.html')) return next();
  serveScreen(dir, file, res);
});
app.use('/app', express.static(path.join(FRONTEND_DIR, 'app'), { etag: false, maxAge: 0 }));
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
// AI generation (model call + up to 3 validate/repair rounds) can outlast Node's 5-minute default.
server.requestTimeout = 20 * 60_000;
hub.attach(server, (req) => {
  const v = checkRequest({ method: 'GET', path: '/ws', headers: req.headers }, policy, true);
  return v.ok ? { ok: true } : { ok: false, status: v.status };
});
reschedule();
syncDigests();
runs.setDeviceResolver((req, id, label) => deviceLab.resolveForRun(req, id, label));
startDeviceWatch();

server.listen(config.port, config.host, () => {
  const shown = ['127.0.0.1', '::1'].includes(config.host) ? 'localhost' : config.host;
  console.log(`[testforge] control plane on http://${shown}:${config.port}  (ws: /ws)`);
  const byRole = (r: string) => policy.tokens.filter((t) => t.role === r).length;
  console.log(`[testforge] access: ${authRequired(policy)
    ? `tokens required (${byRole('admin')} admin, ${byRole('runner')} runner, ${byRole('viewer')} viewer)`
    : 'no tokens (local single-user mode, full access)'}; hosts: ${policy.allowedHosts.join(', ')}`);
  if (authRequired(policy) && !byRole('admin')) {
    console.warn('[testforge] WARNING: no admin token configured; environments, secrets and integrations cannot be changed. Set TF_API_TOKEN or add an admin to TF_ACCESS_TOKENS.');
  }
  if (!['127.0.0.1', '::1', 'localhost'].includes(config.host) && !authRequired(policy)) {
    console.warn('[testforge] WARNING: listening on a non-loopback interface without access tokens. Anyone who can reach this port can start runs and raise PRs.');
  }
  if (!process.env.TF_SECRET_KEY) {
    console.warn('[testforge] WARNING: TF_SECRET_KEY is not set; stored credentials use a built-in development key. Set it in .env.');
  }
});
