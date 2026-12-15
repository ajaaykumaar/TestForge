/**
 * Connection checks: one "Test connection" per integration (Settings and Admin › Connection checks).
 *
 * Every check is read-only: it signs in and reads what TestForge needs (a board's project, issue types and
 * permissions; a repository's branch; an SMTP sign-in; an OpenID provider's discovery document) and reports each step
 * as ok, warn or fail with the reason. Checks that would send something (a chat message) or cost money (an AI request)
 * are marked `sends` and only run when someone presses their button: never in "Run all" or the scheduled run.
 *
 * The last result of each check is kept, and a scheduled run (every TF_SELFTEST_HOURS hours, default 6, 0 = off)
 * tells admins when a check that passed starts failing, and when it recovers.
 */
import { JsonStore } from '../lib/json-store';
import { worst, type CheckLevel, type CheckStep } from '../lib/checks';
import { storageStatus } from '../lib/storage';
import { config } from '../config';
import { checkTracker } from './trackers';
import { github, githubSettings } from './github';
import { mailer, mailSettings } from './mailer';
import { integrations, secrets } from './settings';
import { sso } from './sso';
import { tools } from './tools';
import { listChannels, testChannel } from './chat';
import { listProviders, testProvider } from './ai';
import { sendTestNotification } from './notify';
import { deviceLab } from './devices';
import { notifications } from './notifications';

export interface CheckResult { id: string; name: string; level: CheckLevel; steps: CheckStep[]; ms: number; at: string; by: string }

interface CheckDef {
  id: string; name: string; group: string;
  /** Set up enough to be worth checking (enabled, or has its settings). Unconfigured checks are listed but skipped by "Run all". */
  configured: () => boolean;
  /** Sends a message or makes a paid request: only on demand. */
  sends?: boolean;
  run: () => Promise<CheckStep[]>;
}

const store = new JsonStore<{ results: Record<string, CheckResult> }>('selftest.json', () => ({ results: {} }));

const one = async (label: string, fn: () => Promise<string | undefined>): Promise<CheckStep[]> => {
  try { return [{ label, level: 'ok', detail: await fn() }]; } catch (e) { return [{ label, level: 'fail', detail: (e as Error).message }]; }
};

