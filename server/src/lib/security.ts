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

export interface Principal { name: string; role: Role; /** user-account id; absent for env tokens */ id?: string }

export interface TokenEntry extends Principal { token: string; /** sha256 of the token: links sessions to it without storing it */ fp: string }

export interface AccessPolicy {
  /** Empty = no token required: everyone is a local admin (single-user mode). */
  tokens: TokenEntry[];
  /** Hostnames (no port) accepted in the Host header. '*' disables the check. */
  allowedHosts: string[];
  /** UI sign-in sessions (random ids, server-side, revocable). */
  sessions: SessionStore;
  /** User accounts (services/users). When present and enabled, sign-in is always required. */
  accounts?: AccountProvider;
}

export interface AccountProvider {
  enabled: boolean;
  credentials(): TokenEntry[];
  principalForApiToken(raw: string): Principal | null;
}

// ── UI sessions ──────────────────────────────────────────────────────
// The cookie holds a random id; the server keeps only its SHA-256, the token's fingerprint and
// timestamps. Sign-out deletes the session; it also ends after SESSION_IDLE_MS without use,
// after SESSION_TTL_MS in total, or as soon as the token that created it is removed.
export const SESSION_TTL_MS = 7 * 86_400_000;
export const SESSION_IDLE_MS = 24 * 3_600_000;
const MAX_SESSIONS = 2000;
const TOUCH_PERSIST_MS = 5 * 60_000; // lastSeen is written back at most this often

export interface SessionRecord { idHash: string; fp: string; created: number; lastSeen: number; /** Total lifetime when shorter than SESSION_TTL_MS (single sign-on). */ ttl?: number }

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const tokenFingerprint = (token: string) => sha256(`testforge-token:${token}`);

export class SessionStore {
  private map = new Map<string, SessionRecord>();
  private persisted = new Map<string, number>(); // idHash → lastSeen as last written

  constructor(initial: unknown = [], private persist?: (records: SessionRecord[]) => void, private now: () => number = Date.now) {
    for (const r of Array.isArray(initial) ? initial : []) {
      if (r && typeof r.idHash === 'string' && /^[a-f0-9]{64}$/.test(r.idHash) && typeof r.fp === 'string'
        && Number.isFinite(r.created) && Number.isFinite(r.lastSeen)) {
        this.map.set(r.idHash, { idHash: r.idHash, fp: r.fp, created: r.created, lastSeen: r.lastSeen, ...(Number.isFinite(r.ttl) && r.ttl > 0 ? { ttl: r.ttl } : {}) });
        this.persisted.set(r.idHash, r.lastSeen);
      }
    }
    this.prune();
  }

  get size() { return this.map.size; }

  /** Starts a session for a token; returns the cookie value (shown to nobody else, stored only hashed). */
  create(token: Pick<TokenEntry, 'fp'>, ttlMs?: number): string {
    this.prune();
    const id = crypto.randomBytes(32).toString('base64url');
    const t = this.now();
    this.map.set(sha256(id), { idHash: sha256(id), fp: token.fp, created: t, lastSeen: t, ...(ttlMs && ttlMs < SESSION_TTL_MS ? { ttl: ttlMs } : {}) });
    while (this.map.size > MAX_SESSIONS) this.map.delete(this.map.keys().next().value!); // oldest first
    this.save();
    return id;
  }

  /** The current principal for a cookie value, or null when unknown, expired, idle or its token is gone. */
  resolve(id: string, tokens: TokenEntry[]): Principal | null {
    if (!id || id.length > 200) return null;
    const key = sha256(id);
    const rec = this.map.get(key);
    if (!rec) return null;
    const t = this.now();
    const token = tokens.find((x) => x.fp === rec.fp);
    if (!token || this.expired(rec, t)) { this.map.delete(key); this.save(); return null; }
    rec.lastSeen = t;
    if (t - (this.persisted.get(key) ?? 0) > TOUCH_PERSIST_MS) this.save();
    return { name: token.name, role: token.role, ...(token.id ? { id: token.id } : {}) };
  }

  /** Sign-out: the cookie value stops working everywhere at once. */
  revoke(id: string | undefined): boolean {
    if (!id) return false;
    const ok = this.map.delete(sha256(id));
    if (ok) this.save();
    return ok;
  }

  private expired(r: SessionRecord, t: number) { return t - r.created > (r.ttl ?? SESSION_TTL_MS) || t - r.lastSeen > SESSION_IDLE_MS; }

  private prune() {
    const t = this.now();
    for (const [k, r] of this.map) if (this.expired(r, t)) this.map.delete(k);
  }

