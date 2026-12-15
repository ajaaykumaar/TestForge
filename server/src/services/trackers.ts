/**
 * Jira and GitHub Issues: list epics, import their stories into the Sprint → Epic → Story registry
 * (with acceptance criteria for AI authoring), and file exploratory findings as bugs.
 *
 * Credentials come only from the secrets vault and are sent only to the configured tracker host
 * (Jira: *.atlassian.net or TF_TRACKER_EXTRA_HOSTS; GitHub: the configured GitHub API URL).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from '../config';
import {
  checkJiraUrl, FIELD_RE, markdownToAdf, githubBugBody, githubEpicRef, githubItem, ISSUE_KEY_RE, jiraBugBody, jiraItem, labelNames,
  PROJECT_KEY_RE, REPO_RE, TRACKER_IDS, type BugInput, type TrackerId, type TrackerItem,
} from '../lib/trackers';
import { bugReport, findingsOf } from './findings';
import { bugs, type FiledBug } from './bugs';
import { notifyBug } from './chat';
import { githubSettings } from './github';
import { integrations, secrets } from './settings';
import { workItems } from './workitems';
import { runStep, type CheckStep, type StepResult } from '../lib/checks';

const EXTRA_HOSTS = () => process.env.TF_TRACKER_EXTRA_HOSTS ?? '';

/** Per-project board (Jira project key / GitHub repository) for calls made on behalf of a TestForge project. */
const scope = new AsyncLocalStorage<{ projectKey?: string; repo?: string }>();
export function withTrackerScope<T>(board: { projectKey?: string; repo?: string } | undefined, fn: () => Promise<T>): Promise<T> {
  return scope.run({ projectKey: board?.projectKey || undefined, repo: board?.repo || undefined }, fn);
}

export class TrackerError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

// ── Settings ────────────────────────────────────────────────────────
function jiraCfg() {
  const s = integrations.get('jira')?.settings ?? {};
  return {
    enabled: !!integrations.get('jira')?.enabled,
    baseUrl: s.baseUrl ?? '', project: scope.getStore()?.projectKey || (s.project ?? ''), email: s.email ?? '',
    deployment: (s.deployment === 'datacenter' ? 'datacenter' : 'cloud') as 'cloud' | 'datacenter',
    storyTypes: (s.storyTypes || 'Story').split(',').map((t) => t.trim()).filter(Boolean),
    bugType: s.bugType || 'Bug', sprintField: s.sprintField ?? '', criteriaField: s.criteriaField ?? '',
    token: secrets.value('JIRA_API_TOKEN'),
  };
}

function ghCfg() {
  const s = integrations.get('github-issues')?.settings ?? {};
  return {
    enabled: !!integrations.get('github-issues')?.enabled,
    repo: scope.getStore()?.repo || s.repo || githubSettings().repo,
    epicLabel: s.epicLabel || 'epic', storyLabel: s.storyLabel || 'story',
    keyPrefix: (s.keyPrefix || 'GH').toUpperCase(),
    bugLabels: (s.bugLabels || 'bug,testforge').split(',').map((l) => l.trim()).filter(Boolean),
    token: secrets.value('GITHUB_ISSUES_TOKEN') || secrets.value('GITHUB_TOKEN'),
  };
}

function problems(id: TrackerId): string[] {
  const out: string[] = [];
  if (id === 'jira') {
    const c = jiraCfg();
    if (!c.enabled) out.push('disabled');
    try { checkJiraUrl(c.baseUrl, EXTRA_HOSTS()); } catch (e) { out.push((e as Error).message); }
    if (!PROJECT_KEY_RE.test(c.project)) out.push('project key missing (e.g. CHK)');
    if (c.deployment === 'cloud' && !c.email) out.push('account email missing');
    if (!c.token) out.push('secret JIRA_API_TOKEN missing');
  } else {
    const c = ghCfg();
    if (!c.enabled) out.push('disabled');
    if (!REPO_RE.test(c.repo)) out.push('repository missing (owner/name)');
    if (!/^[A-Z][A-Z0-9]{1,9}$/.test(c.keyPrefix)) out.push('key prefix must be 2-10 capital letters/digits');
    if (!c.token) out.push('secret GITHUB_ISSUES_TOKEN (or GITHUB_TOKEN) missing');
  }
  return out;
}

