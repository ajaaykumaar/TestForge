/**
 * Control-plane access control. The server can start browsers against any URL, read stored
 * credentials (decrypted into child processes) and open GitHub PRs, so it must not be reachable
 * by other machines or by other websites open in the user's browser.
 *
 *  1. Host allow-list    → blocks DNS-rebinding (evil.com resolving to 127.0.0.1).
 *  2. Origin check       → blocks cross-site requests (CSRF) to localhost from any web page.
 *  3. Tokens + roles     → viewer / runner / admin. The browser UI logs in once (HttpOnly cookie),
 *                          MCP/CI send `Authorization: Bearer <token>`.
 *
 * Roles (each includes the one before):
 *  - viewer: read dashboards, runs, reports, traces, catalog, specs, environments (masked), work items.
 *  - runner: + start/abort runs, flag tests, refresh auth / probe environments, import/validate
 *            AI specs, create story branches and raise PRs (PRs are reviewed on GitHub anyway).
 *  - admin:  + environments, secrets, integrations, approving visual baselines, quarantine,
 *            deleting specs, audit log. Anything not listed below is admin-only (deny by default).
 *
 * Everything here is pure / dependency-free so it can be unit-tested.
 */
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export type Role = 'viewer' | 'runner' | 'admin';
export type Permission = 'view' | 'run' | 'admin';

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  viewer: ['view'],
  runner: ['view', 'run'],
  admin: ['view', 'run', 'admin'],
};

export interface Principal { name: string; role: Role }

interface TokenEntry extends Principal { token: string; session: string }

export interface AccessPolicy {
  /** Empty = no token required: everyone is a local admin (single-user mode). */
  tokens: TokenEntry[];
  /** Hostnames (no port) accepted in the Host header. '*' disables the check. */
  allowedHosts: string[];
}

export const SESSION_COOKIE = 'tf_cp_session';
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];
export const LOCAL_ADMIN: Principal = { name: 'local', role: 'admin' };

const isRole = (r: string): r is Role => r === 'viewer' || r === 'runner' || r === 'admin';

/**
 * Tokens come from:
 *   TF_API_TOKEN     → admin (kept for backwards compatibility)
 *   TF_RUNNER_TOKEN  → runner
 *   TF_VIEWER_TOKEN  → viewer
 *   TF_ACCESS_TOKENS → named users, "name:role:token" comma-separated, e.g.
 *                      "alice:admin:tok1,bob:runner:tok2,ci:runner:tok3,pm:viewer:tok4"
 * Names show up in the audit log, on runs ("started by") and in PRs/Slack ("raised by").
 */
export function policyFromEnv(env: NodeJS.ProcessEnv = process.env): AccessPolicy {
  const extra = (env.TF_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  const list: (Principal & { token: string })[] = [];
  const add = (name: string, role: Role, token: string | undefined) => {
    const t = (token ?? '').trim();
    if (!t) return;
    if (t.length < 12) throw new Error(`Access token for "${name}" is too short (min 12 characters)`);
    if (list.some((x) => x.token === t)) throw new Error(`Access token for "${name}" is reused by another user`);
    list.push({ name, role, token: t });
  };
  add('admin', 'admin', env.TF_API_TOKEN);
  add('runner', 'runner', env.TF_RUNNER_TOKEN);
  add('viewer', 'viewer', env.TF_VIEWER_TOKEN);
  for (const entry of (env.TF_ACCESS_TOKENS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [name, role, ...rest] = entry.split(':');
    const token = rest.join(':');
    if (!name || !/^[\w.@-]{1,40}$/.test(name) || !isRole(role ?? '') || !token) {
      throw new Error(`TF_ACCESS_TOKENS entry "${name ?? ''}:…" must be name:viewer|runner|admin:token`);
    }
    add(name, role as Role, token);
  }
  return {
    tokens: list.map((p) => ({ ...p, session: sessionValue(p.token) })),
    allowedHosts: [...LOCAL_HOSTS, ...extra],
  };
}

export const authRequired = (policy: AccessPolicy) => policy.tokens.length > 0;

/** "Example.com:4000" → "example.com"; "[::1]:4000" → "[::1]". */
export function hostname(hostHeader: string | undefined): string {
  if (!hostHeader) return '';
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

export function hostAllowed(hostHeader: string | undefined, policy: AccessPolicy): boolean {
  if (policy.allowedHosts.includes('*')) return true;
  return policy.allowedHosts.includes(hostname(hostHeader));
}

/**
 * Browsers always send Origin on cross-origin requests and WebSocket upgrades. A request is
 * same-origin when Origin's host:port equals the Host header. No Origin (curl, MCP, CI) is fine:
 * those clients are not a browser being abused by another site.
 */
export function originAllowed(origin: string | undefined, hostHeader: string | undefined): boolean {
  if (!origin) return true;
  if (origin === 'null') return false;
  try {
    return new URL(origin).host.toLowerCase() === String(hostHeader ?? '').toLowerCase();
  } catch {
    return false;
  }
}

export function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** Session cookie value: HMAC of the token, so the raw token never sits in the cookie jar. */
export function sessionValue(token: string): string {
  return crypto.createHmac('sha256', token).update('testforge-session-v1').digest('base64url');
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* malformed */ }
    }
  }
  return out;
}

/** Finds the principal for a raw token (login form / Bearer). */
export function principalForToken(token: string, policy: AccessPolicy): Principal | null {
  let found: TokenEntry | null = null;
  for (const t of policy.tokens) if (safeEqual(token, t.token)) found = t; // no early exit: constant work
  return found ? { name: found.name, role: found.role } : null;
}

