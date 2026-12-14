/**
 * Google Chat and Microsoft Teams notifications: PRs raised, bugs filed, test run status, and
 * daily / weekly / monthly QA digests.
 *
 * Integrations `gchat` / `teams` (Environments & CI → Integrations):
 *   webhook  secret GOOGLE_CHAT_WEBHOOK_URL / TEAMS_WEBHOOK_URL (only real chat.googleapis.com / Teams Workflows hosts)
 *   events   'pr,bug,run,digest'
 *   runs     'failed' (failed/flaky/error only) | 'all'
 *   digests  'daily,weekly,monthly'; digestHour 0-23; timezone (IANA)
 * A delivery failure never fails the action that triggered it.
 */
import { Cron } from 'croner';
import { config } from '../config';
import {
  adminNotice, bugNotice, CHAT_IDS, digestCron, digestNotice, parseDigests, parseEvents, PERIOD_MS, prNotice, render, runNotice, validChatWebhook,
  type ChatEvent, type ChatId, type DigestPeriod, type DigestStats, type Notice,
} from '../lib/chat';
import { bugs } from './bugs';
import { runs, type RunRec } from './runs';
import { integrations, secrets } from './settings';

const SECRET: Record<ChatId, string> = { gchat: 'GOOGLE_CHAT_WEBHOOK_URL', teams: 'TEAMS_WEBHOOK_URL' };

export interface ChatResult { channel: ChatId; sent: boolean; skipped?: string; error?: string }

function channelCfg(id: ChatId) {
  const i = integrations.get(id);
  const s = i?.settings ?? {};
  return {
    enabled: !!i?.enabled, events: parseEvents(s.events), runs: s.runs === 'all' ? 'all' : 'failed',
    digests: parseDigests(s.digests), digestHour: Number(s.digestHour ?? 9), timezone: s.timezone || 'UTC',
    url: secrets.value(SECRET[id]),
  };
}

async function deliver(id: ChatId, n: Notice): Promise<ChatResult> {
  const url = channelCfg(id).url;
  if (!url) return { channel: id, sent: false, error: `Add secret ${SECRET[id]}` };
  if (!validChatWebhook(id, url)) return { channel: id, sent: false, error: id === 'gchat' ? 'Webhook must be https://chat.googleapis.com/v1/spaces/…/messages' : 'Webhook must be a Teams Workflows (logic.azure.com / powerplatform.com) or webhook.office.com URL' };
  try {
    const res = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(render(id, n)),
    });
    if (!res.ok) return { channel: id, sent: false, error: `${id} responded ${res.status}: ${(await res.text()).slice(0, 200)}` };
    return { channel: id, sent: true };
  } catch (e) {
    return { channel: id, sent: false, error: `${id} request failed: ${(e as Error).message}` };
  }
}

/** Sends to every enabled channel subscribed to `event`. */
async function broadcast(event: ChatEvent, n: Notice): Promise<ChatResult[]> {
  const out: ChatResult[] = [];
  for (const id of CHAT_IDS) {
    const c = channelCfg(id);
    if (!c.enabled) continue;
    if (!c.events.includes(event)) { out.push({ channel: id, sent: false, skipped: `${event} notifications off` }); continue; }
    const r = await deliver(id, n);
    if (r.error) console.warn(`[chat] ${event}: ${r.error}`);
    out.push(r);
  }
  return out;
}

export const notifyPrToChat = (p: Parameters<typeof prNotice>[0]) => broadcast('pr', prNotice(p));
export const notifyAdminsInChat = (a: { title: string; body: string; link?: string }) => broadcast('device', adminNotice({ ...a, link: a.link && config.publicUrl ? config.publicUrl + a.link : undefined }));
export const notifyBug = (b: Parameters<typeof bugNotice>[0]) => broadcast('bug', bugNotice(b, config.publicUrl));

export function notifyRunFinished(run: RunRec) {
  const wanted = CHAT_IDS.some((id) => { const c = channelCfg(id); return c.enabled && c.events.includes('run'); });
  if (!wanted) return;
  const bad = ['failed', 'flaky', 'error', 'interrupted'].includes(run.status);
  const failures = Object.values(run.tests)
    .filter((t) => t.state === 'done' && t.status !== 'passed' && t.status !== 'skipped' && t.outcome !== 'flaky')
    .map((t) => `[${t.project}] ${t.title}`);
  const n = runNotice({ id: run.id, label: run.label, status: run.status, env: run.env.name, durationMs: run.durationMs, counts: run.counts, failures, actor: run.request.actor }, config.publicUrl);
  for (const id of CHAT_IDS) {
    const c = channelCfg(id);
    if (!c.enabled || !c.events.includes('run') || (c.runs === 'failed' && !bad)) continue;
    void deliver(id, n).then((r) => r.error && console.warn(`[chat] run ${run.id}: ${r.error}`));
  }
}

