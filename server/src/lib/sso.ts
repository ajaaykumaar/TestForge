/**
 * Single sign-on (OpenID Connect): pure parts. Provider settings, issuer presets, who may sign in and with
 * which role. No I/O.
 */
import type { Role } from './security';

export const SSO_KINDS = ['google', 'entra', 'okta', 'oidc'] as const;
export type SsoKind = (typeof SSO_KINDS)[number];
export const KIND_LABEL: Record<SsoKind, string> = { google: 'Google', entra: 'Microsoft Entra ID', okta: 'Okta', oidc: 'OpenID Connect' };

export interface RoleRule { claim: string; value: string; role: Role }
export interface SsoProvider {
  id: string; name: string; kind: SsoKind; enabled: boolean;
  /** google: none; entra: tenant id (GUID); okta: org domain (+ authServer); oidc: issuer URL. */
  tenant?: string; domain?: string; authServer?: string; issuer?: string;
  clientId: string;
  /** Encrypted at rest; never returned by the API. */
  clientSecret?: string;
  scopes: string[];
  /** Email domains allowed to sign in (empty = any). Needs a verified email. */
  allowedDomains: string[];
  /** Create an account on first sign-in (otherwise only existing users, matched by verified email or a previous SSO sign-in). */
  autoCreate: boolean;
  /** Role when no rule matches: 'none' refuses sign-in unless a rule matches. */
  defaultRole: Role | 'none';
  rules: RoleRule[];
  /** 'always': the mapped role is applied at every sign-in; 'create': only when the account is created. */
  syncRole: 'always' | 'create';
  /** Projects of accounts it creates (['*'] = all). */
  defaultProjects: string[];
  /** Treat the provider's email as verified even without email_verified (single-tenant Entra apps only). */
  trustEmail: boolean;
  /** How long a sign-in through this provider lasts before the provider is asked again (hours, 1–168). */
  sessionHours: number;
  /** Personal API tokens of its users pause after this many days without a sign-in through it (0 = never). */
  tokenDays: number;
  createdAt: string; updatedAt: string;
}

export const SSO_SESSION_HOURS = 12;
export const SSO_TOKEN_DAYS = 30;

const intIn = (v: unknown, min: number, max: number, def: number, what: string) => {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${what} must be a whole number from ${min} to ${max}`);
  return n;
};

/**
 * Why a single-sign-on user's API tokens are paused, or null. An SSO sign-in is the only proof that the provider still
 * accepts someone, so tokens of people who must use SSO stop working when that proof is older than the provider's
 * tokenDays: someone who left the organization loses API access too, not only the browser.
 * People who may still sign in with a password are not affected (the password is their proof).
 */
export function apiTokensPaused(
  u: { sso?: { provider: string; linkedAt: string; lastLoginAt?: string }[]; passwordless?: boolean; role: Role },
  providers: Pick<SsoProvider, 'id' | 'name' | 'tokenDays'>[], passwordAllowed: boolean, now = Date.now(),
): string | null {
  if (!u.passwordless && passwordAllowed) return null;
  const links = (u.sso ?? []).map((l) => ({ l, p: providers.find((x) => x.id === l.provider) })).filter((x) => x.p);
  if (!links.length) return null;
  const latest = links.map(({ l, p }) => ({ at: Date.parse(l.lastLoginAt ?? l.linkedAt), p: p! })).sort((a, b) => b.at - a.at)[0];
  const days = latest.p.tokenDays;
  if (!days || !(now - latest.at > days * 86_400_000)) return null;
  return `API tokens are paused: no sign-in with ${latest.p.name} for more than ${days} days. Sign in with it once to resume them.`;
}

const ROLES: Role[] = ['viewer', 'runner', 'admin'];
const RANK: Record<Role, number> = { viewer: 0, runner: 1, admin: 2 };
const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i;

const str = (v: unknown, max = 300) => String(v ?? '').trim().slice(0, max);
const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? '').split(/[\s,]+/)).map((x) => String(x).trim()).filter(Boolean);

/** Issuer URL for a provider's settings. */
export function issuerOf(p: Pick<SsoProvider, 'kind' | 'tenant' | 'domain' | 'authServer' | 'issuer'>): string {
  switch (p.kind) {
    case 'google': return 'https://accounts.google.com';
    case 'entra': return `https://login.microsoftonline.com/${encodeURIComponent(p.tenant ?? '')}/v2.0`;
    case 'okta': return `https://${p.domain}${p.authServer ? `/oauth2/${encodeURIComponent(p.authServer)}` : ''}`;
    default: return (p.issuer ?? '').replace(/\/+$/, '');
  }
}

