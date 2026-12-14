import fs from 'node:fs';
import path from 'node:path';
import { config, DATA_DIR, FRAMEWORK_DIR } from '../config';
import { decrypt, encrypt, mask } from '../lib/crypto';
import { JsonStore } from '../lib/json-store';

// ─── Environments ────────────────────────────────────────────────────
export interface Credential { username: string; password?: string /* encrypted */ }
export interface Environment {
  id: string;
  name: string;
  baseURL: string;
  readOnly: boolean;
  credentials: { admin?: Credential; customer?: Credential };
  createdAt: string;
}

const envStore = new JsonStore<{ environments: Environment[] }>('environments.json', () => ({
  environments: [{
    id: 'local', name: 'Local Demo', baseURL: config.demoBaseUrl, readOnly: false, createdAt: new Date().toISOString(),
    credentials: {
      admin: { username: 'admin@testforge.dev', password: encrypt('Admin#2024') },
      customer: { username: 'customer@testforge.dev', password: encrypt('Customer#2024') },
    },
  }],
}));

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'env';

export interface AuthStatus { role: string; file: string; authenticated: boolean; createdAt?: string; expiresAt?: string; hoursLeft?: number; valid: boolean }

export function authStatus(envId: string): AuthStatus[] {
  return (['admin', 'customer'] as const).map((role) => {
    const rel = `.auth/${envId}/${role}.json`;
    const file = path.join(FRAMEWORK_DIR, rel);
    try {
      const meta = JSON.parse(fs.readFileSync(file.replace(/\.json$/, '.meta.json'), 'utf8'));
      const state = JSON.parse(fs.readFileSync(file, 'utf8'));
      const exp = (state.cookies as { expires: number }[]).map((c) => c.expires).filter((e) => e > 0).sort((a, b) => a - b)[0];
      const expiresAt = exp ? new Date(exp * 1000).toISOString() : undefined;
      const hoursLeft = exp ? Math.max(0, Math.round((exp * 1000 - Date.now()) / 3_600_000)) : undefined;
      return { role, file: rel, authenticated: !!meta.authenticated, createdAt: meta.createdAt, expiresAt, hoursLeft, valid: !!meta.authenticated && (hoursLeft === undefined || hoursLeft > 0) };
    } catch {
      return { role, file: rel, authenticated: false, valid: false };
    }
  });
}

function publicEnv(e: Environment) {
  return {
    id: e.id, name: e.name, baseURL: e.baseURL, readOnly: e.readOnly, createdAt: e.createdAt,
    credentials: {
      admin: e.credentials.admin ? { username: e.credentials.admin.username, hasPassword: !!e.credentials.admin.password } : null,
      customer: e.credentials.customer ? { username: e.credentials.customer.username, hasPassword: !!e.credentials.customer.password } : null,
    },
    auth: authStatus(e.id),
  };
}