async function browserstack(): Promise<CheckStep[]> {
  const user = secrets.value('BROWSERSTACK_USERNAME');
  const key = secrets.value('BROWSERSTACK_ACCESS_KEY');
  const missing = [!user ? 'secret BROWSERSTACK_USERNAME missing' : '', !key ? 'secret BROWSERSTACK_ACCESS_KEY missing' : ''].filter(Boolean);
  if (missing.length) return [{ label: 'Settings', level: 'fail', detail: missing.join('; ') }];
  const steps = await one('App Automate plan', async () => {
    const res = await fetch('https://api-cloud.browserstack.com/app-automate/plan.json', {
      headers: { Authorization: `Basic ${Buffer.from(`${user}:${key}`).toString('base64')}` }, redirect: 'error', signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401) throw new Error('BrowserStack refused the user name or access key');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const p = await res.json() as { automate_plan?: string; parallel_sessions_max_allowed?: number; parallel_sessions_running?: number };
    return `${p.automate_plan ?? 'plan'} · ${p.parallel_sessions_running ?? 0}/${p.parallel_sessions_max_allowed ?? '?'} parallel sessions in use`;
  });
  if (!deviceLab.settings().browserstack) steps.push({ label: 'Device lab', level: 'warn', detail: 'BrowserStack is turned off in the Device lab settings' });
  return steps;
}

function storage(): Promise<CheckStep[]> {
  const s = storageStatus();
  if (s.kind === 'postgres') {
    return Promise.resolve([s.lastError
      ? { label: 'PostgreSQL', level: 'fail', detail: `${s.database}: ${s.lastError} (${s.pending} document(s) waiting to be written)` }
      : { label: 'PostgreSQL', level: 'ok', detail: `${s.database}${s.lastWriteAt ? `, last write ${new Date(s.lastWriteAt).toISOString()}` : ''}` }]);
  }
  return Promise.resolve([{ label: 'JSON files', level: 'ok', detail: s.kind === 'json' ? s.dir : s.kind }]);
}

async function testTools(): Promise<CheckStep[]> {
  return (await tools.list(true)).map((t) => t.found
    ? { label: t.name, level: 'ok' as const, detail: [t.version, t.path].filter(Boolean).join(' · ') }
    : { label: t.name, level: 'warn' as const, detail: `${t.error ?? 'not found'}. ${t.hint}` });
}

/** The checks that exist right now (SSO providers, chat channels and AI providers come and go). */
function defs(): CheckDef[] {
  const enabled = (id: string) => !!integrations.get(id)?.enabled;
  const list: CheckDef[] = [
    { id: 'storage', name: 'Storage', group: 'Server', configured: () => true, run: storage },
    { id: 'tools', name: 'Test tools (k6, Java, JMeter, ZAP)', group: 'Server', configured: () => true, run: testTools },
    { id: 'jira', name: 'Jira', group: 'Boards', configured: () => enabled('jira'), run: () => checkTracker('jira') },
    { id: 'github-issues', name: 'GitHub Issues', group: 'Boards', configured: () => enabled('github-issues'), run: () => checkTracker('github-issues') },
    { id: 'github', name: 'GitHub repository (pull requests)', group: 'Delivery', configured: () => !!githubSettings().repo && !!githubSettings().token, run: () => github.check() },
    { id: 'email', name: 'Email (SMTP)', group: 'Notifications', configured: () => enabled('email') || !!mailSettings().host, run: () => mailer.check() },
    { id: 'browserstack', name: 'BrowserStack', group: 'Devices', configured: () => !!secrets.value('BROWSERSTACK_USERNAME') || !!secrets.value('BROWSERSTACK_ACCESS_KEY'), run: browserstack },
  ];
  for (const c of listChannels()) {
    list.push({ id: `chat-${c.id}`, name: c.name, group: 'Notifications', sends: true, configured: () => c.enabled, run: () => one('Test message', async () => { await testChannel(c.id); return 'delivered to the webhook'; }) });
  }
  list.push({
    id: 'slack-pr', name: 'Slack PR notifications', group: 'Notifications', sends: true, configured: () => enabled('slack-pr'),
    run: () => one('Test message', async () => { await sendTestNotification(config.publicUrl); return 'delivered to the webhook'; }),
  });
  for (const p of sso.list()) {
    list.push({
      id: `sso-${p.id}`, name: `Sign-in: ${p.name}`, group: 'Single sign-on', configured: () => p.enabled,
      run: async () => {
        const steps: CheckStep[] = [];
        try {
          const m = await sso.test(p.id);
          steps.push({ label: 'Discovery', level: 'ok', detail: m.issuer });
          steps.push(m.pkce === false ? { label: 'PKCE', level: 'warn', detail: 'The provider does not list S256 PKCE' } : { label: 'PKCE', level: 'ok', detail: m.pkce ? 'S256' : 'not advertised; sent anyway' });
          steps.push(p.hasSecret ? { label: 'Client', level: 'ok', detail: `${p.clientId} with a secret` } : { label: 'Client', level: 'ok', detail: `${p.clientId}, public (PKCE only)` });
        } catch (e) { steps.push({ label: 'Discovery', level: 'fail', detail: (e as Error).message }); }
        return steps;
      },
    });
  }
  for (const p of listProviders()) {
    list.push({
      id: `ai-${p.id}`, name: p.name, group: 'AI', sends: true, configured: () => p.enabled,
      run: () => p.ready ? one(`Ask ${p.model}`, async () => { const r = await testProvider(p.id); if (!r.ok) throw new Error(`Unexpected reply: ${r.reply}`); return `${r.model} answered in ${r.ms} ms`; })
        : Promise.resolve([{ label: 'Settings', level: 'fail', detail: !p.enabled ? 'turned off' : `secret ${p.secretKey} missing` }]),
    });
  }
  return list;
}

const running = new Map<string, Promise<CheckResult>>();

export const selftest = {
  list() {
    const results = store.get().results;
    return defs().map((d) => ({ id: d.id, name: d.name, group: d.group, configured: d.configured(), sends: !!d.sends, last: results[d.id] }));
  },

  /** Runs one check (concurrent requests for the same check share one run). */
  run(id: string, by: string): Promise<CheckResult> {
    const d = defs().find((x) => x.id === id);
    if (!d) return Promise.reject(Object.assign(new Error(`Check ${id} not found`), { status: 404 }));
    const inflight = running.get(id);
    if (inflight) return inflight;
    const p = (async () => {
      const t0 = Date.now();
      let steps: CheckStep[];
      try { steps = await d.run(); } catch (e) { steps = [{ label: d.name, level: 'fail', detail: (e as Error).message }]; }
      const r: CheckResult = { id, name: d.name, level: worst(steps), steps, ms: Date.now() - t0, at: new Date().toISOString(), by };
      const before = store.get().results[id];
      store.update((s) => { s.results[id] = r; });
      if (by === 'schedule') announce(before, r);
      return r;
    })().finally(() => running.delete(id));
    running.set(id, p);
    return p;
  },

  /** Every configured check that neither sends nor costs anything, in parallel. */
  async runAll(by: string) {
    const ids = defs().filter((d) => d.configured() && !d.sends).map((d) => d.id);
    const results = await Promise.all(ids.map((id) => selftest.run(id, by)));
    return { results, level: worst(results.map((r) => ({ label: r.name, level: r.level }))) };
  },
};

/** Scheduled runs tell admins about a change for the worse (and the recovery), not about every failure again. */
function announce(before: CheckResult | undefined, r: CheckResult) {
  const wasFailing = before?.level === 'fail';
  if (r.level === 'fail' && !wasFailing) {
    const bad = r.steps.filter((s) => s.level === 'fail').map((s) => `${s.label}: ${s.detail ?? 'failed'}`).join('\n');
    void notifications.push({ kind: 'system', title: `Connection check failed: ${r.name}`, body: bad, link: '/#/settings/integrations' }).catch(() => undefined);
  } else if (wasFailing && r.level !== 'fail') {
    void notifications.push({ kind: 'system', title: `Connection check passes again: ${r.name}`, body: r.steps.map((s) => `${s.label}: ${s.detail ?? s.level}`).join('\n'), link: '/#/settings/integrations' }).catch(() => undefined);
  }
}

let timer: NodeJS.Timeout | undefined;
/** Starts the scheduled run (first one five minutes after start). Not started by tests. */
export function startSelftestSchedule() {
  const hours = Number(process.env.TF_SELFTEST_HOURS || 6);
  if (!(hours > 0) || timer) return;
  const tick = () => { void selftest.runAll('schedule').catch((e) => console.warn(`[selftest] ${(e as Error).message}`)); };
  setTimeout(tick, 5 * 60_000).unref();
  timer = setInterval(tick, hours * 3_600_000);
  timer.unref();
}
