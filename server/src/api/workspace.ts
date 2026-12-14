/**
 * /api/projects/:pid — backlog (epics and stories from Jira / GitHub Issues on the project's board), import,
 * the in-app AI assistant, and "My tasks" for the signed-in person.
 */
import express from 'express';
import { h, actorName, principal, HttpError } from '../lib/http';
import { listEpics, listStories, importStories, importAll, listTrackers, withTrackerScope } from '../services/trackers';
import { workItems } from '../services/workitems';
import { testCases } from '../services/testcases';
import { defects } from '../services/defects';
import { assistantReply } from '../services/assistant';
import { users } from '../services/users';
import { projectOf, projectScope } from './core';
import { isMobile, type Project } from '../services/projects';
import { agents } from '../services/agents';
import { runs, runSummary } from '../services/runs';
import { environments } from '../services/settings';
import { findingsOf } from '../services/findings';

export const workspaceApi = express.Router({ mergeParams: true });
workspaceApi.use(projectScope);

/** The project's tracker: its own board setting, else the first ready tracker. */
function boardOf(p: Project, requested?: unknown) {
  const ts = listTrackers();
  const id = typeof requested === 'string' && requested ? requested : p.tracker.kind ?? ts.find((t) => t.ready)?.id;
  if (!id) throw new HttpError(400, 'No tracker is linked. An admin links Jira or GitHub Issues under Settings › Integrations.');
  return { id, board: { projectKey: p.tracker.projectKey, repo: p.tracker.repo } };
}

workspaceApi.get('/backlog', h((_req, res) => {
  const p = projectOf(res);
  const cases = testCases.list(p.id).filter((c) => !['rejected', 'obsolete'].includes(c.status));
  const keys = new Set(cases.map((c) => c.storyKey).filter(Boolean));
  const stories = workItems.list().filter((s) => s.project === p.id || keys.has(s.key)).map((s) => {
    const cs = cases.filter((c) => c.storyKey === s.key);
    return {
      key: s.key, title: s.title, epic: s.epic, sprint: s.sprint, status: s.source?.status, tracker: s.source?.tracker, url: s.source?.url,
      assignee: s.assignee, owner: s.owner, criteria: !!s.criteria, importedAt: s.source?.importedAt,
      cases: cs.length, automated: cs.filter((c) => c.automation === 'automated').length,
      passed: cs.filter((c) => c.lastRun?.status === 'passed' || c.lastManual?.result === 'pass').length,
      failed: cs.filter((c) => c.lastRun?.status === 'failed' || c.lastManual?.result === 'fail').length,
    };
  });
  const trackers = listTrackers().map((t) => ({ id: t.id, name: t.name, ready: t.ready, problems: t.problems }));
  return { stories, trackers, board: p.tracker };
}));

workspaceApi.get('/backlog/epics', h(async (req, res) => {
  const p = projectOf(res);
  const { id, board } = boardOf(p, req.query.tracker);
  return withTrackerScope(board, () => listEpics(id, { includeDone: req.query.done === '1' }));
}));
workspaceApi.get('/backlog/epics/:key/stories', h(async (req, res) => {
  const p = projectOf(res);
  const { id, board } = boardOf(p, req.query.tracker);
  const imported = new Set(workItems.list().filter((s) => s.project === p.id).map((s) => s.key));
  const stories = await withTrackerScope(board, () => listStories(id, req.params.key));
  return stories.map((s) => ({ ...s, imported: imported.has(s.key) }));
}));
workspaceApi.post('/backlog/import', h(async (req, res) => {
  const p = projectOf(res);
  const b = req.body ?? {};
  const { id, board } = boardOf(p, b.tracker);
  if (b.all) return withTrackerScope(board, () => importAll(id, { project: p.id, includeDone: !!b.includeDone, createBranches: !!b.createBranches }));
  if (!b.epic) throw new HttpError(400, 'Pick an epic, or import all');
  return withTrackerScope(board, () => importStories(id, { epic: String(b.epic), stories: Array.isArray(b.stories) ? b.stories.map(String) : undefined, createBranches: !!b.createBranches, project: p.id }));
}));