export const environments = {
  list: () => envStore.get().environments.map(publicEnv),
  raw: (id: string) => envStore.get().environments.find((e) => e.id === id),
  get: (id: string) => {
    const e = envStore.get().environments.find((x) => x.id === id);
    return e ? publicEnv(e) : undefined;
  },
  upsert(input: { id?: string; name: string; baseURL: string; readOnly?: boolean; credentials?: Record<string, { username?: string; password?: string }> }) {
    if (!input.name?.trim()) throw new Error('name is required');
    let url: URL;
    try { url = new URL(input.baseURL); } catch { throw new Error('baseURL must be an absolute http(s) URL'); }
    if (!/^https?:$/.test(url.protocol)) throw new Error('baseURL must be http or https');
    let saved!: Environment;
    envStore.update((d) => {
      const existing = input.id ? d.environments.find((e) => e.id === input.id) : undefined;
      // Environments are picked by name everywhere in the UI, so two with the same name are ambiguous.
      const wanted = input.name.trim().toLowerCase();
      const clash = d.environments.find((e) => e !== existing && e.name.trim().toLowerCase() === wanted);
      if (clash) throw new Error(`An environment named "${clash.name}" already exists`);
      const target: Environment = existing ?? { id: uniqueId(d.environments, slug(input.name)), name: '', baseURL: '', readOnly: false, credentials: {}, createdAt: new Date().toISOString() };
      target.name = input.name.trim();
      target.baseURL = url.origin + url.pathname.replace(/\/+$/, '');
      target.readOnly = !!input.readOnly;
      for (const role of ['admin', 'customer'] as const) {
        const c = input.credentials?.[role];
        if (!c) continue;
        if (!c.username) { delete target.credentials[role]; continue; }
        target.credentials[role] = {
          username: c.username.trim(),
          password: c.password ? encrypt(c.password) : target.credentials[role]?.password,
        };
      }
      if (!existing) d.environments.push(target);
      saved = target;
    });
    return publicEnv(saved);
  },
  remove(id: string) {
    envStore.update((d) => { d.environments = d.environments.filter((e) => e.id !== id); });
  },
  /** Env vars handed to Playwright for this environment (decrypted only in the child process env). */
  runEnv(id: string): Record<string, string> {
    const e = envStore.get().environments.find((x) => x.id === id);
    if (!e) return {};
    return {
      TF_ENV_ID: e.id,
      TF_READ_ONLY: e.readOnly ? '1' : '0',
      TF_ADMIN_USER: e.credentials.admin?.username ?? '',
      TF_ADMIN_PASS: decrypt(e.credentials.admin?.password),
      TF_CUSTOMER_USER: e.credentials.customer?.username ?? '',
      TF_CUSTOMER_PASS: decrypt(e.credentials.customer?.password),
    };
  },
};

function uniqueId(list: { id: string }[], base: string) {
  let id = base;
  for (let i = 2; list.some((e) => e.id === id); i++) id = `${base}-${i}`;
  return id;
}

// ─── Secrets ─────────────────────────────────────────────────────────
interface Secret { key: string; value: string; updatedAt: string; rotatedAt?: string }
const secretStore = new JsonStore<{ secrets: Secret[] }>('secrets.json', () => ({ secrets: [] }));
const KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

export const secrets = {
  list: () => secretStore.get().secrets.map((s) => ({ key: s.key, masked: mask(decrypt(s.value)), updatedAt: s.updatedAt, rotatedAt: s.rotatedAt })),
  set(key: string, value: string) {
    if (!KEY_RE.test(key)) throw new Error('Key must be UPPER_SNAKE_CASE (A-Z, 0-9, _)');
    if (!value) throw new Error('value is required');
    secretStore.update((d) => {
      const now = new Date().toISOString();
      const existing = d.secrets.find((s) => s.key === key);
      if (existing) { existing.value = encrypt(value); existing.updatedAt = now; existing.rotatedAt = now; }
      else d.secrets.push({ key, value: encrypt(value), updatedAt: now });
    });
  },
  remove(key: string) {
    secretStore.update((d) => { d.secrets = d.secrets.filter((s) => s.key !== key); });
  },
  value: (key: string) => {
    const s = secretStore.get().secrets.find((x) => x.key === key);
    return s ? decrypt(s.value) : process.env[key] ?? '';
  },
  /** All secrets as env vars for test processes. */
  asEnv: (): Record<string, string> => Object.fromEntries(secretStore.get().secrets.map((s) => [s.key, decrypt(s.value)])),
};

// ─── Quarantine ──────────────────────────────────────────────────────
export interface QuarantineEntry { testId: string; title: string; project: string; reason: string; at: string }
const quarantineStore = new JsonStore<{ tests: QuarantineEntry[] }>('quarantine.json', () => ({ tests: [] }));
export const QUARANTINE_FILE = path.join(DATA_DIR, 'quarantine.json');

export const quarantine = {
  list: () => quarantineStore.get().tests,
  add(entries: Omit<QuarantineEntry, 'at'>[]) {
    quarantineStore.update((d) => {
      for (const e of entries) if (!d.tests.some((t) => t.testId === e.testId)) d.tests.push({ ...e, at: new Date().toISOString() });
    });
  },
  remove(testIds: string[]) {
    quarantineStore.update((d) => { d.tests = d.tests.filter((t) => !testIds.includes(t.testId)); });
  },
};

