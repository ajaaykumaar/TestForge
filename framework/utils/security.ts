/** Header / cookie parsing helpers for @security specs. Pure functions: unit-testable, browser-agnostic. */

export interface ParsedCookie {
  name: string;
  value: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None' | undefined;
  path?: string;
  maxAge?: number;
  raw: string;
}

export function parseSetCookie(raw: string): ParsedCookie {
  const [pair, ...attrs] = raw.split(';').map((s) => s.trim());
  const eq = pair.indexOf('=');
  const cookie: ParsedCookie = { name: pair.slice(0, eq), value: pair.slice(eq + 1), httpOnly: false, secure: false, sameSite: undefined, raw };
  for (const a of attrs) {
    const [k, v] = a.split('=');
    switch (k.toLowerCase()) {
      case 'httponly': cookie.httpOnly = true; break;
      case 'secure': cookie.secure = true; break;
      case 'samesite': cookie.sameSite = (v?.[0].toUpperCase() + v?.slice(1).toLowerCase()) as ParsedCookie['sameSite']; break;
      case 'path': cookie.path = v; break;
      case 'max-age': cookie.maxAge = Number(v); break;
    }
  }
  return cookie;
}

/** headersArray() keeps duplicate Set-Cookie headers separate (headers() would merge them). */
export function setCookiesFrom(headers: { name: string; value: string }[]): ParsedCookie[] {
  return headers.filter((h) => h.name.toLowerCase() === 'set-cookie').map((h) => parseSetCookie(h.value));
}

export function parseCsp(header: string | undefined | null): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of (header ?? '').split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) map.set(name.toLowerCase(), values);
  }
  return map;
}

/** Returns human-readable weaknesses; empty array == policy meets the baseline. */
export function auditCsp(csp: Map<string, string[]>): string[] {
  const issues: string[] = [];
  const script = csp.get('script-src') ?? csp.get('default-src');
  if (!csp.size) return ['Content-Security-Policy header is missing'];
  if (!script) issues.push('no script-src or default-src directive');
  if (script?.includes("'unsafe-inline'")) issues.push("script-src allows 'unsafe-inline'");
  if (script?.includes("'unsafe-eval'")) issues.push("script-src allows 'unsafe-eval'");
  if (script?.some((s) => s === '*' || s === 'http:' || s === 'https:')) issues.push('script-src allows any origin');
  const objectSrc = csp.get('object-src') ?? csp.get('default-src');
  if (!objectSrc?.includes("'none'")) issues.push("object-src is not 'none'");
  if (!csp.has('frame-ancestors')) issues.push('frame-ancestors missing (clickjacking)');
  return issues;
}

export const REQUIRED_SECURITY_HEADERS = ['content-security-policy', 'x-content-type-options', 'referrer-policy'] as const;
