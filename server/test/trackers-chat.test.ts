import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  adfToText, checkJiraUrl, extractCriteria, githubEpicRef, githubItem, jiraBugBody, jiraItem, jiraSprint, markdownToAdf, sprintSlug,
} from '../src/lib/trackers';
import { digestCron, digestNotice, parseDigests, parseEvents, toGoogleChat, toTeams, validChatWebhook, type Notice } from '../src/lib/chat';
import { requiredPermission } from '../src/lib/security';

test('Jira URL: https on atlassian.net or an allow-listed host only', () => {
  assert.equal(checkJiraUrl('https://acme.atlassian.net/'), 'https://acme.atlassian.net');
  assert.throws(() => checkJiraUrl('http://acme.atlassian.net'), /https/);
  assert.throws(() => checkJiraUrl('https://evil.example.com'), /not allowed/);
  assert.throws(() => checkJiraUrl('https://acme.atlassian.net.evil.com'), /not allowed/);
  assert.throws(() => checkJiraUrl('https://u:p@acme.atlassian.net'), /credentials/);
  assert.equal(checkJiraUrl('https://jira.corp.local/jira', 'jira.corp.local'), 'https://jira.corp.local/jira');
});

test('ADF → text and acceptance criteria extraction', () => {
  const adf = { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'As a shopper I want promo codes.' }] },
    { type: 'heading', content: [{ type: 'text', text: 'Acceptance criteria' }] },
    { type: 'bulletList', content: [
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'SAVE20 takes 20% off' }] }] },
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Invalid codes show an error' }] }] },
    ] },
  ] };
  const text = adfToText(adf);
  assert.match(text, /- SAVE20 takes 20% off\n- Invalid codes/);
  assert.equal(extractCriteria(text), '- SAVE20 takes 20% off\n- Invalid codes show an error');
  assert.equal(extractCriteria('Given a cart\nWhen I apply SAVE20\nThen total drops'), 'Given a cart\nWhen I apply SAVE20\nThen total drops');
  assert.equal(extractCriteria('Just a description'), '');
  assert.equal(extractCriteria('## Acceptance Criteria\n1. one\n2. two\n## Notes\nignore'), '1. one\n2. two');
});

test('sprints: active Jira sprint wins; slugs fit branch names', () => {
  assert.equal(jiraSprint([{ name: 'Sprint 23', state: 'closed' }, { name: 'Sprint 24', state: 'active' }]), 'Sprint 24');
  assert.equal(jiraSprint([{ name: 'Sprint 25', state: 'future' }]), 'Sprint 25');
  assert.equal(jiraSprint(null), undefined);
  assert.equal(sprintSlug('CHK Sprint 24'), '24');
  assert.equal(sprintSlug('2026.12 Release'), '2026.12release');
  assert.equal(sprintSlug(undefined), 'backlog');
});

test('Jira and GitHub issues map to tracker items', () => {
  const j = jiraItem({ key: 'CHK-101', fields: { summary: 'Promo codes', issuetype: { name: 'Story' }, status: { name: 'To Do' }, parent: { key: 'CHK-12' }, description: 'AC: works', customfield_10020: [{ name: 'Sprint 24', state: 'active' }] } }, 'https://acme.atlassian.net', { sprintField: 'customfield_10020' });
  assert.deepEqual([j.key, j.type, j.epic, j.sprint, j.url, j.criteria], ['CHK-101', 'story', 'CHK-12', 'Sprint 24', 'https://acme.atlassian.net/browse/CHK-101', 'works']);
  const g = githubItem({ number: 42, title: 'Checkout', body: 'Epic: #7\nGiven x\nThen y', state: 'open', html_url: 'https://github.com/a/b/issues/42', milestone: { title: 'Sprint 9' } }, 'GH', 'story', 'GH-7');
  assert.deepEqual([g.key, g.epic, g.sprint, g.criteria], ['GH-42', 'GH-7', 'Sprint 9', 'Given x\nThen y']);
  assert.equal(githubEpicRef({ number: 1, title: '', state: 'open', html_url: '', labels: [{ name: 'epic:7' }] }), 7);
  assert.equal(githubEpicRef({ number: 1, title: '', state: 'open', html_url: '', body: 'Epic: #9' }), 9);
  assert.equal(githubEpicRef({ number: 1, title: '', state: 'open', html_url: '', body: 'no link' }), undefined);
});