// ─── Integrations (CI gates, schedules, webhooks, GitHub) ────────────
export interface Integration {
  id: string; name: string; description: string; kind: 'ci' | 'schedule' | 'webhook' | 'github' | 'ai' | 'tracker' | 'chat' | 'devices' | 'email';
  enabled: boolean; cron?: string; preset?: Record<string, unknown>; settings?: Record<string, string>;
}

const defaultIntegrations = (): Integration[] => [
    { id: 'github-pr-gate', name: 'GitHub Actions PR Gate', description: 'Runs @smoke + changed/story specs on pull_request (.github/workflows/pr-tests.yml)', kind: 'ci', enabled: true },
    { id: 'nightly', name: 'Nightly Regression Cron', description: '0 2 * * * UTC · 5 browsers', kind: 'schedule', enabled: false, cron: '0 2 * * *',
      preset: { envId: 'local', types: ['smoke', 'sanity', 'e2e', 'regression', 'api', 'visual', 'a11y', 'perf', 'crossbrowser', 'security'], browsers: ['chromium', 'firefox', 'webkit', 'mobile-chrome', 'mobile-safari'], workers: 4, retries: 2, label: 'Full Nightly Regression' } },
    { id: 'slack', name: 'Slack #qa-alerts Webhook', description: 'Notify on deterministic FAIL (secret SLACK_WEBHOOK_URL)', kind: 'webhook', enabled: false },
    { id: 'slack-pr', name: 'Slack PR notifications', description: 'Post to Slack when a story PR is raised (secret SLACK_PR_WEBHOOK_URL or SLACK_WEBHOOK_URL)', kind: 'webhook', enabled: false,
      settings: { notifyUpdates: 'false', mention: '' } },
    { id: 'github', name: 'GitHub repository (PR-only)', description: 'Generated specs are delivered by pull request; direct pushes are blocked', kind: 'github', enabled: false,
      settings: { repo: config.github.repo, baseBranch: config.github.baseBranch, specRoot: config.github.specRoot } },
    { id: 'device-lab', name: 'Device Lab (mobile apps)', description: 'Appium server, Android SDK and BrowserStack App Automate for native Android / iOS app testing', kind: 'devices', enabled: true,
      settings: { appiumUrl: 'http://127.0.0.1:4723', androidSdk: '', browserstack: 'true' } },
    { id: 'gchat', name: 'Google Chat', description: 'PRs, bugs, run status and daily/weekly/monthly QA reports (secret GOOGLE_CHAT_WEBHOOK_URL)', kind: 'chat', enabled: false,
      settings: { events: 'pr,bug,run,digest,device', runs: 'failed', digests: 'daily,weekly,monthly', digestHour: '9', timezone: 'UTC' } },
    { id: 'teams', name: 'Microsoft Teams', description: 'PRs, bugs, run status and daily/weekly/monthly QA reports (secret TEAMS_WEBHOOK_URL)', kind: 'chat', enabled: false,
      settings: { events: 'pr,bug,run,digest,device', runs: 'failed', digests: 'daily,weekly,monthly', digestHour: '9', timezone: 'UTC' } },
    { id: 'email', name: 'Email (SMTP)', description: 'Email notifications to users who ask for them in Settings › Notifications (secret SMTP_PASSWORD)', kind: 'email', enabled: false,
      settings: { host: '', port: '587', security: 'starttls', username: '', from: '' } },
    { id: 'jira', name: 'Jira', description: 'Import epics & stories; file bugs from exploratory findings (secret JIRA_API_TOKEN)', kind: 'tracker', enabled: false,
      settings: { baseUrl: '', project: '', email: '', deployment: 'cloud', storyTypes: 'Story', bugType: 'Bug', sprintField: 'customfield_10020', criteriaField: '' } },
    { id: 'github-issues', name: 'GitHub Issues', description: 'Import epic/story issues; file bugs as issues (secret GITHUB_ISSUES_TOKEN or GITHUB_TOKEN)', kind: 'tracker', enabled: false,
      settings: { repo: '', epicLabel: 'epic', storyLabel: 'story', keyPrefix: 'GH', bugLabels: 'bug,testforge' } },
    { id: 'ai-claude', name: 'Claude (Anthropic)', description: 'Generate specs with Claude (secret ANTHROPIC_API_KEY)', kind: 'ai', enabled: false, settings: { model: 'claude-opus-5-5', isDefault: 'true' } },
    { id: 'ai-copilot', name: 'GitHub Copilot (GitHub Models)', description: 'Generate specs with GitHub Models (secret GITHUB_MODELS_TOKEN)', kind: 'ai', enabled: false, settings: { model: 'openai/gpt-4.1', endpoint: '', isDefault: 'false' } },
    { id: 'ai-gemini', name: 'Google Gemini', description: 'Generate specs with Gemini (secret GEMINI_API_KEY)', kind: 'ai', enabled: false, settings: { model: 'gemini-2.5-pro', endpoint: '', isDefault: 'false' } },
    { id: 'ai-grok', name: 'xAI Grok', description: 'Generate specs with Grok (secret XAI_API_KEY)', kind: 'ai', enabled: false, settings: { model: 'grok-4', endpoint: '', isDefault: 'false' } },
    { id: 'ai-openai', name: 'OpenAI', description: 'GPT models (secret OPENAI_API_KEY)', kind: 'ai', enabled: false, settings: { model: 'gpt-5', endpoint: '', isDefault: 'false' } },
    { id: 'ai-azure-openai', name: 'Azure OpenAI', description: 'Your Azure OpenAI deployment (secret AZURE_OPENAI_API_KEY)', kind: 'ai', enabled: false, settings: { model: 'gpt-4o', endpoint: '', isDefault: 'false' } },
    { id: 'ai-mistral', name: 'Mistral AI', description: 'Mistral models (secret MISTRAL_API_KEY)', kind: 'ai', enabled: false, settings: { model: 'mistral-large-latest', endpoint: '', isDefault: 'false' } },
    { id: 'ai-openrouter', name: 'OpenRouter', description: 'Hundreds of models behind one key (secret OPENROUTER_API_KEY)', kind: 'ai', enabled: false, settings: { model: 'openrouter/auto', endpoint: '', isDefault: 'false' } },
    { id: 'ai-ollama', name: 'Ollama (local)', description: 'Local models, no key, nothing leaves the machine', kind: 'ai', enabled: false, settings: { model: 'llama3.1', endpoint: '', isDefault: 'false' } },
];