  private save() {
    this.persisted = new Map([...this.map.values()].map((r) => [r.idHash, r.lastSeen]));
    this.persist?.([...this.map.values()]);
  }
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
export function policyFromEnv(env: NodeJS.ProcessEnv = process.env, sessions: SessionStore = new SessionStore()): AccessPolicy {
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
    tokens: list.map((p) => ({ ...p, fp: tokenFingerprint(p.token) })),
    allowedHosts: [...LOCAL_HOSTS, ...extra],
    sessions,
  };
}

export const authRequired = (policy: AccessPolicy) => policy.tokens.length > 0 || !!policy.accounts?.enabled;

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

/** The token entry for a raw token (login form / Bearer). */
export function tokenEntryFor(token: string, policy: AccessPolicy): TokenEntry | null {
  let found: TokenEntry | null = null;
  for (const t of policy.tokens) if (safeEqual(token, t.token)) found = t; // no early exit: constant work
  return found;
}

/** Finds the principal for a raw token (login form / Bearer). */
export function principalForToken(token: string, policy: AccessPolicy): Principal | null {
  const found = tokenEntryFor(token, policy);
  return found ? { name: found.name, role: found.role } : null;
}

/** Who is making this request: Bearer token, then UI session cookie. Local admin when no tokens exist. */
export function identify(req: Pick<IncomingMessage, 'headers'>, policy: AccessPolicy): Principal | null {
  if (!authRequired(policy)) return LOCAL_ADMIN;
  const auth = req.headers.authorization ?? '';
  if (auth.startsWith('Bearer ')) {
    const raw = auth.slice(7).trim();
    return principalForToken(raw, policy) ?? policy.accounts?.principalForApiToken(raw) ?? null;
  }
  const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!cookie) return null;
  return policy.sessions.resolve(cookie, policy.accounts ? [...policy.tokens, ...policy.accounts.credentials()] : policy.tokens);
}

/** Kept for callers that only need yes/no. */
export const authenticated = (req: Pick<IncomingMessage, 'headers'>, policy: AccessPolicy) => identify(req, policy) !== null;

export const can = (p: Principal | null, perm: Permission) => !!p && ROLE_PERMISSIONS[p.role].includes(perm);

