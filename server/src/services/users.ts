/**
 * User accounts: Admin / QA engineer (role id "runner") / Viewer.
 * Passwords: scrypt (N=2^15) with per-user salt. Sessions are bound to a per-user fingerprint that changes
 * when the password changes or the user is disabled, so every open session ends at once.
 * Personal API tokens (for MCP, CI, scripts) are stored only as SHA-256.
 */
import crypto from 'node:crypto';
import { JsonStore } from '../lib/json-store';
import type { Principal, Role } from '../lib/security';

export interface ApiTokenRecord { id: string; name: string; hash: string; prefix: string; createdAt: string; lastUsedAt?: string }
export interface UserRecord {
  id: string;
  username: string;
  name: string;
  email: string;
  role: Role;
  pwd: string;
  pwdVersion: number;
  disabled: boolean;
  /** Project ids this user may open; ['*'] = all. Admins always see all. */
  projects: string[];
  /** Identities on the boards, used when assigning stories: Jira accountId, GitHub login. */
  tracker: { jira?: string; github?: string };
  createdAt: string;
  createdBy: string;
  lastLoginAt?: string;
  apiTokens: ApiTokenRecord[];
  /** Single sign-on identities (provider id + the provider's stable subject id). */
  sso?: { provider: string; sub: string; linkedAt: string; lastLoginAt?: string }[];
  /** Created by single sign-on: has no password of its own (a random one is stored). */
  passwordless?: boolean;
}
export type PublicUser = Omit<UserRecord, 'pwd' | 'pwdVersion' | 'apiTokens'> & { apiTokens: Omit<ApiTokenRecord, 'hash'>[]; apiTokensPaused?: string };

