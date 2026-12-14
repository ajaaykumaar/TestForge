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
import type { Project } from '../services/projects';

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
      assignee: s.assignee, owner: (s as { owner?: string }).owner, criteria: !!s.criteria, importedAt: s.source?.importedAt,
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
  const stories = workItems.list().filter((s) => (s.project === p.id || cases.some((c) => c.storyKey === s.key)) && (mine((s as { owner?: string }).owner) || mine(s.assignee) || (!!s.assigneeId && (s.assigneeId === u?.tracker?.jira || s.assigneeId === u?.tracker?.github))));
  return {
    me: { name: actorName(res) },
    stories: stories.map((s) => {
      const cs = cases.filter((c) => c.storyKey === s.key);
      return { key: s.key, title: s.title, epic: s.epic, status: s.source?.status, url: s.source?.url, cases: cs.length, done: cs.filter((c) => c.lastRun?.status === 'passed' || c.lastManual?.result === 'pass').length, dueAt: (s as { dueAt?: string }).dueAt };
    }),
    review: cases.filter((c) => mine(c.assignee) && ['draft', 'reviewed'].includes(c.status)).map((c) => ({ id: c.id, title: c.title, status: c.status, type: c.type, storyKey: c.storyKey })),
    manual: cases.filter((c) => mine(c.assignee) && c.automation !== 'automated' && !c.lastManual).map((c) => ({ id: c.id, title: c.title, type: c.type })),
    defects: defects.list(p.id).filter((d) => (mine(d.assignee) || mine(d.createdBy)) && !['closed'].includes(d.status)).map((d) => ({ id: d.id, title: d.title, status: d.status, severity: d.severity, tracker: d.tracker?.key, reportedByMe: mine(d.createdBy) })),
  };
}));