test('bug bodies: ADF for Jira Cloud, markdown for Data Center', () => {
  const bug = { title: '[MAJOR]  HTTP 500\non /cart', markdown: '**Severity:** major\n\n**Steps**\n1. Open /cart\n2. Click Pay\n\n```\nstack\n```', labels: ['testforge', 'severity major'] };
  const cloud = jiraBugBody('CHK', 'Bug', bug, '3');
  assert.equal(cloud.fields.summary, '[MAJOR] HTTP 500 on /cart');
  assert.deepEqual(cloud.fields.labels, ['testforge', 'severity-major']);
  const doc = cloud.fields.description as ReturnType<typeof markdownToAdf>;
  assert.deepEqual(doc.content.map((c) => c.type), ['paragraph', 'paragraph', 'orderedList', 'codeBlock']);
  assert.equal(typeof jiraBugBody('CHK', 'Bug', bug, '2').fields.description, 'string');
});

test('chat webhooks: only Google Chat and Teams hosts over https', () => {
  assert.ok(validChatWebhook('gchat', 'https://chat.googleapis.com/v1/spaces/AAA/messages?key=k&token=t'));
  assert.ok(!validChatWebhook('gchat', 'https://chat.googleapis.com.evil.io/v1/spaces/AAA/messages'));
  assert.ok(!validChatWebhook('gchat', 'http://chat.googleapis.com/v1/spaces/AAA/messages'));
  assert.ok(validChatWebhook('teams', 'https://prod-01.westus.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke'));
  assert.ok(validChatWebhook('teams', 'https://default123.environment.api.powerplatform.com/powerautomate/automations/direct/x'));
  assert.ok(!validChatWebhook('teams', 'https://169.254.169.254/latest'));
  assert.ok(!validChatWebhook('teams', undefined));
});

test('events, digest periods and cron', () => {
  assert.deepEqual(parseEvents('pr, bug,nope,digest'), ['pr', 'bug', 'digest']);
  assert.deepEqual(parseDigests('weekly,yearly,daily'), ['weekly', 'daily']);
  assert.equal(digestCron('daily', 9), '0 9 * * *');
  assert.equal(digestCron('weekly', 30), '0 23 * * 1');
  assert.equal(digestCron('monthly', -1), '0 0 1 * *');
});

test('one notice renders as a Google Chat card and a Teams Adaptive Card', () => {
  const n: Notice = { title: 'Nightly: FAILED', subtitle: 'run_1', tone: 'attention', facts: [['Failed', '<2>']], lines: ['[chromium] cart'], links: [{ label: 'Open report', url: 'https://tf/r' }] };
  const g = toGoogleChat(n) as any;
  assert.match(g.text, /Nightly/);
  assert.equal(g.cardsV2[0].card.sections[0].widgets[0].decoratedText.text, '&lt;2&gt;');
  const t = toTeams(n) as any;
  assert.equal(t.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
  assert.equal(t.attachments[0].content.body[0].color, 'Attention');
  assert.equal(t.attachments[0].content.actions[0].url, 'https://tf/r');
  const d = digestNotice({ period: 'weekly', from: '2026-12-07T00:00:00Z', to: '2026-12-14T00:00:00Z', runs: 0, passed: 0, failed: 0, flaky: 0, aborted: 0, tests: 0, testFailures: 0, passRate: null, topFailures: [], bugs: { total: 0, critical: 0, major: 0, minor: 0 }, prs: { opened: 0, stories: [] } });
  assert.equal(d.title, 'Weekly QA report');
  assert.equal(d.tone, 'neutral');
});

test('permissions: import and file-bug need run; tracker/chat config needs admin', () => {
  assert.equal(requiredPermission('POST', '/api/trackers/jira/import'), 'run');
  assert.equal(requiredPermission('POST', '/api/runs/run_abc/findings/f-1/file'), 'run');
  assert.equal(requiredPermission('PATCH', '/api/trackers/jira'), 'admin');
  assert.equal(requiredPermission('PATCH', '/api/chat/teams'), 'admin');
  assert.equal(requiredPermission('POST', '/api/chat/digest'), 'admin');
  assert.equal(requiredPermission('GET', '/api/trackers/jira/epics'), 'view');
});