/** Plain http is accepted only for an issuer on this machine (a local test identity provider). */
export function isLocalHttp(url: string) {
  try { const u = new URL(url); return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname); } catch { return false; }
}

export function normaliseProvider(input: Record<string, unknown>, prev?: SsoProvider, knownProjects?: (id: string) => boolean): Omit<SsoProvider, 'clientSecret' | 'createdAt' | 'updatedAt'> {
  const pick = <K extends keyof SsoProvider>(k: K) => (input[k] !== undefined ? input[k] : prev?.[k]);
  const kind = str(pick('kind') ?? 'oidc') as SsoKind;
  if (!SSO_KINDS.includes(kind)) throw new Error(`kind must be one of ${SSO_KINDS.join(', ')}`);
  const id = str(pick('id') ?? kind).toLowerCase();
  if (!ID_RE.test(id)) throw new Error('Id: 2–32 lower-case letters, digits and dashes, starting with a letter (used in the redirect URI)');
  const name = str(pick('name') ?? KIND_LABEL[kind], 60) || KIND_LABEL[kind];
  const clientId = str(pick('clientId'), 300);
  if (!clientId) throw new Error('Client id is required');
  const out: Omit<SsoProvider, 'clientSecret' | 'createdAt' | 'updatedAt'> = {
    id, name, kind, enabled: !!pick('enabled'), clientId,
    scopes: [...new Set(['openid', ...list(pick('scopes') ?? ['openid', 'email', 'profile'])])].slice(0, 20),
    allowedDomains: list(pick('allowedDomains')).map((d) => d.toLowerCase().replace(/^@/, '')),
    autoCreate: !!pick('autoCreate'),
    defaultRole: (['none', ...ROLES] as string[]).includes(String(pick('defaultRole') ?? 'viewer')) ? (pick('defaultRole') ?? 'viewer') as Role | 'none' : 'viewer',
    rules: [],
    syncRole: pick('syncRole') === 'always' ? 'always' : 'create',
    defaultProjects: list(pick('defaultProjects') ?? ['*']),
    trustEmail: !!pick('trustEmail'),
    sessionHours: intIn(pick('sessionHours'), 1, 168, SSO_SESSION_HOURS, 'Session length (hours)'),
    tokenDays: intIn(pick('tokenDays'), 0, 365, SSO_TOKEN_DAYS, 'API token pause (days)'),
  };
  for (const d of out.allowedDomains) if (!DOMAIN_RE.test(d)) throw new Error(`"${d}" is not a domain`);
  if (!out.defaultProjects.length) out.defaultProjects = ['*'];
  if (knownProjects) for (const p of out.defaultProjects) if (p !== '*' && !knownProjects(p)) throw new Error(`Unknown project "${p}"`);
  const rawRules = (pick('rules') ?? []) as unknown[];
  if (!Array.isArray(rawRules)) throw new Error('rules must be a list');
  for (const r of rawRules.slice(0, 50)) {
    const x = (r ?? {}) as Record<string, unknown>;
    const claim = str(x.claim, 80); const value = str(x.value, 200); const role = str(x.role) as Role;
    if (!claim || !value) continue;
    if (!/^[\w.:/-]+$/.test(claim)) throw new Error(`Claim "${claim}": letters, digits and . : / _ -`);
    if (!ROLES.includes(role)) throw new Error(`Rule for ${claim}=${value}: role must be viewer, runner or admin`);
    out.rules.push({ claim, value, role });
  }
  if (kind === 'entra') {
    out.tenant = str(pick('tenant'), 100);
    if (!out.tenant) throw new Error('Tenant id is required for Microsoft Entra ID');
    if (['common', 'organizations', 'consumers'].includes(out.tenant.toLowerCase())) throw new Error('Use your tenant id: multi-tenant endpoints would let any organization sign in');
    // The discovery document names the tenant by id, so a domain would fail issuer validation.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(out.tenant)) throw new Error('Tenant: the directory (tenant) id, a GUID from the Entra overview page');
  } else if (kind === 'okta') {
    out.domain = str(pick('domain'), 200).replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
    if (!DOMAIN_RE.test(out.domain)) throw new Error('Okta domain, e.g. acme.okta.com');
    out.authServer = str(pick('authServer'), 60);
    if (out.authServer && !/^[\w-]+$/.test(out.authServer)) throw new Error('Authorization server id: letters, digits, - and _ (e.g. default)');
  } else if (kind === 'oidc') {
    out.issuer = str(pick('issuer'), 300).replace(/\/+$/, '');
    let u: URL;
    try { u = new URL(out.issuer); } catch { throw new Error('Issuer must be a URL'); }
    if (u.protocol !== 'https:' && !isLocalHttp(out.issuer)) throw new Error('Issuer must use https');
  }
  return out;
}