// ── AI assistant ─────────────────────────────────────────────────────
workspaceApi.post('/assistant', h(async (req, res) => {
  const p = projectOf(res);
  return assistantReply(p, { messages: Array.isArray(req.body?.messages) ? req.body.messages : [], provider: req.body?.provider, page: typeof req.body?.page === 'string' ? req.body.page.slice(0, 120) : undefined });
}));

// ── My tasks ─────────────────────────────────────────────────────────
workspaceApi.get('/my-tasks', h((_req, res) => {
  const p = projectOf(res);
  const who = principal(res);
  const u = who?.id ? users.get(who.id) : undefined;
  const names = new Set([actorName(res), u?.name, u?.username, u?.email].filter(Boolean).map((x) => String(x).toLowerCase()));
  const mine = (v?: string) => !!v && names.has(v.toLowerCase());
  const cases = testCases.list(p.id);
  const stories = workItems.list().filter((s) => (s.project === p.id || cases.some((c) => c.storyKey === s.key)) && (mine(s.owner) || mine(s.assignee) || (!!s.assigneeId && (s.assigneeId === u?.tracker?.jira || s.assigneeId === u?.tracker?.github))));
  return {
    me: { name: actorName(res) },
    stories: stories.map((s) => {
      const cs = cases.filter((c) => c.storyKey === s.key);
      return { key: s.key, title: s.title, epic: s.epic, status: s.source?.status, url: s.source?.url, cases: cs.length, done: cs.filter((c) => c.lastRun?.status === 'passed' || c.lastManual?.result === 'pass').length, dueAt: s.dueAt };
    }),
    review: cases.filter((c) => mine(c.assignee) && ['draft', 'reviewed'].includes(c.status)).map((c) => ({ id: c.id, title: c.title, status: c.status, type: c.type, storyKey: c.storyKey })),
    manual: cases.filter((c) => mine(c.assignee) && c.automation !== 'automated' && !c.lastManual).map((c) => ({ id: c.id, title: c.title, type: c.type })),
    defects: defects.list(p.id).filter((d) => (mine(d.assignee) || mine(d.createdBy)) && !['closed'].includes(d.status)).map((d) => ({ id: d.id, title: d.title, status: d.status, severity: d.severity, tracker: d.tracker?.key, reportedByMe: mine(d.createdBy) })),
  };
}));

// ── QA agents (project-scoped) ───────────────────────────────────────
const agentOf = (p: Project, id: string) => {
  const a = agents.get(id);
  if (a.projectId !== p.id) throw new HttpError(404, 'Agent not found in this project');
  return a;
};
workspaceApi.get('/agents', h((_req, res) => {
  const p = projectOf(res);
  const list = agents.list(p.id);
  const ids = new Set(list.map((a) => a.id));
  const cat = agents.catalogue();
  return {
    agents: list,
    executions: agents.executions(undefined, 300).filter((e) => ids.has(e.agentId)).slice(0, 40),
    catalogue: { types: p.testTypes, browsers: cat.browsers, checks: cat.checks, mobile: isMobile(p), templates: cat.templates.map((t) => ({ ...t, suites: t.suites.filter((s) => p.testTypes.includes(s)) })) },
  };
}));
workspaceApi.get('/agents/executions/:execId', h((req, res) => {
  const p = projectOf(res);
  const e = agents.execution(String(req.params.execId));
  agentOf(p, e.agentId);
  return e;
}));
workspaceApi.post('/agents', h((req, res) => { const p = projectOf(res); res.status(201); return agents.create({ ...(req.body ?? {}), projectId: p.id }, actorName(res)); }));
workspaceApi.patch('/agents/:id', h((req, res) => { agentOf(projectOf(res), String(req.params.id)); const { projectId: _ignored, ...body } = req.body ?? {}; return agents.update(String(req.params.id), body, actorName(res)); }));
workspaceApi.delete('/agents/:id', h((req, res) => { agentOf(projectOf(res), String(req.params.id)); agents.remove(String(req.params.id)); return { ok: true }; }));
workspaceApi.post('/agents/:id/run', h((req, res) => { agentOf(projectOf(res), String(req.params.id)); res.status(202); return agents.run(String(req.params.id), actorName(res)); }));
workspaceApi.post('/agents/:id/abort', h((req, res) => { agentOf(projectOf(res), String(req.params.id)); return agents.abort(String(req.params.id)); }));