const integrationStore = new JsonStore<{ integrations: Integration[] }>('integrations.json', () => ({ integrations: defaultIntegrations() }));

// Existing installs: add integrations introduced after their integrations.json was created.
{
  const known = new Set(integrationStore.get().integrations.map((i) => i.id));
  const missing = defaultIntegrations().filter((i) => !known.has(i.id));
  if (missing.length) {
    integrationStore.update((d) => {
      for (const m of missing) {
        const at = d.integrations.findIndex((i) => i.id === 'github');
        d.integrations.splice(at < 0 ? d.integrations.length : at, 0, m);
      }
    });
  }
}

export const integrations = {
  list: () => integrationStore.get().integrations,
  get: (id: string) => integrationStore.get().integrations.find((i) => i.id === id),
  update(id: string, patch: Partial<Pick<Integration, 'enabled' | 'cron' | 'preset' | 'settings'>>) {
    let out: Integration | undefined;
    integrationStore.update((d) => {
      const i = d.integrations.find((x) => x.id === id);
      if (!i) throw new Error(`Unknown integration ${id}`);
      if (patch.enabled !== undefined) i.enabled = !!patch.enabled;
      if (patch.cron) i.cron = patch.cron;
      if (patch.preset) i.preset = patch.preset;
      if (patch.settings) i.settings = { ...i.settings, ...patch.settings };
      out = i;
    });
    return out!;
  },
};