/** Values of a claim (dotted paths allowed, e.g. realm_access.roles); strings and string arrays. */
export function claimValues(claims: Record<string, unknown>, claim: string): string[] {
  const v = claim.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), claims);
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string' || typeof x === 'number').map(String);
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return [String(v)];
  return [];
}

const globMatch = (pattern: string, value: string) => {
  const re = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
  return re.test(value);
};

/** Role for these claims: the highest role of the matching rules, else the default ('none' = not allowed). */
export function mapRole(p: Pick<SsoProvider, 'rules' | 'defaultRole'>, claims: Record<string, unknown>): { role: Role | 'none'; matched: RoleRule[] } {
  const matched = p.rules.filter((r) => claimValues(claims, r.claim).some((v) => globMatch(r.value, v)));
  if (!matched.length) return { role: p.defaultRole, matched };
  return { role: matched.reduce<Role>((best, r) => (RANK[r.role] > RANK[best] ? r.role : best), 'viewer'), matched };
}

/** Verified email of the identity, or '' (unverified emails are not trusted for matching or domain checks). */
export function verifiedEmail(p: Pick<SsoProvider, 'trustEmail' | 'kind'>, claims: Record<string, unknown>): string {
  const email = String(claims.email ?? (p.kind === 'entra' && p.trustEmail ? claims.preferred_username ?? '' : '')).trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return '';
  const verified = claims.email_verified === true || claims.email_verified === 'true' || p.trustEmail;
  return verified ? email : '';
}

/** Is this identity's domain allowed? Google Workspace sends `hd`, which must match too when present. */
export function domainAllowed(p: Pick<SsoProvider, 'allowedDomains' | 'kind'>, email: string, claims: Record<string, unknown>): boolean {
  if (!p.allowedDomains.length) return true;
  const d = email.split('@')[1] ?? '';
  if (!d || !p.allowedDomains.includes(d)) return false;
  if (p.kind === 'google' && claims.hd !== undefined && !p.allowedDomains.includes(String(claims.hd).toLowerCase())) return false;
  return true;
}

/** A safe place to return to after sign-in: the workspace root or one of its hash routes. */
export function safeNext(v: unknown): string {
  const s = String(v ?? '');
  return /^\/(#\/[\w\-/?=&.%]*)?$/.test(s) && s.length <= 300 ? s : '/';
}