// ── Route → permission map ───────────────────────────────────────────
// Reads are `view` unless listed; writes are `admin` unless listed (deny by default).
const READ_RULES: [RegExp, Permission][] = [
  [/^\/api\/secrets(\/|$)/, 'admin'],
  [/^\/api\/audit(\/|$)/, 'admin'],
  [/^\/api\/users(\/|$)/, 'admin'],
  [/^\/api\/admin(\/|$)/, 'admin'],
  [/^\/api\/sso(\/|$)/, 'admin'],
  [/^\/api\/selftest(\/|$)/, 'admin'],
];
const WRITE_RULES: [string, RegExp, Permission][] = [
  // Project BDD assets + Test validator: QA engineers.
  ['PUT', /^\/api\/projects\/[\w-]+\/bdd\/features$/, 'run'],
  ['DELETE', /^\/api\/projects\/[\w-]+\/bdd\/file$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/bdd\/(steps|validate|validate-all)$/, 'run'],
  // Test case repository + AI generation: QA engineers.
  ['POST', /^\/api\/projects\/[\w-]+\/testcases(\/(bulk|generate|from-plan|import-feature|sync|preview-validate))?$/, 'run'],
  ['PATCH', /^\/api\/projects\/[\w-]+\/testcases\/[\w-]+$/, 'run'],
  // Project execution, manual runs and delivery: QA engineers.
  ['POST', /^\/api\/projects\/[\w-]+\/runs$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/manual-runs(\/mr_[a-f0-9]+\/close)?$/, 'run'],
  ['PUT', /^\/api\/projects\/[\w-]+\/manual-runs\/mr_[a-f0-9]+\/results\/[\w-]+$/, 'run'],
  ['DELETE', /^\/api\/projects\/[\w-]+\/manual-runs\/mr_[a-f0-9]+$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/delivery\/pr$/, 'run'],
  // Defects, self-healing, ticket sign-off, quarantine: QA engineers.
  ['POST', /^\/api\/projects\/[\w-]+\/defects(\/draft|\/[\w-]+\/(file|sync|verify))?$/, 'run'],
  ['PATCH', /^\/api\/projects\/[\w-]+\/defects\/[\w-]+$/, 'run'],
  ['DELETE', /^\/api\/projects\/[\w-]+\/defects\/[\w-]+$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/healing\/(analyse|heal-\d+\/(apply|reject|revert))$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/tickets\/[\w-]+\/(sync|transition)$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/testcases\/[\w-]+\/quarantine$/, 'run'],
  // Backlog import: QA engineers. The assistant only answers (its actions call the normal endpoints): any signed-in user.
  ['POST', /^\/api\/projects\/[\w-]+\/backlog\/import$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/explore$/, 'run'],
  // CI pipelines start runs / agents for a commit: QA engineer (runner) tokens.
  ['POST', /^\/api\/projects\/[\w-]+\/ci\/runs$/, 'run'],
  // Performance tests: a JMeter plan can carry Groovy, like step definitions, so the same role as editing steps.
  ['POST', /^\/api\/projects\/[\w-]+\/perf\/tests$/, 'run'],
  ['PUT', /^\/api\/projects\/[\w-]+\/perf\/tests\/[\w-]+$/, 'run'],
  ['DELETE', /^\/api\/projects\/[\w-]+\/perf\/tests\/[\w-]+$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/perf\/tests\/[\w-]+\/run$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/perf\/runs\/[\w-]+\/abort$/, 'run'],
  // Security scans and Postman collections (Newman runs collection scripts): QA engineers.
  ['POST', /^\/api\/projects\/[\w-]+\/security\/scans(\/[\w-]+\/(abort|alerts\/[\w-]+\/defect))?$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/collections(\/[\w-]+\/run|\/runs\/[\w-]+\/(abort|requests\/\d+\/defect))?$/, 'run'],
  ['PUT', /^\/api\/projects\/[\w-]+\/collections\/[\w-]+$/, 'run'],
  ['DELETE', /^\/api\/projects\/[\w-]+\/collections\/[\w-]+$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/assistant$/, 'view'],
  // Project QA agents: QA engineers create, edit, schedule, run and delete them.
  ['POST', /^\/api\/projects\/[\w-]+\/agents(\/agt_[a-f0-9]+\/(run|abort))?$/, 'run'],
  ['PATCH', /^\/api\/projects\/[\w-]+\/agents\/agt_[a-f0-9]+$/, 'run'],
  ['DELETE', /^\/api\/projects\/[\w-]+\/agents\/agt_[a-f0-9]+$/, 'run'],
  // Own account: any signed-in user.
  ['POST', /^\/api\/auth\/password$/, 'view'],
  ['POST', /^\/api\/me\/tokens$/, 'view'],
  // Releases, test cycles (not sign-off / reopen: admins) and test data: QA engineers.
  ['POST', /^\/api\/projects\/[\w-]+\/(releases|cycles|testdata)$/, 'run'],
  ['PATCH', /^\/api\/projects\/[\w-]+\/(releases|cycles)\/[\w-]+$/, 'run'],
  ['DELETE', /^\/api\/projects\/[\w-]+\/(cycles|testdata)\/[\w-]+$/, 'run'],
  ['PUT', /^\/api\/projects\/[\w-]+\/testdata\/[\w-]+$/, 'run'],
  ['PUT', /^\/api\/projects\/[\w-]+\/cycles\/[\w-]+\/results\/[\w-]+$/, 'run'],
  ['POST', /^\/api\/projects\/[\w-]+\/cycles\/[\w-]+\/(run|attach-run)$/, 'run'],
  // Own inbox and notification preferences: everyone signed in.
  ['POST', /^\/api\/notifications\/read$/, 'view'],
  ['PUT', /^\/api\/notifications\/prefs$/, 'view'],
  ['DELETE', /^\/api\/me\/tokens\/tok_[a-f0-9]+$/, 'view'],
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
  // Test plans from PRD/FRD/BRD: runners generate and delete; everyone can read and export.
  ['POST', /^\/api\/testplans\/(upload|text)$/, 'run'],
  ['DELETE', /^\/api\/testplans\/tp_[a-f0-9]{10}$/, 'run'],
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
  // Public: the app shell and its static files (they show the sign-in page), auth endpoints, health, and the
  // CI trigger hook (which has its own TF_TRIGGER_TOKEN).
  const p = req.path;
  const isPublic = p === '/'
    || p.startsWith('/css/') || p.startsWith('/js/') || p.startsWith('/vendor/')
    || p === '/api/auth/login' || p === '/api/auth/logout' || p === '/api/auth/status' || p === '/api/auth/setup'
    || (method === 'GET' && /^\/api\/auth\/sso(\/[a-z][a-z0-9-]{1,31}\/(start|callback))?$/.test(p))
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