export function listTrackers() {
  return TRACKER_IDS.map((id) => {
    const i = integrations.get(id)!;
    const p = problems(id);
    return { id, name: i.name, enabled: i.enabled, ready: !p.length, problems: p, settings: i.settings ?? {} };
  });
}

export function configureTracker(id: string, input: Record<string, unknown>) {
  if (!TRACKER_IDS.includes(id as TrackerId)) throw new TrackerError(`Unknown tracker ${id}`, 404);
  const str = (k: string) => (input[k] === undefined ? undefined : String(input[k]).trim());
  const settings: Record<string, string> = {};
  const set = (k: string, v: string | undefined, ok: (v: string) => boolean, msg: string) => {
    if (v === undefined) return;
    if (v !== '' && !ok(v)) throw new TrackerError(msg);
    settings[k] = v;
  };
  if (id === 'jira') {
    const base = str('baseUrl');
    if (base !== undefined) settings.baseUrl = base ? checkJiraUrl(base, EXTRA_HOSTS()) : '';
    set('project', str('project')?.toUpperCase(), (v) => PROJECT_KEY_RE.test(v), 'Project key looks like CHK');
    set('email', str('email'), (v) => /^[^\s@]+@[^\s@]+$/.test(v), 'Enter the Atlassian account email');
    set('deployment', str('deployment'), (v) => v === 'cloud' || v === 'datacenter', 'deployment is cloud or datacenter');
    set('storyTypes', str('storyTypes'), (v) => /^[\w -]{1,40}(,[\w -]{1,40}){0,5}$/.test(v), 'Story issue types: comma-separated names');
    set('bugType', str('bugType'), (v) => /^[\w -]{1,40}$/.test(v), 'Bug issue type name');
    set('sprintField', str('sprintField'), (v) => FIELD_RE.test(v), 'Sprint field id looks like customfield_10020');
    set('criteriaField', str('criteriaField'), (v) => FIELD_RE.test(v), 'Acceptance-criteria field id looks like customfield_10035');
  } else {
    set('repo', str('repo'), (v) => REPO_RE.test(v), 'Repository is owner/name');
    set('epicLabel', str('epicLabel'), (v) => /^[^,]{1,50}$/.test(v), 'Epic label');
    set('storyLabel', str('storyLabel'), (v) => /^[^,]{1,50}$/.test(v), 'Story label');
    set('keyPrefix', str('keyPrefix')?.toUpperCase(), (v) => /^[A-Z][A-Z0-9]{1,9}$/.test(v), 'Key prefix: 2-10 capital letters/digits, e.g. GH');
    set('bugLabels', str('bugLabels'), (v) => /^[^,]{1,50}(,[^,]{1,50}){0,9}$/.test(v), 'Bug labels: comma-separated');
  }
  integrations.update(id, { enabled: input.enabled === undefined ? undefined : !!input.enabled, settings });
  return listTrackers().find((t) => t.id === id);
}

function ready(id: string) {
  if (!TRACKER_IDS.includes(id as TrackerId)) throw new TrackerError(`Unknown tracker ${id}`, 404);
  const p = problems(id as TrackerId);
  if (p.length) throw new TrackerError(`${integrations.get(id)!.name} is not ready: ${p.join('; ')}. An admin configures it under Settings › Jira & GitHub.`);
  return id as TrackerId;
}

