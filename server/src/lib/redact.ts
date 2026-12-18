/**
 * Keeps secret values out of run output. Playwright names its steps after what they do, so a sign-in step that
 * types a password from the secrets vault shows up as `Fill "the-password"` in the step list, errors and logs.
 * TestForge masks those values before anything is stored, streamed to the browser or written to the run file.
 */
export const MASK = '••••••';

/** Secret keys whose values identify someone rather than prove it; a run log should still say who signed in. */
const IDENTITY_KEY = /_(USER|USERNAME|EMAIL|LOGIN)$/;
/** Credential and secret variables that the run gets from an environment rather than the vault. */
const SECRET_KEY = /(PASS|PASSWORD|SECRET|TOKEN|API_?KEY|WEBHOOK_URL)$/;

/**
 * The values to mask for one run: every value from the secrets vault except usernames and emails, plus any
 * password, token or key variable in the run's environment. Values under 4 characters are skipped, since
 * masking them would hide ordinary text.
 */
export function secretValues(vault: Record<string, string>, env: Record<string, string | undefined> = {}): string[] {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(vault)) if (!IDENTITY_KEY.test(k) && v) out.add(v);
  for (const [k, v] of Object.entries(env)) if (/^TF_/.test(k) && SECRET_KEY.test(k) && !IDENTITY_KEY.test(k) && v) out.add(v);
  return [...out].filter((v) => v.length >= 4);
}

export type Redactor = (text: string) => string;

/** Replaces every secret value (and its JSON-escaped form) in a string with MASK. Longest values first. */
export function makeRedactor(values: string[]): Redactor {
  const forms = new Set<string>();
  for (const v of values) { forms.add(v); forms.add(JSON.stringify(v).slice(1, -1)); }
  const list = [...forms].filter((v) => v.length >= 4).sort((a, b) => b.length - a.length);
  if (!list.length) return (t) => t;
  return (text) => {
    if (typeof text !== 'string' || !text) return text;
    let out = text;
    for (const v of list) if (out.includes(v)) out = out.split(v).join(MASK);
    return out;
  };
}

/** Applies a redactor to every string inside a JSON-like value; returns the same value when nothing changed. */
export function redactDeep<T>(value: T, r: Redactor): T {
  if (typeof value === 'string') return r(value) as T;
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((x) => { const y = redactDeep(x, r); if (y !== x) changed = true; return y; });
    return (changed ? out : value) as T;
  }
  if (value && typeof value === 'object') {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(value as Record<string, unknown>)) { const y = redactDeep(x, r); if (y !== x) changed = true; out[k] = y; }
    return (changed ? out : value) as T;
  }
  return value;
}
