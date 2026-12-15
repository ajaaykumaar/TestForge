/**
 * Single sign-on with OpenID Connect (Google, Microsoft Entra ID, Okta, any OIDC provider).
 *
 * Flow: /api/auth/sso/:id/start redirects to the provider with PKCE (S256), state and nonce; the provider
 * returns to /api/auth/sso/:id/callback, where the code is exchanged and the ID token is validated
 * (issuer, audience, expiry, nonce) by openid-client. The state is also bound to the browser by
 * a short-lived cookie, so a callback started elsewhere is refused. ID token signatures are checked against
 * the provider's JWKS as well.
 *
 * Who gets in, as what: allowed email domains (verified email only), role rules on claims (groups, roles,
 * email…), a default role ('none' = rules only), and whether accounts are created on first sign-in. An
 * identity is matched by its provider subject first, then by a verified email of an existing account.
 */
import * as oidc from 'openid-client';
import { decrypt, encrypt } from '../lib/crypto';
import { JsonStore } from '../lib/json-store';
import type { Role } from '../lib/security';
import { apiTokensPaused, domainAllowed, isLocalHttp, issuerOf, mapRole, normaliseProvider, safeNext, verifiedEmail, SSO_SESSION_HOURS, SSO_TOKEN_DAYS, type SsoProvider } from '../lib/sso';
import { projects } from './projects';
import { setApiTokenGate, users, type UserRecord } from './users';

interface Store { providers: SsoProvider[]; passwordLogin: 'all' | 'admins' }
const store = new JsonStore<Store>('sso.json', () => ({ providers: [], passwordLogin: 'all' }));
/** Providers saved before session and token limits existed get the defaults. */
const providers = (): SsoProvider[] => store.get().providers.map((p) => ({ ...p, sessionHours: p.sessionHours ?? SSO_SESSION_HOURS, tokenDays: p.tokenDays ?? SSO_TOKEN_DAYS }));

/** Public view: no secret, but whether one is set. */
const view = (p: SsoProvider) => { const { clientSecret, ...rest } = p; return { ...rest, hasSecret: !!clientSecret, issuer: issuerOf(p) }; };

const configs = new Map<string, { at: number; config: oidc.Configuration }>();
const CONFIG_TTL = 60 * 60_000;

async function configFor(p: SsoProvider): Promise<oidc.Configuration> {
  const hit = configs.get(p.id);
  if (hit && Date.now() - hit.at < CONFIG_TTL) return hit.config;
  const issuer = issuerOf(p);
  const secret = p.clientSecret ? decrypt(p.clientSecret) : undefined;
  const config = await oidc.discovery(new URL(issuer), p.clientId, secret, secret ? undefined : oidc.None(),
    { timeout: 10, ...(isLocalHttp(issuer) ? { execute: [oidc.allowInsecureRequests] } : {}) });
  // Also verify ID token signatures against the provider's keys (JWKS), not only the TLS channel to the token endpoint.
  oidc.enableNonRepudiationChecks(config);
  configs.set(p.id, { at: Date.now(), config });
  return config;
}

interface Pending { provider: string; verifier: string; nonce: string; next: string; at: number }
const pending = new Map<string, Pending>();
const PENDING_TTL = 10 * 60_000;
const prune = () => { const now = Date.now(); for (const [k, v] of pending) if (now - v.at > PENDING_TTL) pending.delete(k); while (pending.size > 2000) pending.delete(pending.keys().next().value!); };

export class SsoError extends Error {}

