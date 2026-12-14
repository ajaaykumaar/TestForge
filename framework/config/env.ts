/**
 * Single typed source for every runtime knob. The control-plane server sets these
 * per run; a CLI user sets them in ../.env. Nothing else in the framework reads process.env.
 */
import dotenv from 'dotenv';
import path from 'node:path';

// Values already in process.env (set by the control-plane server per run) always win.
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

// Out-of-the-box CLI experience: the bundled demo app's seeded accounts.
const DEMO_DEFAULTS: Record<string, string> = {
  TF_ADMIN_USER: 'admin@testforge.dev', TF_ADMIN_PASS: 'Admin#2024',
  TF_CUSTOMER_USER: 'customer@testforge.dev', TF_CUSTOMER_PASS: 'Customer#2024',
};
if (!process.env.BASE_URL || /localhost:4100\/?$/.test(process.env.BASE_URL)) {
  for (const [k, v] of Object.entries(DEMO_DEFAULTS)) if (!process.env[k]) process.env[k] = v; // CI sets unset secrets to ''
}

const str = (k: string, d = '') => (process.env[k] ?? '').trim() || d;
const num = (k: string, d: number) => {
  const n = Number(process.env[k]);
  return Number.isFinite(n) && process.env[k] !== '' && process.env[k] !== undefined ? n : d;
};
const bool = (k: string, d = false) => (process.env[k] === undefined ? d : ['1', 'true', 'yes'].includes(process.env[k]!.toLowerCase()));

export type Role = 'admin' | 'customer';

export const env = {
  baseURL: str('BASE_URL', 'http://localhost:4100').replace(/\/+$/, ''),
  envId: str('TF_ENV_ID', 'local').replace(/[^a-z0-9_-]/gi, '_'),
  readOnly: bool('TF_READ_ONLY'),
  ci: bool('CI'),
  headed: bool('TF_HEADED'),
  workers: num('TF_WORKERS', 4),
  retries: num('TF_RETRIES', process.env.CI ? 2 : 0),
  trace: str('TF_TRACE', 'retain-on-failure') as 'on' | 'off' | 'retain-on-failure' | 'on-first-retry',
  outputDir: str('TF_OUTPUT_DIR', 'test-results'),
  reportDir: str('TF_REPORT_DIR', 'reports'),
  stream: bool('TF_STREAM'),
  liveScreencast: bool('TF_LIVE_SCREENCAST'),
  quarantineFile: str('TF_QUARANTINE_FILE'),
  credentials: {
    admin: { username: str('TF_ADMIN_USER'), password: str('TF_ADMIN_PASS') },
    customer: { username: str('TF_CUSTOMER_USER'), password: str('TF_CUSTOMER_PASS') },
  } satisfies Record<Role, { username: string; password: string }>,
  auth: {
    force: bool('TF_FORCE_AUTH'),
    maxAgeMinutes: num('TF_AUTH_MAX_AGE_MIN', 720),
  },
  budgets: {
    lcpMs: num('TF_PERF_LCP_MS', 2500),
    cls: num('TF_PERF_CLS', 0.1),
    inpMs: num('TF_PERF_INP_MS', 200),
    ttfbMs: num('TF_PERF_TTFB_MS', 800),
  },
  visual: {
    maxDiffPixelRatio: num('TF_VISUAL_MAX_DIFF_RATIO', 0.01),
    threshold: num('TF_VISUAL_THRESHOLD', 0.2),
  },
  notify: {
    webhookUrl: str('TF_WEBHOOK_URL'),
    smtpUrl: str('TF_SMTP_URL'),
    emailTo: str('TF_EMAIL_TO'),
    emailFrom: str('TF_EMAIL_FROM', 'testforge@localhost'),
  },
  /** Public routes swept by smoke/a11y/security/perf specs. Override with TF_ROUTES="/,/pricing". */
  routes: str('TF_ROUTES', '/,/catalog,/cart,/login').split(',').map((r) => r.trim()).filter(Boolean),
};

export const authDir = path.resolve(__dirname, '..', '.auth', env.envId);
export const storageStatePath = (role: Role) => path.join(authDir, `${role}.json`);
export const hasCredentials = (role: Role) => Boolean(env.credentials[role].username && env.credentials[role].password);