// ── Exploratory testing (web projects): a seeded crawler + fuzzer per role, findings become defects ──
workspaceApi.get('/explore', h((_req, res) => {
  const p = projectOf(res);
  return runs.list(200, p.id).filter((r) => r.request.explore).slice(0, 40).map((r) => {
    let counts = { critical: 0, major: 0, minor: 0 };
    if (!['queued', 'running'].includes(r.status)) { try { counts = findingsOf(r.id).counts; } catch { /* no findings */ } }
    return { ...runSummary(r), explore: r.request.explore, findings: counts };
  });
}));
workspaceApi.get('/explore/:runId', h((req, res) => {
  const p = projectOf(res);
  const r = runs.get(String(req.params.runId));
  if (!r || r.request.projectId !== p.id || !r.request.explore) throw new HttpError(404, 'Exploratory run not found in this project');
  return findingsOf(r.id);
}));
workspaceApi.post('/explore', h((req, res) => {
  const p = projectOf(res);
  if (isMobile(p)) throw new HttpError(400, 'Exploratory testing crawls web pages; it is not available for native app projects.');
  const b = req.body ?? {};
  const envRec = b.envId ? environments.get(String(b.envId)) : undefined;
  if (b.envId && !envRec) throw new HttpError(400, `Unknown environment "${b.envId}"`);
  if (!envRec && !p.baseUrl) throw new HttpError(400, 'Set the project base URL (Settings › Project settings) or pick an environment.');
  const roles = (Array.isArray(b.roles) ? b.roles : ['anonymous']).filter((r: string) => ['anonymous', 'customer', 'admin'].includes(r));
  const start = (Array.isArray(b.start) ? b.start : String(b.start ?? '/').split(/[\s,]+/)).map((s: string) => s.trim()).filter((s: string) => /^\/[\w\-./?=&%]*$/.test(s)).slice(0, 10);
  const readOnly = envRec?.readOnly ?? false;
  const explore = {
    roles: roles.length ? roles : ['anonymous'], start: start.length ? start : ['/'],
    maxPages: Math.min(200, Math.max(1, Number(b.maxPages) || 25)), maxActionsPerPage: Math.min(50, Math.max(1, Number(b.maxActionsPerPage) || 8)),
    fuzz: b.fuzz !== false, a11y: b.a11y !== false,
    allowDestructive: !readOnly && b.allowDestructive === true, seed: Number.isFinite(Number(b.seed)) && b.seed !== '' && b.seed != null ? Number(b.seed) : Math.floor(Math.random() * 1e6),
    slowPageMs: Number(b.slowPageMs) || undefined,
  };
  const run = runs.start({
    projectId: p.id, envId: envRec?.id, targetUrl: envRec ? undefined : p.baseUrl, files: ['tests/explore/explore.spec.ts'],
    projects: [['chromium', 'firefox', 'webkit'].includes(b.browser) ? b.browser : 'chromium'],
    workers: Math.min(3, explore.roles.length), retries: 0, trace: 'retain-on-failure', explore,
    label: `Exploratory · ${explore.roles.join(', ')} · seed ${explore.seed}`, trigger: 'Exploratory testing', actor: actorName(res),
  });
  res.status(202);
  return { id: run.id, status: run.status, seed: explore.seed, readOnly };
}));
