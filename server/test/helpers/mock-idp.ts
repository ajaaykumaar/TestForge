/**
 * Minimal OpenID Connect provider for tests: discovery, JWKS, an authorize endpoint that signs the next
 * queued user in at once, a token endpoint (code + PKCE S256 + client secret) issuing RS256 ID tokens, and
 * userinfo. `tamper` lets a test break one thing (nonce, audience, issuer, signature, expiry).
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface IdpUser { sub: string; email?: string; email_verified?: boolean; name?: string; [claim: string]: unknown }
export type Tamper = 'nonce' | 'aud' | 'iss' | 'signature' | 'expired' | null;

export async function startMockIdp(opts: { clientId: string; clientSecret: string }) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
  const codes = new Map<string, { user: IdpUser; nonce?: string; challenge: string; redirect: string; clientId: string }>();
  const queue: IdpUser[] = [];
  const state = { tamper: null as Tamper, lastAuthorize: undefined as URLSearchParams | undefined, issuer: '' };
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const sign = (claims: Record<string, unknown>) => {
    const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
    const body = b64(claims);
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
    return `${head}.${body}.${state.tamper === 'signature' ? sig.slice(0, -4) + 'AAAA' : sig}`;
  };
  const json = (res: http.ServerResponse, code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', state.issuer);
    if (u.pathname === '/.well-known/openid-configuration') {
      return json(res, 200, {
        issuer: state.issuer, authorization_endpoint: `${state.issuer}/authorize`, token_endpoint: `${state.issuer}/token`,
        jwks_uri: `${state.issuer}/jwks`, userinfo_endpoint: `${state.issuer}/userinfo`, response_types_supported: ['code'],
        subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      });
    }
    if (u.pathname === '/jwks') return json(res, 200, { keys: [jwk] });
    if (u.pathname === '/authorize') {
      state.lastAuthorize = u.searchParams;
      const p = u.searchParams;
      if (p.get('client_id') !== opts.clientId || p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge')) return json(res, 400, { error: 'invalid_request' });
      const user = queue.shift();
      const back = new URL(p.get('redirect_uri')!);
      if (!user) { back.searchParams.set('error', 'access_denied'); back.searchParams.set('error_description', 'The user cancelled'); }
      else {
        const code = crypto.randomBytes(16).toString('hex');
        codes.set(code, { user, nonce: p.get('nonce') ?? undefined, challenge: p.get('code_challenge')!, redirect: p.get('redirect_uri')!, clientId: p.get('client_id')! });
        back.searchParams.set('code', code);
      }
      back.searchParams.set('state', p.get('state') ?? '');
      res.writeHead(302, { location: back.href }); return res.end();
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      let raw = ''; for await (const c of req) raw += c;
      const f = new URLSearchParams(raw);
      const basic = req.headers.authorization?.startsWith('Basic ') ? Buffer.from(req.headers.authorization.slice(6), 'base64').toString().split(':').map(decodeURIComponent) : null;
      const [cid, secret] = basic ?? [f.get('client_id'), f.get('client_secret')];
      if (cid !== opts.clientId || secret !== opts.clientSecret) return json(res, 401, { error: 'invalid_client' });
      const c = codes.get(f.get('code') ?? '');
      codes.delete(f.get('code') ?? '');
      if (!c || c.redirect !== f.get('redirect_uri')) return json(res, 400, { error: 'invalid_grant' });
      const challenge = crypto.createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
      if (challenge !== c.challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
      const now = Math.floor(Date.now() / 1000);
      const t = state.tamper;
      const idToken = sign({
        ...c.user, iss: t === 'iss' ? 'https://evil.example' : state.issuer, aud: t === 'aud' ? 'someone-else' : c.clientId,
        iat: now - (t === 'expired' ? 7200 : 0), exp: t === 'expired' ? now - 3600 : now + 300, nonce: t === 'nonce' ? 'forged' : c.nonce,
      });
      return json(res, 200, { access_token: `at-${c.user.sub}`, token_type: 'Bearer', expires_in: 300, id_token: idToken });
    }
    if (u.pathname === '/userinfo') return json(res, 200, { sub: String(req.headers.authorization ?? '').replace('Bearer at-', '') });
    json(res, 404, { error: 'not_found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  state.issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    issuer: state.issuer,
    /** The next /authorize signs this user in (none queued: the user "cancels"). */
    next(user: IdpUser) { queue.push(user); },
    set tamper(t: Tamper) { state.tamper = t; },
    get lastAuthorize() { return state.lastAuthorize; },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