// ── HTTP ────────────────────────────────────────────────────────────
async function jira<T>(method: string, route: string, body?: unknown): Promise<T> {
  const c = jiraCfg();
  const base = checkJiraUrl(c.baseUrl, EXTRA_HOSTS());
  const auth = c.deployment === 'cloud' ? `Basic ${Buffer.from(`${c.email}:${c.token}`).toString('base64')}` : `Bearer ${c.token}`;
  const res = await fetch(`${base}${route}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: { Authorization: auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({})) as any;
  if (!res.ok) {
    const msg = data?.errorMessages?.join('; ') || Object.values(data?.errors ?? {}).join('; ') || res.statusText;
    throw new TrackerError(`Jira ${method} ${route.split('?')[0]} → ${res.status}: ${msg}`, res.status === 401 || res.status === 403 ? 502 : res.status === 404 ? 404 : 502);
  }
  return data as T;
}

async function gh<T>(method: string, route: string, body?: unknown): Promise<T> {
  const c = ghCfg();
  const res = await fetch(`${config.github.apiUrl}/repos/${c.repo}${route}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: {
      Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'testforge-qa',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({})) as any;
  if (!res.ok) throw new TrackerError(`GitHub ${method} ${route.split('?')[0]} → ${res.status}: ${data?.message ?? res.statusText}`, res.status === 404 ? 404 : 502);
  return data as T;
}

const jiraApi = () => (jiraCfg().deployment === 'cloud' ? '3' : '2') as '2' | '3';

async function jiraSearch(jql: string, fields: string[], max = 2000): Promise<{ key: string; fields: Record<string, unknown> }[]> {
  const v = jiraApi();
  // Cloud: the enhanced /search/jql endpoint (token paging; the old /search is retired); Data Center: /search (startAt paging).
  const route = v === '3' ? '/rest/api/3/search/jql' : '/rest/api/2/search';
  const all: { key: string; fields: Record<string, unknown> }[] = [];
  let nextPageToken: string | undefined;
  for (let page = 0; page < 40 && all.length < max; page++) {
    const body = v === '3' ? { jql, fields, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) } : { jql, fields, maxResults: 100, startAt: all.length };
    const out = await jira<{ issues: { key: string; fields: Record<string, unknown> }[]; nextPageToken?: string; isLast?: boolean; total?: number }>('POST', route, body);
    all.push(...(out.issues ?? []));
    if (v === '3') { if (out.isLast !== false || !out.nextPageToken) break; nextPageToken = out.nextPageToken; }
    else if (!out.issues?.length || all.length >= (out.total ?? 0)) break;
  }
  return all.slice(0, max);
}