export const sso = {
  list: () => providers().map(view),
  settings: () => ({ passwordLogin: store.get().passwordLogin }),
  /** Login page: enabled providers only, names and ids. */
  publicList: () => ({
    providers: store.get().providers.filter((p) => p.enabled).map((p) => ({ id: p.id, name: p.name, kind: p.kind })),
    passwordLogin: store.get().passwordLogin,
  }),
  get(id: string) {
    const p = providers().find((x) => x.id === id);
    if (!p) throw new Error('Provider not found');
    return p;
  },
  upsert(input: Record<string, unknown>, existingId?: string) {
    const prev = existingId ? sso.get(existingId) : undefined;
    const n = normaliseProvider(existingId ? { ...input, id: existingId } : input, prev, (id) => projects.list().some((p) => p.id === id));
    const secretIn = input.clientSecret;
    // A new secret replaces the stored one; clearSecret removes it (public client with PKCE); otherwise it is kept.
    const clientSecret = typeof secretIn === 'string' && secretIn.trim() ? encrypt(secretIn.trim()) : input.clearSecret === true ? undefined : prev?.clientSecret;
    const now = new Date().toISOString();
    const rec: SsoProvider = { ...n, ...(clientSecret ? { clientSecret } : {}), createdAt: prev?.createdAt ?? now, updatedAt: now };
    store.update((d) => {
      if (!prev && d.providers.some((x) => x.id === rec.id)) throw new Error(`A provider with id "${rec.id}" already exists`);
      d.providers = prev ? d.providers.map((x) => (x.id === rec.id ? rec : x)) : [...d.providers, rec];
    });
    configs.delete(rec.id);
    return view(rec);
  },
  remove(id: string) {
    store.update((d) => { d.providers = d.providers.filter((x) => x.id !== id); });
    configs.delete(id);
  },
  setPasswordLogin(v: unknown) {
    const val = v === 'admins' ? 'admins' : 'all';
    if (val === 'admins' && !store.get().providers.some((p) => p.enabled)) throw new Error('Turn on a sign-on provider before limiting password sign-in to admins');
    store.update((d) => { d.passwordLogin = val; });
    return sso.settings();
  },
  /** Password sign-in allowed for this role? Admins keep it as a break-glass path. */
  passwordAllowed: (role: Role) => store.get().passwordLogin === 'all' || role === 'admin' || !store.get().providers.some((p) => p.enabled),

  /** Checks the provider's discovery document and returns what it says. */
  async test(id: string) {
    const p = sso.get(id);
    configs.delete(id);
    const c = await configFor(p);
    const m = c.serverMetadata();
    return { issuer: m.issuer, authorization: m.authorization_endpoint, token: m.token_endpoint, jwks: m.jwks_uri, userinfo: m.userinfo_endpoint, pkce: m.code_challenge_methods_supported?.includes('S256') ?? null };
  },

  /** Authorization URL for a sign-in; the returned state goes into the binding cookie. */
  async start(id: string, redirectUri: string, next?: unknown) {
    const p = sso.get(id);
    if (!p.enabled) throw new SsoError(`${p.name} sign-in is turned off`);
    const config = await configFor(p);
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    prune();
    pending.set(state, { provider: id, verifier, nonce, next: safeNext(next), at: Date.now() });
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri, scope: p.scopes.join(' '), state, nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
      ...(p.kind === 'google' && p.allowedDomains.length === 1 ? { hd: p.allowedDomains[0] } : {}),
      ...(p.kind === 'google' || p.kind === 'entra' ? { prompt: 'select_account' } : {}),
    });
    return { url: url.href, state };
  },

  /**
   * Finishes a sign-in: `callbackUrl` is the full URL the provider redirected to (with code and state),
   * `boundState` the state from the browser's cookie. Returns the account to start a session for.
   */
  async finish(id: string, callbackUrl: URL, boundState: string | undefined): Promise<{ user: UserRecord; next: string; created: boolean; email: string }> {
    const state = callbackUrl.searchParams.get('state') ?? '';
    const err = callbackUrl.searchParams.get('error');
    const pend = pending.get(state);
    if (pend) pending.delete(state); // one use only, whatever happens next
    if (err) throw new SsoError(`${callbackUrl.searchParams.get('error_description') || err}`.slice(0, 200));
    if (!pend || pend.provider !== id || Date.now() - pend.at > PENDING_TTL) throw new SsoError('This sign-in link has expired or was already used. Start again.');
    if (!boundState || boundState !== state) throw new SsoError('This sign-in was started in another browser. Start again here.');
    const p = sso.get(id);
    if (!p.enabled) throw new SsoError(`${p.name} sign-in is turned off`);
    const config = await configFor(p);
    let tokens: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>;
    try {
      tokens = await oidc.authorizationCodeGrant(config, callbackUrl, { pkceCodeVerifier: pend.verifier, expectedState: state, expectedNonce: pend.nonce, idTokenExpected: true });
    } catch (e) {
      throw new SsoError(`${p.name} did not confirm the sign-in: ${(e as Error).message}`);
    }
    let claims: Record<string, unknown> = { ...(tokens.claims() ?? {}) };
    if (!claims.email && config.serverMetadata().userinfo_endpoint && tokens.access_token) {
      try { claims = { ...(await oidc.fetchUserInfo(config, tokens.access_token, String(claims.sub))), ...claims }; } catch { /* the ID token is enough */ }
    }
    const sub = String(claims.sub ?? '');
    if (!sub) throw new SsoError('The provider sent no subject');
    return { ...resolveAccount(p, claims), next: pend.next };
  },
};

/** Which account (and role) an authenticated identity gets. Exported for tests. */
/** How long a session started by this provider lasts (ms). */
export const ssoSessionMs = (id: string) => (providers().find((p) => p.id === id)?.sessionHours ?? SSO_SESSION_HOURS) * 3_600_000;

// API tokens of people who must sign in with SSO pause when their last SSO sign-in is too old (see apiTokensPaused).
setApiTokenGate((u) => apiTokensPaused(u, providers(), sso.passwordAllowed(u.role)));

export function resolveAccount(p: SsoProvider, claims: Record<string, unknown>): { user: UserRecord; created: boolean; email: string } {
  const sub = String(claims.sub);
  const email = verifiedEmail(p, claims);
  if (p.allowedDomains.length && !(email && domainAllowed(p, email, claims))) {
    throw new SsoError(email ? `Accounts from ${email.split('@')[1]} cannot sign in here` : 'Your account has no verified email address in an allowed domain');
  }
  const { role } = mapRole(p, claims);
  const existing = users.bySso(p.id, sub) ?? (email ? users.byEmail(email) : undefined);
  if (existing) {
    if (existing.disabled) throw new SsoError('Your TestForge account is disabled');
    if (p.syncRole === 'always') {
      if (role === 'none') throw new SsoError('Your groups give you no TestForge role');
      if (role !== existing.role) {
        try { users.update(existing.id, { role }); } catch (e) { console.warn(`[sso] kept ${existing.username}'s role: ${(e as Error).message}`); }
      }
    }
    return { user: users.ssoSignedIn(existing.id, p.id, sub), created: false, email };
  }
  if (!p.autoCreate) throw new SsoError(`There is no TestForge account for ${email || 'this identity'}. Ask an admin to add you.`);
  if (role === 'none') throw new SsoError('Your groups give you no TestForge role');
  const name = String(claims.name ?? ([claims.given_name, claims.family_name].filter(Boolean).join(' ') || email || 'SSO user')).slice(0, 80);
  const user = users.createFromSso({ name, email, role, projects: p.defaultProjects, provider: p.id, sub }, `sso:${p.id}`);
  return { user, created: true, email };
}

