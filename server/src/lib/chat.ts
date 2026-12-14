/**
 * Google Chat and Microsoft Teams message builders (pure, unit-tested).
 * One neutral "Notice" shape is rendered as a Google Chat cardsV2 message or a Teams Adaptive Card.
 */

export type ChatId = 'gchat' | 'teams';
export const CHAT_IDS: ChatId[] = ['gchat', 'teams'];
export type ChatEvent = 'pr' | 'bug' | 'run' | 'digest' | 'device';
export const CHAT_EVENTS: ChatEvent[] = ['pr', 'bug', 'run', 'digest', 'device'];
export type DigestPeriod = 'daily' | 'weekly' | 'monthly';
export const DIGEST_PERIODS: DigestPeriod[] = ['daily', 'weekly', 'monthly'];

export interface Notice {
  title: string;
  subtitle?: string;
  tone: 'good' | 'warning' | 'attention' | 'neutral';
  facts: [string, string][];
  lines?: string[];
  links: { label: string; url: string }[];
}

/** Only real Google Chat / Teams (Workflows or legacy connector) webhooks over HTTPS: a stored URL can't become an SSRF. */
export function validChatWebhook(id: ChatId, raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    if (id === 'gchat') return u.hostname === 'chat.googleapis.com' && /^\/v1\/spaces\/[^/]+\/messages$/.test(u.pathname);
    return /(^|\.)logic\.azure\.com$/.test(u.hostname)
      || /(^|\.)environment\.api\.powerplatform\.com$/.test(u.hostname)
      || /(^|\.)webhook\.office\.com$/.test(u.hostname);
  } catch {
    return false;
  }
}

export function parseEvents(raw = ''): ChatEvent[] {
  return raw.split(/[\s,]+/).filter((e): e is ChatEvent => (CHAT_EVENTS as string[]).includes(e));
}
export function parseDigests(raw = ''): DigestPeriod[] {
  return raw.split(/[\s,]+/).filter((e): e is DigestPeriod => (DIGEST_PERIODS as string[]).includes(e));
}

/** Cron for a digest at `hour` (0-23): daily, Mondays, or the 1st of the month. */
export function digestCron(period: DigestPeriod, hour: number) {
  const h = Math.min(23, Math.max(0, Math.floor(hour)));
  return period === 'daily' ? `0 ${h} * * *` : period === 'weekly' ? `0 ${h} * * 1` : `0 ${h} 1 * *`;
}

export const PERIOD_MS: Record<DigestPeriod, number> = { daily: 86_400_000, weekly: 7 * 86_400_000, monthly: 30 * 86_400_000 };

const ICON: Record<Notice['tone'], string> = { good: '✅', warning: '⚠️', attention: '❌', neutral: 'ℹ️' };
const gEsc = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function toGoogleChat(n: Notice) {
  const widgets: Record<string, unknown>[] = n.facts.map(([k, v]) => ({ decoratedText: { topLabel: k, text: gEsc(v), wrapText: true } }));
  if (n.lines?.length) widgets.push({ textParagraph: { text: n.lines.map(gEsc).join('<br>') } });
  if (n.links.length) widgets.push({ buttonList: { buttons: n.links.map((l) => ({ text: l.label, onClick: { openLink: { url: l.url } } })) } });
  return {
    text: `${ICON[n.tone]} ${n.title}`,
    cardsV2: [{ cardId: 'testforge', card: { header: { title: `${ICON[n.tone]} ${n.title}`.slice(0, 200), subtitle: n.subtitle?.slice(0, 200) }, sections: [{ widgets }] } }],
  };
}

export function toTeams(n: Notice) {
  const body: Record<string, unknown>[] = [
    { type: 'TextBlock', text: `${ICON[n.tone]} ${n.title}`, weight: 'Bolder', size: 'Medium', wrap: true, color: n.tone === 'neutral' ? 'Default' : n.tone === 'good' ? 'Good' : n.tone === 'warning' ? 'Warning' : 'Attention' },
  ];
  if (n.subtitle) body.push({ type: 'TextBlock', text: n.subtitle, isSubtle: true, spacing: 'None', wrap: true });
  if (n.facts.length) body.push({ type: 'FactSet', facts: n.facts.map(([title, value]) => ({ title, value })) });
  if (n.lines?.length) body.push({ type: 'TextBlock', text: n.lines.map((l) => `- ${l}`).join('\n'), wrap: true });
  return {
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4', body,
        actions: n.links.map((l) => ({ type: 'Action.OpenUrl', title: l.label, url: l.url })),
      },
    }],
  };
}

export const render = (id: ChatId, n: Notice) => (id === 'gchat' ? toGoogleChat(n) : toTeams(n));

// ── Notices ─────────────────────────────────────────────────────────
const reportUrl = (base: string | undefined, runId: string) => (base ? [{ label: 'Open report', url: `${base}/reports-coverage/ReportsCoverage.html?run=${encodeURIComponent(runId)}` }] : []);