export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const ROLES: Role[] = ['admin', 'runner', 'viewer'];
export const MIN_PASSWORD = 10;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${salt.toString('base64')}$${key.toString('base64')}`;
}
export function verifyPassword(password: string, stored: string): boolean {
  const [alg, n, salt, key] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64');
  const got = crypto.scryptSync(password, Buffer.from(salt, 'base64'), want.length, { ...SCRYPT, N: Number(n) });
  return crypto.timingSafeEqual(want, got);
}
export function checkPasswordStrength(pw: unknown): string {
  const s = String(pw ?? '');
  if (s.length < MIN_PASSWORD) throw new Error(`Password must be at least ${MIN_PASSWORD} characters.`);
  if (s.length > 200) throw new Error('Password is too long.');
  if (/^(.)\1+$/.test(s) || /^(password|testforge|1234567890|qwertyuiop)/i.test(s)) throw new Error('Password is too easy to guess.');
  return s;
}
export function normaliseRole(r: unknown): Role {
  const v = String(r ?? '').toLowerCase();
  const role = (v === 'qa' ? 'runner' : v) as Role;
  if (!ROLES.includes(role)) throw new Error('Role must be admin, qa or viewer.');
  return role;
}

/** Session fingerprint: changes on password change / disable, which revokes all of the user's sessions. */
export const userFingerprint = (u: Pick<UserRecord, 'id' | 'pwdVersion'>) => sha256(`testforge-user:${u.id}:${u.pwdVersion}`);
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));

/** Set by the single-sign-on service: why a user's API tokens are paused, or null. */
let apiTokenGate: (u: UserRecord) => string | null = () => null;
export function setApiTokenGate(fn: (u: UserRecord) => string | null) { apiTokenGate = fn; }

export const publicUser = (u: UserRecord): PublicUser => {
  const { pwd: _p, pwdVersion: _v, apiTokens, ...rest } = u;
  const paused = apiTokens.length ? apiTokenGate(u) : null;
  return { ...rest, apiTokens: apiTokens.map(({ hash: _h, ...t }) => t), ...(paused ? { apiTokensPaused: paused } : {}) };
};

class Users {
  private store = new JsonStore<{ users: UserRecord[] }>('users.json', () => ({ users: [] }));
  private tokenIndex = new Map<string, string>(); // token hash → user id

  constructor() { this.reindex(); }
  private reindex() {
    this.tokenIndex = new Map(this.store.get().users.flatMap((u) => u.apiTokens.map((t) => [t.hash, u.id] as [string, string])));
  }

  count() { return this.store.get().users.length; }
  list(): PublicUser[] { return this.store.get().users.map(publicUser); }
  get(id: string) { return this.store.get().users.find((u) => u.id === id); }
  getPublic(id: string) { const u = this.get(id); if (!u) throw new Error('User not found'); return publicUser(u); }
  byLogin(login: string) {
    const l = login.trim().toLowerCase();
    return this.store.get().users.find((u) => u.username === l || (u.email && u.email.toLowerCase() === l));
  }

  /** Session-resolvable credentials (enabled users only). */
  credentials() {
    return this.store.get().users.filter((u) => !u.disabled).map((u) => ({ id: u.id, name: u.name, role: u.role, fp: userFingerprint(u), token: '' }));
  }

  create(input: Record<string, unknown>, actor: string): PublicUser {
    const username = String(input.username ?? '').trim().toLowerCase();
    if (!USERNAME_RE.test(username)) throw new Error('Username: 2–32 characters, lowercase letters, digits, dot, dash or underscore.');
    const email = String(input.email ?? '').trim();
    if (email && !EMAIL_RE.test(email)) throw new Error('Email address is not valid.');
    const name = String(input.name ?? '').trim().slice(0, 80) || username;
    const users = this.store.get().users;
    if (users.some((u) => u.username === username)) throw new Error(`Username "${username}" is taken.`);
    if (email && users.some((u) => u.email.toLowerCase() === email.toLowerCase())) throw new Error('That email is already used by another user.');
    const rec: UserRecord = {
      id: `usr_${crypto.randomBytes(6).toString('hex')}`, username, name, email,
      role: normaliseRole(input.role ?? 'viewer'),
      pwd: hashPassword(checkPasswordStrength(input.password)), pwdVersion: 1, disabled: false,
      projects: this.cleanProjects(input.projects), tracker: this.cleanTracker(input.tracker),
      createdAt: new Date().toISOString(), createdBy: actor, apiTokens: [],
    };
    this.store.update((d) => { d.users.push(rec); });
    return publicUser(rec);
  }

  update(id: string, input: Record<string, unknown>, actorId?: string): PublicUser {
    const u = this.get(id);
    if (!u) throw new Error('User not found');
    const next = { ...u };
    if (input.name !== undefined) next.name = String(input.name).trim().slice(0, 80) || u.username;
    if (input.email !== undefined) {
      const email = String(input.email).trim();
      if (email && !EMAIL_RE.test(email)) throw new Error('Email address is not valid.');
      if (email && this.store.get().users.some((x) => x.id !== id && x.email.toLowerCase() === email.toLowerCase())) throw new Error('That email is already used by another user.');
      next.email = email;
    }
    if (input.role !== undefined) next.role = normaliseRole(input.role);
    if (input.disabled !== undefined) next.disabled = !!input.disabled;
    if (input.projects !== undefined) next.projects = this.cleanProjects(input.projects);
    if (input.tracker !== undefined) next.tracker = this.cleanTracker(input.tracker);
    if (input.password) { next.pwd = hashPassword(checkPasswordStrength(input.password)); next.pwdVersion++; }
    if (id === actorId && (next.disabled || next.role !== 'admin') && u.role === 'admin') throw new Error('You cannot remove your own admin access or disable yourself.');
    this.guardLastAdmin(u, next);
    if (next.disabled && !u.disabled) next.pwdVersion++; // end sessions
    this.store.update((d) => { d.users = d.users.map((x) => (x.id === id ? next : x)); });
    this.reindex();
    return publicUser(next);
  }

  remove(id: string, actorId?: string) {
    const u = this.get(id);
    if (!u) throw new Error('User not found');
    if (id === actorId) throw new Error('You cannot delete your own account.');
    this.guardLastAdmin(u, { ...u, disabled: true });
    this.store.update((d) => { d.users = d.users.filter((x) => x.id !== id); });
    this.reindex();
  }

  private guardLastAdmin(before: UserRecord, after: UserRecord) {
    if (before.role !== 'admin' || before.disabled) return;
    if (after.role === 'admin' && !after.disabled) return;
    const others = this.store.get().users.filter((x) => x.id !== before.id && x.role === 'admin' && !x.disabled);
    if (!others.length) throw new Error('At least one enabled admin must remain.');
  }

  // ── Single sign-on ──────────────────────────────────────────────
  bySso(provider: string, sub: string) {
    return this.store.get().users.find((u) => u.sso?.some((x) => x.provider === provider && x.sub === sub));
  }
  byEmail(email: string) {
    const e = email.trim().toLowerCase();
    return e ? this.store.get().users.find((u) => u.email && u.email.toLowerCase() === e) : undefined;
  }
  /** Links an SSO identity to an account (one account per identity) and records the sign-in. */
  ssoSignedIn(id: string, provider: string, sub: string) {
    const now = new Date().toISOString();
    this.store.update((d) => {
      const u = d.users.find((x) => x.id === id);
      if (!u) throw new Error('User not found');
      if (d.users.some((x) => x.id !== id && x.sso?.some((l) => l.provider === provider && l.sub === sub))) throw new Error('This identity is linked to another account');
      u.sso ??= [];
      const l = u.sso.find((x) => x.provider === provider);
      if (l && l.sub !== sub) throw new Error('This account is linked to a different identity at this provider');
      if (l) l.lastLoginAt = now; else u.sso.push({ provider, sub, linkedAt: now, lastLoginAt: now });
      u.lastLoginAt = now;
    });
    return this.get(id)!;
  }
  unlinkSso(id: string, provider: string) {
    this.store.update((d) => { const u = d.users.find((x) => x.id === id); if (u?.sso) u.sso = u.sso.filter((l) => l.provider !== provider); });
  }
  /** Account for a first SSO sign-in: username from the email (made unique), random password. */
  createFromSso(input: { name: string; email: string; role: Role; projects: string[]; provider: string; sub: string }, actor: string) {
    const base = (input.email.split('@')[0] || input.name || 'user').toLowerCase().replace(/[^a-z0-9._-]+/g, '.').replace(/^[^a-z0-9]+/, '').slice(0, 28) || 'user';
    const taken = new Set(this.store.get().users.map((u) => u.username));
    let username = base.length >= 2 ? base : `${base}user`;
    for (let i = 2; taken.has(username); i++) username = `${base.slice(0, 28)}${i}`;
    const email = input.email && !this.byEmail(input.email) ? input.email : '';
    const u = this.create({ username, name: input.name || username, email, role: input.role, projects: input.projects, password: crypto.randomBytes(24).toString('base64url') }, actor);
    this.store.update((d) => { const x = d.users.find((y) => y.id === u.id); if (x) x.passwordless = true; });
    return this.ssoSignedIn(u.id, input.provider, input.sub);
  }

  /** Login; constant-ish time for unknown users. */
  authenticate(login: string, password: string): UserRecord | null {
    const u = this.byLogin(String(login ?? ''));
    const ok = verifyPassword(String(password ?? ''), u?.pwd ?? DUMMY_HASH);
    if (!u || !ok || u.disabled) return null;
    this.store.update((d) => { const x = d.users.find((y) => y.id === u.id); if (x) x.lastLoginAt = new Date().toISOString(); });
    return u;
  }

  changePassword(id: string, current: string, next: string) {
    const u = this.get(id);
    if (!u) throw new Error('User not found');
    if (!verifyPassword(String(current ?? ''), u.pwd)) throw new Error('Current password is wrong.');
    this.update(id, { password: next });
  }

  // ── Personal API tokens ─────────────────────────────────────────
  createToken(userId: string, name: string): { token: string; record: Omit<ApiTokenRecord, 'hash'> } {
    const u = this.get(userId);
    if (!u) throw new Error('User not found');
    if (u.apiTokens.length >= 10) throw new Error('A user can hold at most 10 API tokens; revoke one first.');
    const token = `tfp_${crypto.randomBytes(24).toString('base64url')}`;
    const rec: ApiTokenRecord = { id: `tok_${crypto.randomBytes(4).toString('hex')}`, name: String(name || 'API token').slice(0, 60), hash: sha256(token), prefix: token.slice(0, 8), createdAt: new Date().toISOString() };
    this.store.update((d) => { d.users.find((x) => x.id === userId)!.apiTokens.push(rec); });
    this.reindex();
    const { hash: _h, ...pub } = rec;
    return { token, record: pub };
  }
  revokeToken(userId: string, tokenId: string) {
    this.store.update((d) => { const u = d.users.find((x) => x.id === userId); if (u) u.apiTokens = u.apiTokens.filter((t) => t.id !== tokenId); });
    this.reindex();
  }
  principalForApiToken(raw: string): Principal | null {
    if (!raw.startsWith('tfp_')) return null;
    const h = sha256(raw);
    const id = this.tokenIndex.get(h);
    const u = id ? this.get(id) : undefined;
    if (!u || u.disabled || apiTokenGate(u)) return null;
    const t = u.apiTokens.find((x) => x.hash === h)!;
    if (!t.lastUsedAt || Date.now() - Date.parse(t.lastUsedAt) > 3_600_000) this.store.update(() => { t.lastUsedAt = new Date().toISOString(); });
    return { id: u.id, name: u.name, role: u.role };
  }

  /** May this principal open the project? Env-token principals (no id) and admins see everything. */
  canAccess(p: Principal | null, projectId: string): boolean {
    if (!p) return false;
    if (!p.id || p.role === 'admin') return true;
    const u = this.get(p.id);
    return !!u && !u.disabled && (u.projects.includes('*') || u.projects.includes(projectId));
  }

  private cleanProjects(v: unknown): string[] {
    const arr = Array.isArray(v) ? v.map(String) : v === undefined ? ['*'] : [];
    return arr.includes('*') ? ['*'] : [...new Set(arr.filter((x) => /^[\w-]{1,40}$/.test(x)))];
  }
  private cleanTracker(v: unknown): UserRecord['tracker'] {
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const out: UserRecord['tracker'] = {};
    const jira = String(o.jira ?? '').trim();
    const gh = String(o.github ?? '').trim().replace(/^@/, '');
    if (jira) { if (!/^[\w:-]{3,128}$/.test(jira)) throw new Error('Jira account id looks wrong.'); out.jira = jira; }
    if (gh) { if (!/^[a-zA-Z0-9-]{1,39}$/.test(gh)) throw new Error('GitHub login looks wrong.'); out.github = gh; }
    return out;
  }
}

export const users = new Users();
