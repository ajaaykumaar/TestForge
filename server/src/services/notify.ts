/**
 * Slack notifications for pull requests raised by TestForge.
 *
 * Integration `slack-pr` (Environments & CI → Integrations):
 *   - webhook: secret SLACK_PR_WEBHOOK_URL, falling back to SLACK_WEBHOOK_URL (the failure-alert hook)
 *   - settings.notifyUpdates  'true' → also post when an existing PR gets new commits
 *   - settings.mention        '@here', '@channel', Slack user ids (U…/W…) or user-group ids (S…)
 *
 * A Slack failure never fails the PR: the result is reported back as `notification`.
 * Message building is pure so it can be unit-tested.
 */
import { integrations, secrets } from './settings';

export interface PrNotice {
  repo: string;
  base: string;
  story: { key: string; title: string; sprint: string; epic: string; branch: string };
  pr: { number: number; url: string; draft: boolean; updated: boolean };
  files: string[];
  commitSha?: string;
  reviewers?: string[];
  /** TestForge user who raised it (from their access token name). */
  raisedBy?: string;
  lastRun?: { id: string; status: string; passed: number; failed: number; flaky: number; envName: string } | null;
  /** Public base URL of the control plane (TF_PUBLIC_URL), for "Open run" links. */
  publicUrl?: string;
}

export interface NotifyResult { sent: boolean; skipped?: string; error?: string }

/** Escapes text for Slack mrkdwn (only &, <, > are special). */
export const slackEscape = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** "@here, U0123ABC, S0456DEF" → "<!here> <@U0123ABC> <!subteam^S0456DEF>". Unknown tokens are dropped. */
export function formatMentions(raw = ''): string {
  return raw.split(/[\s,]+/).map((t) => t.trim()).filter(Boolean).map((t) => {
    const v = t.replace(/^@/, '');
    if (/^(here|channel)$/i.test(v)) return `<!${v.toLowerCase()}>`;
    if (/^[UW][A-Z0-9]{6,}$/.test(v)) return `<@${v}>`;
    if (/^S[A-Z0-9]{6,}$/.test(v)) return `<!subteam^${v}>`;
    return '';
  }).filter(Boolean).join(' ');
}

/** Only real Slack incoming/workflow webhooks over HTTPS: keeps a stored secret from turning into an SSRF. */
export function validWebhook(url: string | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'hooks.slack.com' && /^\/(services|triggers|workflows)\//.test(u.pathname);
  } catch {
    return false;
  }
}

const RUN_ICON: Record<string, string> = { passed: ':white_check_mark:', failed: ':x:', flaky: ':warning:', aborted: ':no_entry_sign:' };