// ── Digests ─────────────────────────────────────────────────────────
export function digestStats(period: DigestPeriod, now = Date.now()): DigestStats {
  const from = now - PERIOD_MS[period];
  const inRange = runs.list(5000).filter((r) => (r.finishedAt ?? 0) >= from && (r.finishedAt ?? 0) <= now);
  let tests = 0; let testFailures = 0;
  const failCount = new Map<string, number>();
  for (const r of inRange) {
    for (const t of Object.values(r.tests)) {
      if (t.state !== 'done' || t.status === 'skipped') continue;
      tests++;
      if (t.status !== 'passed' && t.outcome !== 'flaky') { testFailures++; failCount.set(t.title, (failCount.get(t.title) ?? 0) + 1); }
    }
  }
  const filed = bugs.since(from);
  return {
    period, from: new Date(from).toISOString(), to: new Date(now).toISOString(),
    runs: inRange.length,
    passed: inRange.filter((r) => r.status === 'passed').length,
    failed: inRange.filter((r) => r.status === 'failed' || r.status === 'error').length,
    flaky: inRange.filter((r) => r.status === 'flaky').length,
    aborted: inRange.filter((r) => r.status === 'aborted' || r.status === 'interrupted').length,
    tests, testFailures, passRate: tests ? Math.round(((tests - testFailures) / tests) * 1000) / 10 : null,
    topFailures: [...failCount].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([title, count]) => ({ title, count })),
    bugs: { total: filed.length, critical: filed.filter((b) => b.severity === 'critical').length, major: filed.filter((b) => b.severity === 'major').length, minor: filed.filter((b) => b.severity === 'minor').length },
    prs: prsSince(from),
  };
}

let prsSince: (ts: number) => DigestStats['prs'] = () => ({ opened: 0, stories: [] });
/** workitems registers this (avoids an import cycle). */
export function setPrSource(fn: typeof prsSince) { prsSince = fn; }

export async function sendDigest(period: DigestPeriod, only?: ChatId): Promise<ChatResult[]> {
  const n = digestNotice(digestStats(period), config.publicUrl);
  if (only) return [await deliver(only, n)];
  return broadcast('digest', n);
}

const jobs: Cron[] = [];
/** (Re)creates digest schedules from the integration settings. Call after a chat integration changes. */
export function syncDigests() {
  while (jobs.length) jobs.pop()!.stop();
  for (const id of CHAT_IDS) {
    const c = channelCfg(id);
    if (!c.enabled || !c.events.includes('digest')) continue;
    for (const period of c.digests) {
      try {
        jobs.push(new Cron(digestCron(period, c.digestHour), { timezone: c.timezone, protect: true }, async () => {
          const r = await deliver(id, digestNotice(digestStats(period), config.publicUrl));
          if (r.error) console.warn(`[chat] ${period} digest to ${id}: ${r.error}`);
        }));
      } catch (e) {
        console.warn(`[chat] ${id} ${period} digest not scheduled: ${(e as Error).message}`);
      }
    }
  }
}

export function listChannels() {
  return CHAT_IDS.map((id) => {
    const i = integrations.get(id)!;
    const c = channelCfg(id);
    const problems = [!c.url ? `secret ${SECRET[id]} missing` : !validChatWebhook(id, c.url) ? 'webhook URL is not a valid host' : ''].filter(Boolean);
    return { id, name: i.name, enabled: i.enabled, ready: c.enabled && !problems.length, problems, secret: SECRET[id], settings: i.settings ?? {}, nextDigests: jobs.length };
  });
}

export function configureChannel(id: string, input: Record<string, unknown>) {
  if (!(CHAT_IDS as string[]).includes(id)) throw new Error(`Unknown chat channel ${id}`);
  const settings: Record<string, string> = {};
  if (input.events !== undefined) settings.events = parseEvents(String(input.events)).join(',');
  if (input.runs !== undefined) settings.runs = input.runs === 'all' ? 'all' : 'failed';
  if (input.digests !== undefined) settings.digests = parseDigests(String(input.digests)).join(',');
  if (input.digestHour !== undefined) {
    const h = Number(input.digestHour);
    if (!Number.isInteger(h) || h < 0 || h > 23) throw new Error('digestHour is 0-23');
    settings.digestHour = String(h);
  }
  if (input.timezone !== undefined) {
    const tz = String(input.timezone || 'UTC');
    try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { throw new Error(`Unknown timezone ${tz}`); }
    settings.timezone = tz;
  }
  integrations.update(id, { enabled: input.enabled === undefined ? undefined : !!input.enabled, settings });
  syncDigests();
  return listChannels().find((c) => c.id === id);
}

/** "Send test message" from the dialog: throws with the reason. */
export async function testChannel(id: string) {
  if (!(CHAT_IDS as string[]).includes(id)) throw new Error(`Unknown chat channel ${id}`);
  const r = await deliver(id as ChatId, { title: 'TestForge test message', subtitle: 'Notifications are wired up', tone: 'good', facts: [['Channel', id]], links: config.publicUrl ? [{ label: 'Open TestForge', url: `${config.publicUrl}/` }] : [] });
  if (!r.sent) throw new Error(r.error);
  return r;
}

runs.onFinish((run) => { try { notifyRunFinished(run); } catch (e) { console.warn(`[chat] ${(e as Error).message}`); } });