export function prNotice(p: { repo: string; number: number; url: string; updated: boolean; draft: boolean; story: { key: string; title: string; sprint: string; epic: string }; files: number; raisedBy?: string; lastRun?: { status: string; passed: number; failed: number; flaky: number } | null }): Notice {
  return {
    title: `Test PR #${p.number} ${p.updated ? 'updated' : p.draft ? 'opened as draft' : 'opened'}: ${p.story.key} ${p.story.title}`,
    subtitle: p.repo,
    tone: 'neutral',
    facts: [
      ['Sprint', p.story.sprint], ['Epic', p.story.epic], ['Story', p.story.key], ['Spec files', String(p.files)],
      ['Last run', p.lastRun ? `${p.lastRun.status.toUpperCase()} · ${p.lastRun.passed} passed, ${p.lastRun.failed} failed, ${p.lastRun.flaky} flaky` : 'none yet'],
      ...(p.raisedBy ? [['Raised by', p.raisedBy] as [string, string]] : []),
    ],
    links: [{ label: 'Review PR', url: p.url }],
  };
}

export function bugNotice(b: { key: string; url: string; title: string; severity: string; kind: string; page: string; env: string; runId: string; by: string }, publicUrl?: string): Notice {
  return {
    title: `Bug ${b.key} filed: ${b.title}`,
    subtitle: `Exploratory testing · ${b.env}`,
    tone: b.severity === 'critical' ? 'attention' : 'warning',
    facts: [['Severity', b.severity], ['Type', b.kind], ['Page', b.page], ['Filed by', b.by]],
    links: [{ label: `Open ${b.key}`, url: b.url }, ...reportUrl(publicUrl, b.runId)],
  };
}

export function runNotice(r: { id: string; label: string; status: string; env: string; durationMs?: number; counts: { passed: number; failed: number; flaky: number; skipped?: number }; failures?: string[]; actor?: string }, publicUrl?: string): Notice {
  const tone: Notice['tone'] = r.status === 'passed' ? 'good' : r.status === 'flaky' ? 'warning' : r.status === 'aborted' ? 'neutral' : 'attention';
  return {
    title: `${r.label}: ${r.status.toUpperCase()}`,
    subtitle: `${r.id} · ${r.env}`,
    tone,
    facts: [
      ['Passed', String(r.counts.passed)], ['Failed', String(r.counts.failed)], ['Flaky', String(r.counts.flaky)],
      ['Duration', r.durationMs ? `${Math.round(r.durationMs / 1000)}s` : '-'], ...(r.actor ? [['Started by', r.actor] as [string, string]] : []),
    ],
    lines: r.failures?.slice(0, 8),
    links: reportUrl(publicUrl, r.id),
  };
}

export interface DigestStats {
  period: DigestPeriod; from: string; to: string;
  runs: number; passed: number; failed: number; flaky: number; aborted: number;
  tests: number; testFailures: number; passRate: number | null;
  topFailures: { title: string; count: number }[];
  bugs: { total: number; critical: number; major: number; minor: number };
  prs: { opened: number; stories: string[] };
}

export function digestNotice(s: DigestStats, publicUrl?: string): Notice {
  const label = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }[s.period];
  const tone: Notice['tone'] = s.runs === 0 ? 'neutral' : s.failed ? 'attention' : s.flaky ? 'warning' : 'good';
  return {
    title: `${label} QA report`,
    subtitle: `${s.from.slice(0, 10)} → ${s.to.slice(0, 10)}`,
    tone,
    facts: [
      ['Runs', `${s.runs} (${s.passed} passed, ${s.failed} failed, ${s.flaky} flaky, ${s.aborted} aborted)`],
      ['Test pass rate', s.passRate === null ? '-' : `${s.passRate}% of ${s.tests} test results`],
      ['Bugs filed', `${s.bugs.total} (${s.bugs.critical} critical, ${s.bugs.major} major, ${s.bugs.minor} minor)`],
      ['Test PRs', `${s.prs.opened}${s.prs.stories.length ? ` · ${s.prs.stories.slice(0, 6).join(', ')}` : ''}`],
    ],
    lines: s.topFailures.length ? ['Most frequent failures:', ...s.topFailures.slice(0, 5).map((f) => `${f.title} (×${f.count})`)] : undefined,
    links: publicUrl ? [{ label: 'Open TestForge', url: `${publicUrl}/` }] : [],
  };
}

export function adminNotice(a: { title: string; body: string; link?: string }): Notice {
  return { title: a.title, subtitle: 'Admin notice', tone: 'neutral', facts: [], lines: a.body.split('\n').filter(Boolean).slice(0, 12), links: a.link ? [{ label: 'Open', url: a.link }] : [] };
}