/** GitHub list endpoints, all pages (100 per page, capped). */
async function ghAll<T>(route: string, maxPages = 20): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const items = await gh<T[]>('GET', `${route}${route.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

const jqlString = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;

// ── Epics & stories ─────────────────────────────────────────────────
export async function listEpics(id: string, opts: { includeDone?: boolean } = {}): Promise<TrackerItem[]> {
  const t = ready(id);
  if (t === 'jira') {
    const c = jiraCfg();
    const base = checkJiraUrl(c.baseUrl, EXTRA_HOSTS());
    const issues = await jiraSearch(`project = ${jqlString(c.project)} AND issuetype = Epic${opts.includeDone ? '' : ' AND statusCategory != Done'} ORDER BY updated DESC`, ['summary', 'status', 'issuetype', 'description', 'assignee']);
    return issues.map((i) => jiraItem(i, base));
  }
  const c = ghCfg();
  const issues = await ghAll<any>(`/issues?state=${opts.includeDone ? 'all' : 'open'}&labels=${encodeURIComponent(c.epicLabel)}`);
  return issues.filter((i) => !i.pull_request).map((i) => githubItem(i, c.keyPrefix, 'epic'));
}

export async function listStories(id: string, epicKey: string): Promise<TrackerItem[]> {
  const t = ready(id);
  const epic = epicKey.toUpperCase();
  if (!ISSUE_KEY_RE.test(epic)) throw new TrackerError('Epic key looks like CHK-12');
  if (t === 'jira') {
    const c = jiraCfg();
    const base = checkJiraUrl(c.baseUrl, EXTRA_HOSTS());
    const types = c.storyTypes.map(jqlString).join(', ');
    const fields = ['summary', 'status', 'issuetype', 'description', 'parent', 'assignee', ...(c.sprintField ? [c.sprintField] : []), ...(c.criteriaField ? [c.criteriaField] : [])];
    const issues = await jiraSearch(`parent = ${jqlString(epic)} AND issuetype in (${types}) ORDER BY rank ASC`, fields);
    return issues.map((i) => ({ ...jiraItem(i, base, { sprintField: c.sprintField, criteriaField: c.criteriaField }), epic }));
  }
  const c = ghCfg();
  const [prefix, num] = epic.split('-');
  if (prefix !== c.keyPrefix) throw new TrackerError(`GitHub epic keys use the prefix ${c.keyPrefix}-`);
  const n = Number(num);
  // Sub-issues of the epic issue, plus story-labelled issues that point at it ("epic:12" label or "Epic: #12").
  const subs = await ghAll<any>(`/issues/${n}/sub_issues`, 5).catch(() => [] as any[]);
  const labelled = await ghAll<any>(`/issues?state=open&labels=${encodeURIComponent(c.storyLabel)}`);
  const byNumber = new Map<number, any>();
  for (const i of subs) if (!i.pull_request) byNumber.set(i.number, i);
  for (const i of labelled) if (!i.pull_request && githubEpicRef(i) === n) byNumber.set(i.number, i);
  return [...byNumber.values()]
    .filter((i) => !labelNames(i).includes(c.epicLabel))
    .map((i) => githubItem(i, c.keyPrefix, 'story', epic));
}

/**
 * Registers the chosen stories (fetched again from the tracker, never trusted from the client) in the
 * Sprint → Epic → Story registry. Branches are created on GitHub only when createBranches is set.
 */
export async function importStories(id: string, input: { epic: string; stories?: string[]; sprint?: string; createBranches?: boolean; project?: string }) {
  const all = await listStories(id, String(input.epic ?? ''));
  const wanted = input.stories?.length ? new Set(input.stories.map((s) => String(s).toUpperCase())) : null;
  const chosen = all.filter((s) => !wanted || wanted.has(s.key));
  if (!chosen.length) throw new TrackerError('No matching stories to import');
  const sprintOverride = input.sprint ? String(input.sprint).slice(0, 40) : undefined;
  return workItems.importStories(chosen.map((s) => ({ ...s, sprint: sprintOverride ?? s.sprint })), { tracker: id as TrackerId, createBranches: !!input.createBranches, project: input.project });
}

/** Imports every epic's stories in one go (all pages). Done epics only when asked. */
export async function importAll(id: string, input: { project?: string; includeDone?: boolean; createBranches?: boolean }) {
  const epics = await listEpics(id, { includeDone: input.includeDone });
  const perEpic: { epic: string; title: string; stories: number; error?: string }[] = [];
  let imported = 0;
  for (const e of epics) {
    try {
      const stories = await listStories(id, e.key);
      if (stories.length) {
        const r = await workItems.importStories(stories, { tracker: id as TrackerId, createBranches: !!input.createBranches, project: input.project });
        imported += r.imported;
      }
      perEpic.push({ epic: e.key, title: e.title, stories: stories.length });
    } catch (err) { perEpic.push({ epic: e.key, title: e.title, stories: 0, error: (err as Error).message }); }
  }
  return { epics: epics.length, imported, perEpic };
}

// ── Bugs from exploratory findings ──────────────────────────────────
export const filedBugs = (runId: string) => bugs.forRun(runId);

// ── Generic issue operations (defects, ticket closing, assignment) ──
export const trackerReady = (id: string) => ready(id);

/** GitHub keys are <prefix>-<number>; returns the issue number or throws. */
function ghNumber(key: string) {
  const c = ghCfg();
  const m = new RegExp(`^${c.keyPrefix}-(\\d{1,7})$`).exec(key.toUpperCase());
  if (!m) throw new TrackerError(`${key} is not a GitHub issue key (${c.keyPrefix}-<number>)`);
  return Number(m[1]);
}
const jiraKey = (key: string) => {
  if (!ISSUE_KEY_RE.test(key.toUpperCase())) throw new TrackerError(`${key} is not a Jira issue key (ABC-123)`);
  return key.toUpperCase();
};

/** Creates a bug (or any issue) in the tracker. */
export async function createIssue(trackerId: string, bug: BugInput): Promise<{ key: string; url: string }> {
  const t = ready(trackerId);
  if (t === 'jira') {
    const c = jiraCfg();
    const out = await jira<{ key: string }>('POST', `/rest/api/${jiraApi()}/issue`, jiraBugBody(c.project, c.bugType, bug, jiraApi()));
    return { key: out.key, url: `${checkJiraUrl(c.baseUrl, EXTRA_HOSTS())}/browse/${out.key}` };
  }
  const c = ghCfg();
  const out = await gh<{ number: number; html_url: string }>('POST', '/issues', githubBugBody({ ...bug, labels: [...new Set([...c.bugLabels, ...bug.labels])] }));
  return { key: `${c.keyPrefix}-${out.number}`, url: out.html_url };
}

export async function commentIssue(trackerId: string, key: string, markdown: string) {
  const t = ready(trackerId);
  if (t === 'jira') {
    const body = jiraApi() === '3' ? { body: markdownToAdf(markdown) } : { body: markdown };
    await jira('POST', `/rest/api/${jiraApi()}/issue/${jiraKey(key)}/comment`, body);
  } else {
    await gh('POST', `/issues/${ghNumber(key)}/comments`, { body: markdown.slice(0, 60000) });
  }
}

/** Current status, normalised to a category: todo | in-progress | done. */
export async function issueStatus(trackerId: string, key: string): Promise<{ status: string; category: 'todo' | 'in-progress' | 'done'; assignee?: string }> {
  const t = ready(trackerId);
  if (t === 'jira') {
    const out = await jira<{ fields: { status?: { name: string; statusCategory?: { key: string } }; assignee?: { displayName?: string } } }>('GET', `/rest/api/${jiraApi()}/issue/${jiraKey(key)}?fields=status,assignee`);
    const cat = out.fields.status?.statusCategory?.key;
    return { status: out.fields.status?.name ?? 'Unknown', category: cat === 'done' ? 'done' : cat === 'indeterminate' ? 'in-progress' : 'todo', assignee: out.fields.assignee?.displayName };
  }
  const out = await gh<{ state: string; state_reason?: string; assignee?: { login: string } }>('GET', `/issues/${ghNumber(key)}`);
  return { status: out.state === 'closed' ? `closed${out.state_reason ? ` (${out.state_reason})` : ''}` : 'open', category: out.state === 'closed' ? 'done' : 'todo', assignee: out.assignee?.login };
}

/**
 * Moves an issue to done (close) or back to open / in progress, with an optional evidence comment.
 * Jira: the first available transition whose target status category matches; GitHub: close / reopen.
 */
export async function transitionIssue(trackerId: string, key: string, to: 'done' | 'in-progress' | 'todo', comment?: string) {
  const t = ready(trackerId);
  if (comment) await commentIssue(t, key, comment);
  if (t === 'jira') {
    const k = jiraKey(key);
    const { transitions } = await jira<{ transitions: { id: string; name: string; to: { name: string; statusCategory?: { key: string } } }[] }>('GET', `/rest/api/${jiraApi()}/issue/${k}/transitions`);
    const want = to === 'done' ? 'done' : to === 'in-progress' ? 'indeterminate' : 'new';
    const tr = transitions.find((x) => x.to.statusCategory?.key === want);
    if (!tr) throw new TrackerError(`No Jira transition from the current status of ${k} to a "${to}" status. Available: ${transitions.map((x) => x.name).join(', ') || 'none'}`);
    await jira('POST', `/rest/api/${jiraApi()}/issue/${k}/transitions`, { transition: { id: tr.id } });
    return { key: k, status: tr.to.name };
  }
  const n = ghNumber(key);
  await gh('PATCH', `/issues/${n}`, to === 'done' ? { state: 'closed', state_reason: 'completed' } : { state: 'open' });
  return { key, status: to === 'done' ? 'closed' : 'open' };
}

/**
 * Assigns a story on the board. Jira wants the person's accountId (Cloud) or user name (Data Center);
 * GitHub wants a login. Pass null to unassign.
 */
export async function assignIssue(trackerId: string, key: string, who: string | null, comment?: string) {
  const t = ready(trackerId);
  if (t === 'jira') {
    const k = jiraKey(key);
    const body = jiraCfg().deployment === 'datacenter' ? { name: who } : { accountId: who };
    await jira('PUT', `/rest/api/${jiraApi()}/issue/${k}/assignee`, body);
    if (comment) await commentIssue(t, k, comment);
    return { key: k, assignee: who };
  }
  const n = ghNumber(key);
  const cur = await gh<{ assignees?: { login: string }[] }>('GET', `/issues/${n}`);
  const old = (cur.assignees ?? []).map((a) => a.login).filter((l) => l !== who);
  if (old.length) await gh('DELETE', `/issues/${n}/assignees`, { assignees: old });
  if (who) await gh('POST', `/issues/${n}/assignees`, { assignees: [who] });
  if (comment) await commentIssue(t, key, comment);
  return { key, assignee: who };
}

export async function fileBug(trackerId: string, runId: string, findingId: string, actor: string) {
  const t = ready(trackerId);
  const already = bugs.find(runId, findingId, t);
  if (already) return { ...already, duplicate: true };
  const data = findingsOf(runId);
  const f = data.findings.find((x) => x.id === findingId);
  if (!f) throw new TrackerError('Finding not found', 404);
  const bug: BugInput = {
    title: `[${f.severity.toUpperCase()}] ${f.title}`,
    markdown: bugReport(runId, f, data.env.name, config.publicUrl) + `\n\nFiled from TestForge by ${actor}.`,
    labels: ['testforge', 'exploratory', `severity-${f.severity}`],
  };
  let key: string; let url: string;
  if (t === 'jira') {
    const c = jiraCfg();
    const out = await jira<{ key: string }>('POST', `/rest/api/${jiraApi()}/issue`, jiraBugBody(c.project, c.bugType, bug, jiraApi()));
    key = out.key; url = `${checkJiraUrl(c.baseUrl, EXTRA_HOSTS())}/browse/${out.key}`;
  } else {
    const c = ghCfg();
    const out = await gh<{ number: number; html_url: string }>('POST', '/issues', githubBugBody({ ...bug, labels: [...new Set([...c.bugLabels, ...bug.labels])] }));
    key = `${c.keyPrefix}-${out.number}`; url = out.html_url;
  }
  const rec: FiledBug = { runId, findingId, tracker: t, key, url, severity: f.severity, by: actor, at: new Date().toISOString() };
  bugs.add(rec);
  const notification = await notifyBug({ key, url, title: bug.title, severity: f.severity, kind: f.kind, page: f.url, env: data.env.name, runId, by: actor });
  return { ...rec, duplicate: false, notification };
}

// ── Connection check ────────────────────────────────────────────────

/**
 * Settings › Test connection: read-only calls that show what works (sign-in, project, issue types, permissions,
 * labels) and what is missing. Nothing is created or changed on the board.
 */
export async function checkTracker(id: string): Promise<CheckStep[]> {
  if (!TRACKER_IDS.includes(id as TrackerId)) throw new TrackerError(`Unknown tracker ${id}`, 404);
  const missing = problems(id as TrackerId).filter((p) => p !== 'disabled');
  if (missing.length) return [{ label: 'Settings', level: 'fail', detail: missing.join('; ') }];
  const steps: CheckStep[] = [];
  const step = (label: string, fn: () => Promise<StepResult | void>) => runStep(steps, label, fn);
  if (id === 'jira') {
    const c = jiraCfg();
    const v = jiraApi();
    if (!(await step('Sign in', async () => {
      const me = await jira<{ displayName?: string; emailAddress?: string; name?: string }>('GET', `/rest/api/${v}/myself`);
      return { detail: `as ${me.displayName ?? me.name ?? me.emailAddress ?? 'unknown'}` };
    }))) return steps;
    let types: string[] = [];
    if (!(await step(`Project ${c.project}`, async () => {
      const p = await jira<{ name?: string; issueTypes?: { name: string }[] }>('GET', `/rest/api/${v}/project/${encodeURIComponent(c.project)}`);
      types = (p.issueTypes ?? []).map((t) => t.name);
      return { detail: p.name };
    }))) return steps;
    const lower = new Set(types.map((t) => t.toLowerCase()));
    const absent = [...c.storyTypes, c.bugType].filter((t) => !lower.has(t.toLowerCase()));
    steps.push(absent.length
      ? { label: 'Issue types', level: absent.includes(c.bugType) ? 'fail' : 'warn', detail: `${absent.join(', ')} not in ${c.project} (it has ${types.join(', ') || 'none'})` }
      : { label: 'Issue types', level: 'ok', detail: [...c.storyTypes, c.bugType].join(', ') });
    await step('Permissions', async () => {
      const want = ['BROWSE_PROJECTS', 'CREATE_ISSUES', 'ADD_COMMENTS', 'TRANSITION_ISSUES', 'ASSIGN_ISSUES'];
      const r = await jira<{ permissions: Record<string, { havePermission: boolean }> }>('GET', `/rest/api/${v}/mypermissions?projectKey=${encodeURIComponent(c.project)}&permissions=${want.join(',')}`);
      const lacking = want.filter((k) => r.permissions?.[k] && !r.permissions[k].havePermission);
      if (lacking.includes('BROWSE_PROJECTS') || lacking.includes('CREATE_ISSUES')) throw new Error(`missing ${lacking.join(', ')}`);
      return lacking.length ? { level: 'warn', detail: `missing ${lacking.join(', ')} (sign-off and assignment will fail)` } : { detail: 'browse, create, comment, transition, assign' };
    });
    const fields = [['Sprint field', c.sprintField], ['Acceptance-criteria field', c.criteriaField]].filter(([, f]) => f);
    if (fields.length) {
      await step('Custom fields', async () => {
        const all = await jira<{ id: string; name: string }[]>('GET', `/rest/api/${v}/field`);
        const unknown = fields.filter(([, f]) => !all.some((x) => x.id === f));
        if (unknown.length) return { level: 'warn', detail: unknown.map(([l, f]) => `${l} ${f} does not exist`).join('; ') };
        return { detail: fields.map(([, f]) => `${f} (${all.find((x) => x.id === f)!.name})`).join(', ') };
      });
    }
  } else {
    const c = ghCfg();
    if (!(await step(`Repository ${c.repo}`, async () => {
      const r = await gh<{ full_name: string; private: boolean; has_issues: boolean; permissions?: { push?: boolean; triage?: boolean } }>('GET', '');
      if (!r.has_issues) throw new Error('Issues are turned off for this repository');
      const write = r.permissions ? r.permissions.push || r.permissions.triage : undefined;
      if (write === false) return { level: 'warn', detail: `${r.full_name}: read only (bugs and sign-off need Issues: write)` };
      return { detail: `${r.full_name}${r.private ? ' (private)' : ''}` };
    }))) return steps;
    for (const [what, label] of [['Epic label', c.epicLabel], ['Story label', c.storyLabel]] as const) {
      await step(what, async () => {
        try { await gh('GET', `/labels/${encodeURIComponent(label)}`); return { detail: label }; } catch (e) {
          if ((e as TrackerError).status === 404) return { level: 'warn', detail: `"${label}" does not exist yet: nothing will be imported until issues carry it` };
          throw e;
        }
      });
    }
  }
  return steps;
}