/** Who is making this request: Bearer token, then UI session cookie. Local admin when no tokens exist. */
export function identify(req: Pick<IncomingMessage, 'headers'>, policy: AccessPolicy): Principal | null {
  if (!authRequired(policy)) return LOCAL_ADMIN;
  const auth = req.headers.authorization ?? '';
  if (auth.startsWith('Bearer ')) return principalForToken(auth.slice(7).trim(), policy);
  const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!cookie) return null;
  let found: TokenEntry | null = null;
  for (const t of policy.tokens) if (safeEqual(cookie, t.session)) found = t;
  return found ? { name: found.name, role: found.role } : null;
}

/** Kept for callers that only need yes/no. */
export const authenticated = (req: Pick<IncomingMessage, 'headers'>, policy: AccessPolicy) => identify(req, policy) !== null;

export const can = (p: Principal | null, perm: Permission) => !!p && ROLE_PERMISSIONS[p.role].includes(perm);

// ── Route → permission map ───────────────────────────────────────────
// Reads are `view` unless listed; writes are `admin` unless listed (deny by default).
const READ_RULES: [RegExp, Permission][] = [
  [/^\/api\/secrets(\/|$)/, 'admin'],
  [/^\/api\/audit(\/|$)/, 'admin'],
  [/^\/api\/notifications(\/|$)/, 'admin'],
];
const WRITE_RULES: [string, RegExp, Permission][] = [
  ['POST', /^\/api\/runs\/start$/, 'run'],
  ['POST', /^\/api\/runs\/[\w-]+\/abort$/, 'run'],
  ['POST', /^\/api\/runs\/[\w-]+\/retest$/, 'run'],
  ['POST', /^\/api\/explore$/, 'run'],
  ['POST', /^\/api\/devices\/lab\/refresh$/, 'run'],
  ['POST', /^\/api\/apps(\/upload)?$/, 'run'],
  ['POST', /^\/api\/runs\/[\w-]+\/findings\/[\w-]+\/file$/, 'run'],
  ['POST', /^\/api\/trackers\/(jira|github-issues)\/import$/, 'run'],
  ['POST', /^\/api\/runs\/[\w-]+\/tests\/[^/]+\/flag$/, 'run'],
  ['POST', /^\/api\/workitems\/[^/]+\/run$/, 'run'],
  ['POST', /^\/api\/workitems\/branch$/, 'run'],
  ['POST', /^\/api\/workitems\/[^/]+\/pr$/, 'run'],
  ['POST', /^\/api\/environments\/[^/]+\/auth\/refresh$/, 'run'],
  ['POST', /^\/api\/environments\/[^/]+\/probe$/, 'run'],
  ['POST', /^\/api\/generated$/, 'run'],
  ['POST', /^\/api\/generated\/validate$/, 'run'],
  ['POST', /^\/api\/catalog\/refresh$/, 'run'],
  // QA agents: runners create, edit, schedule, run and delete them.
  // AI providers: generating a spec is a runner action; configuring/testing providers stays admin.
  ['POST', /^\/api\/ai\/generate$/, 'run'],
  ['POST', /^\/api\/agents$/, 'run'],
  ['PATCH', /^\/api\/agents\/agt_[a-f0-9]+$/, 'run'],
  ['DELETE', /^\/api\/agents\/agt_[a-f0-9]+$/, 'run'],
  ['POST', /^\/api\/agents\/agt_[a-f0-9]+\/(run|abort)$/, 'run'],
];

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function requiredPermission(method: string, path: string): Permission {
  const m = method.toUpperCase();
  if (SAFE_METHODS.has(m)) return READ_RULES.find(([re]) => re.test(path))?.[1] ?? 'view';
  return WRITE_RULES.find(([wm, re]) => wm === m && re.test(path))?.[2] ?? 'admin';
}

const PERMISSION_ROLE: Record<Permission, Role> = { view: 'viewer', run: 'runner', admin: 'admin' };

export type Verdict =
  | { ok: true; principal: Principal | null }
  | { ok: false; status: number; error: string };

/**
 * Single decision point used by the HTTP middleware and the WebSocket upgrade.
 * `path` is the URL path; `isUpgrade` marks WebSocket handshakes (always origin-checked).
 */
export function checkRequest(
  req: { method?: string; path: string; headers: IncomingMessage['headers'] },
  policy: AccessPolicy,
  isUpgrade = false,
): Verdict {
  if (!hostAllowed(req.headers.host, policy)) {
    return { ok: false, status: 421, error: 'Host not allowed. Add it to TF_ALLOWED_HOSTS.' };
  }
  const method = (req.method ?? 'GET').toUpperCase();
  if ((!SAFE_METHODS.has(method) || isUpgrade) && !originAllowed(req.headers.origin as string | undefined, req.headers.host)) {
    return { ok: false, status: 403, error: 'Cross-origin request blocked' };
  }
  const principal = identify(req, policy);
  // Public: the screens/bridge (they show the login prompt), auth endpoints, health, and the
  // CI trigger hook (which has its own TF_TRIGGER_TOKEN).
  const p = req.path;
  const isPublic = p === '/' || /^\/[a-z-]+\/[A-Za-z]+\.html$/.test(p) || p.startsWith('/app/')
    || p === '/api/auth/login' || p === '/api/auth/logout' || p === '/api/auth/status'
    || p === '/api/health' || p === '/api/hooks/trigger';
  if (isPublic) return { ok: true, principal };
  if (!principal) return { ok: false, status: 401, error: 'Authentication required' };
  // Non-API paths (artifacts, baselines, trace viewer, WebSocket) are reads.
  const perm = p.startsWith('/api/') ? requiredPermission(method, p) : 'view';
  if (!can(principal, perm)) {
    return { ok: false, status: 403, error: `Your role (${principal.role}) cannot do this; it needs the ${PERMISSION_ROLE[perm]} role.` };
  }
  return { ok: true, principal };
}