export function buildPrMessage(n: PrNotice, mention = '') {
  const verb = n.pr.updated ? 'updated' : n.pr.draft ? 'opened as draft' : 'opened';
  const title = `${n.story.key}: ${n.story.title}`;
  const text = `PR #${n.pr.number} ${verb} for ${title} (${n.files.length} spec file(s))`; // notification/fallback text
  const run = n.lastRun
    ? `${RUN_ICON[n.lastRun.status] ?? ':grey_question:'} *${n.lastRun.status.toUpperCase()}*  ${n.lastRun.passed} passed · ${n.lastRun.failed} failed · ${n.lastRun.flaky} flaky  _(${slackEscape(n.lastRun.envName)})_`
    : ':grey_question: No TestForge run yet for this story';
  const specList = n.files.slice(0, 8).map((f) => `• \`${slackEscape(f)}\``).join('\n') + (n.files.length > 8 ? `\n• …and ${n.files.length - 8} more` : '');

  const buttons: Record<string, unknown>[] = [
    { type: 'button', text: { type: 'plain_text', text: 'Review PR' }, url: n.pr.url, style: 'primary' },
  ];
  if (n.lastRun && n.publicUrl) {
    buttons.push({ type: 'button', text: { type: 'plain_text', text: 'Open TestForge run' }, url: `${n.publicUrl.replace(/\/+$/, '')}/reports-coverage/ReportsCoverage.html?run=${encodeURIComponent(n.lastRun.id)}` });
  }

  const blocks: Record<string, unknown>[] = [
    { type: 'header', text: { type: 'plain_text', text: `${n.pr.updated ? '🔁' : '🧪'} Test PR ${verb}: ${n.story.key}`.slice(0, 150) } },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: `${mention ? mention + ' ' : ''}*<${n.pr.url}|#${n.pr.number} ${slackEscape(title)}>*\n\`${slackEscape(n.story.branch)}\` → \`${slackEscape(n.base)}\` in ${slackEscape(n.repo)}` },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Sprint*\n${slackEscape(n.story.sprint)}` },
        { type: 'mrkdwn', text: `*Epic*\n${slackEscape(n.story.epic)}` },
        { type: 'mrkdwn', text: `*Story*\n${slackEscape(n.story.key)}` },
        { type: 'mrkdwn', text: `*Reviewers*\n${n.reviewers?.length ? n.reviewers.map((r) => slackEscape(r)).join(', ') : '_not requested_'}` },
      ],
    },
    { type: 'section', text: { type: 'mrkdwn', text: `*Last run*  ${run}` } },
    { type: 'section', text: { type: 'mrkdwn', text: `*Specs (${n.files.length})*\n${specList}` } },
    { type: 'actions', elements: buttons },
    {
      type: 'context',
      elements: [{ type: 'mrkdwn', text: `${n.raisedBy ? `Raised by *${slackEscape(n.raisedBy)}* · ` : ''}AI-generated tests · delivered by pull request only${n.commitSha ? ` · commit \`${n.commitSha.slice(0, 7)}\`` : ''}` }],
    },
  ];
  return { text, blocks, unfurl_links: false };
}

/** Resolves the webhook for PR notices (dedicated secret first, then the general alerts hook). */
export function prWebhookUrl() {
  return secrets.value('SLACK_PR_WEBHOOK_URL') || secrets.value('SLACK_WEBHOOK_URL') || undefined;
}

export async function post(url: string, payload: unknown): Promise<NotifyResult> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { sent: false, error: `Slack responded ${res.status}: ${(await res.text()).slice(0, 200)}` };
    return { sent: true };
  } catch (e) {
    return { sent: false, error: `Slack request failed: ${(e as Error).message}` };
  }
}

export async function notifyPullRequest(n: PrNotice): Promise<NotifyResult> {
  const cfg = integrations.get('slack-pr');
  if (!cfg?.enabled) return { sent: false, skipped: 'Slack PR notifications are disabled' };
  if (n.pr.updated && cfg.settings?.notifyUpdates !== 'true') return { sent: false, skipped: 'PR updated; update notifications are off' };
  const url = prWebhookUrl();
  if (!url) return { sent: false, error: 'No webhook: add secret SLACK_PR_WEBHOOK_URL (or SLACK_WEBHOOK_URL)' };
  if (!validWebhook(url)) return { sent: false, error: 'Webhook must be an https://hooks.slack.com/… URL' };
  return post(url, buildPrMessage(n, formatMentions(cfg.settings?.mention)));
}

/** "Send test message" from the integration dialog. Throws so the UI can show the reason. */
export async function sendTestNotification(publicUrl?: string) {
  const url = prWebhookUrl();
  if (!url) throw new Error('Add secret SLACK_PR_WEBHOOK_URL (or SLACK_WEBHOOK_URL) first');
  if (!validWebhook(url)) throw new Error('Webhook must be an https://hooks.slack.com/… URL');
  const cfg = integrations.get('slack-pr');
  const sample: PrNotice = {
    repo: 'acme/web-e2e', base: 'main', publicUrl,
    story: { key: 'CHK-101', title: 'Promo codes (test message)', sprint: 'sprint-24', epic: 'CHK-12', branch: 'test/sprint-24/CHK-12/CHK-101-promo-codes' },
    pr: { number: 0, url: 'https://github.com', draft: false, updated: false },
    files: ['framework/tests/generated/CHK-101/promo-codes.spec.ts'],
    reviewers: ['qa-lead'],
    lastRun: { id: 'run_example', status: 'passed', passed: 4, failed: 0, flaky: 0, envName: 'Local Demo' },
  };
  const out = await post(url, buildPrMessage(sample, formatMentions(cfg?.settings?.mention)));
  if (!out.sent) throw new Error(out.error);
  return out;
}
