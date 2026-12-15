/**
 * /api/admin — the Admin console (served on its own port, config.adminPort). Admins only.
 *   GET  /admin/overview          every project's health + team activity + recent changes
 *   GET  /admin/assignments       imported stories across projects with their QA owner and due date
 *   POST /admin/assignments       assign / unassign stories to a QA (optionally on Jira / GitHub too)
 *   GET  /admin/people/:id        one person's work: stories, cases, runs, defects, recent actions
 */
import { storageStatus } from '../lib/storage';
import express from 'express';
import { h, actorName, HttpError } from '../lib/http';
import { readAudit } from '../lib/audit';
import { projects, isMobile } from '../services/projects';
import { users } from '../services/users';
import { runs } from '../services/runs';
import { testCases } from '../services/testcases';
import { defects } from '../services/defects';
import { workItems } from '../services/workitems';
import { storyAssigned } from '../services/notify-events';
import { agents } from '../services/agents';
import { assignIssue, listTrackers } from '../services/trackers';

export const adminApi = express.Router();

const DAY = 86_400_000;
const lc = (v?: string) => (v ?? '').toLowerCase();
const passedCase = (c: { lastRun?: { status: string }; lastManual?: { result: string } }) => c.lastRun?.status === 'passed' || c.lastManual?.result === 'pass';

function projectHealth(days: number) {
  const since = Date.now() - days * DAY;
  return projects.list().map((p) => {
    const cases = testCases.list(p.id).filter((c) => !['rejected', 'obsolete'].includes(c.status));
    const rs = runs.list(500, p.id).filter((r) => r.createdAt >= since);
    const done = rs.filter((r) => !['queued', 'running'].includes(r.status));
    const tests = done.reduce((m, r) => ({ passed: m.passed + r.counts.passed, failed: m.failed + r.counts.failed, flaky: m.flaky + r.counts.flaky }), { passed: 0, failed: 0, flaky: 0 });
    const total = tests.passed + tests.failed + tests.flaky;
    const ds = defects.summary(p.id);
    const stories = workItems.list().filter((s) => s.project === p.id || cases.some((c) => c.storyKey === s.key));
    const covered = stories.filter((s) => cases.some((c) => c.storyKey === s.key)).length;
    const last = runs.list(1, p.id)[0];
    return {
      id: p.id, name: p.name, key: p.key, platforms: p.platforms, tool: p.tool, mobile: isMobile(p), tracker: p.tracker,
      cases: cases.length, automated: cases.filter((c) => c.automation === 'automated').length, approved: cases.filter((c) => c.status === 'approved').length,
      executed: cases.filter((c) => c.lastRun || c.lastManual).length, passing: cases.filter(passedCase).length,
      runs: rs.length, passRate: total ? Math.round(((tests.passed + tests.flaky) / total) * 1000) / 10 : null, tests,
      openDefects: ds.open, criticalDefects: ds.critical,
      stories: stories.length, storiesCovered: covered, storiesUnassigned: stories.filter((s) => !s.owner).length,
      agents: agents.list(p.id).length,
      lastRun: last ? { id: last.id, status: last.status, at: last.createdAt, label: last.label } : null,
    };
  });
}

/** What each person is doing: assigned stories, cases authored, runs started, defects logged, last activity. */
function teamActivity(days: number) {
  const since = Date.now() - days * DAY;
  const sinceIso = new Date(since).toISOString();
  const allCases = projects.list().flatMap((p) => testCases.list(p.id).map((c) => ({ ...c, project: p.id })));
  const allDefects = projects.list().flatMap((p) => defects.list(p.id).map((d) => ({ ...d, project: p.id })));
  const allRuns = projects.list().flatMap((p) => runs.list(500, p.id));
  const stories = workItems.list();
  const audit = readAudit(1000);
  return users.list().map((u) => {
    const names = new Set([u.name, u.username, u.email].filter(Boolean).map(lc));
    const me = (v?: string) => !!v && names.has(lc(v));
    const mine = stories.filter((s) => s.ownerId === u.id || me(s.owner) || me(s.assignee) || (!!s.assigneeId && (s.assigneeId === u.tracker?.jira || s.assigneeId === u.tracker?.github)));
    const storyDone = (key: string) => { const cs = allCases.filter((c) => c.storyKey === key); return cs.length > 0 && cs.every(passedCase); };
    const myRuns = allRuns.filter((r) => r.createdAt >= since && me(r.request.actor));
    const lastAction = audit.find((a) => me(a.actor));
    const current = mine.filter((s) => !storyDone(s.key)).slice(0, 3).map((s) => ({ key: s.key, title: s.title, project: s.project }));
    return {
      id: u.id, name: u.name, username: u.username, role: u.role, disabled: u.disabled, projects: u.projects, lastLoginAt: u.lastLoginAt,
      stories: { total: mine.length, done: mine.filter((s) => storyDone(s.key)).length, overdue: mine.filter((s) => s.dueAt && s.dueAt < new Date().toISOString() && !storyDone(s.key)).length },
      casesAuthored: allCases.filter((c) => me(c.createdBy) && c.createdAt >= sinceIso).length,
      casesExecuted: allCases.filter((c) => c.lastManual && me(c.lastManual.by) && c.lastManual.at >= sinceIso).length,
      runs: myRuns.length, defectsLogged: allDefects.filter((d) => me(d.createdBy) && new Date(d.createdAt).getTime() >= since).length,
      openDefectsAssigned: allDefects.filter((d) => me(d.assignee) && !['closed', 'resolved'].includes(d.status)).length,
      lastActiveAt: lastAction?.ts ?? u.lastLoginAt ?? null, lastAction: lastAction ? `${lastAction.method} ${lastAction.path}` : null,
      workingOn: current,
    };
  });
}

adminApi.get('/admin/overview', h((req) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days ?? 7)));
  const ps = projectHealth(days);
  const team = teamActivity(days);
  const sum = (k: 'cases' | 'automated' | 'runs' | 'openDefects' | 'criticalDefects' | 'stories' | 'storiesCovered' | 'storiesUnassigned') => ps.reduce((m, p) => m + (p[k] ?? 0), 0);
  const t = ps.reduce((m, p) => ({ passed: m.passed + p.tests.passed, failed: m.failed + p.tests.failed, flaky: m.flaky + p.tests.flaky }), { passed: 0, failed: 0, flaky: 0 });
  const tt = t.passed + t.failed + t.flaky;
  // Runs per day across all projects, for the trend chart.
  const since = Date.now() - days * DAY;
  const perDay = new Map<string, { passed: number; failed: number }>();
  for (let i = days - 1; i >= 0; i--) perDay.set(new Date(Date.now() - i * DAY).toISOString().slice(0, 10), { passed: 0, failed: 0 });
  for (const p of projects.list()) for (const r of runs.list(500, p.id)) {
    if (r.createdAt < since || ['queued', 'running'].includes(r.status)) continue;
    const d = perDay.get(new Date(r.createdAt).toISOString().slice(0, 10));
    if (d) (r.status === 'passed' || r.status === 'flaky' ? d.passed++ : d.failed++);
  }
  return {
    days,
    totals: {
      projects: ps.length, users: team.filter((u) => !u.disabled).length, cases: sum('cases'), automated: sum('automated'), runs: sum('runs'),
      passRate: tt ? Math.round(((t.passed + t.flaky) / tt) * 1000) / 10 : null, openDefects: sum('openDefects'), criticalDefects: sum('criticalDefects'),
      stories: sum('stories'), storiesCovered: sum('storiesCovered'), storiesUnassigned: sum('storiesUnassigned'),
    },
    trend: [...perDay].map(([day, v]) => ({ day, ...v })),
    projects: ps, team,
    storage: storageStatus(),
    activity: readAudit(40).filter((a) => !a.path.startsWith('/api/auth/')).slice(0, 25),
  };
}));

adminApi.get('/admin/assignments', h(() => {
  const ps = projects.list();
  const cases = ps.flatMap((p) => testCases.list(p.id));
  const stories = workItems.list().map((s) => {
    const cs = cases.filter((c) => c.storyKey === s.key);
    const project = s.project ?? cs[0]?.projectId;
    return {
      key: s.key, title: s.title, epic: s.epic, project, projectName: ps.find((p) => p.id === project)?.name ?? '–',
      status: s.source?.status, tracker: s.source?.tracker, url: s.source?.url,
      owner: s.owner, ownerId: s.ownerId, dueAt: s.dueAt, assignedBy: s.assignedBy, assignedAt: s.assignedAt, boardAssignee: s.assignee,
      cases: cs.length, passing: cs.filter(passedCase).length,
    };
  }).filter((s) => s.project);
  const people = users.list().filter((u) => !u.disabled && u.role !== 'viewer').map((u) => ({ id: u.id, name: u.name, role: u.role, projects: u.projects, jira: u.tracker?.jira, github: u.tracker?.github }));
  return { stories, people, trackers: listTrackers().map((t) => ({ id: t.id, name: t.name, ready: t.ready })) };
}));

adminApi.post('/admin/assignments', h(async (req, res) => {
  const b = req.body ?? {};
  const keys: string[] = (Array.isArray(b.stories) ? b.stories : [b.story]).filter(Boolean).map(String).slice(0, 200);
  if (!keys.length) throw new HttpError(400, 'Pick at least one story');
  const u = b.userId ? users.get(String(b.userId)) : null;
  if (b.userId && (!u || u.disabled)) throw new HttpError(400, 'Unknown or disabled user');
  if (u && u.role === 'viewer') throw new HttpError(400, 'Viewers cannot be assigned testing work');
  const dueAt = b.dueAt === undefined ? undefined : b.dueAt ? new Date(String(b.dueAt)).toISOString() : null;
  const by = actorName(res);
  const results: { key: string; ok: boolean; board?: string; error?: string }[] = [];
  for (const key of keys) {
    const s = workItems.get(key);
    if (!s) { results.push({ key, ok: false, error: 'not imported' }); continue; }
    if (u && s.project && !users.canAccess({ id: u.id, name: u.name, role: u.role }, s.project)) { results.push({ key, ok: false, error: `${u.name} has no access to project ${s.project}` }); continue; }
    let board: string | undefined;
    let boardAssignee: { assignee?: string; assigneeId?: string } = {};
    if (b.writeBack && s.source?.tracker) {
      const who = u ? (s.source.tracker === 'jira' ? u.tracker?.jira : u.tracker?.github) : null;
      if (u && !who) board = `skipped: ${u.name} has no ${s.source.tracker === 'jira' ? 'Jira account id' : 'GitHub login'} on their profile`;
      else {
        try {
          await assignIssue(s.source.tracker, s.key, who ?? null, u ? `Assigned to ${u.name} for testing in TestForge by ${by}${dueAt ? `, due ${dueAt.slice(0, 10)}` : ''}.` : undefined);
          board = u ? `assigned on ${s.source.tracker === 'jira' ? 'Jira' : 'GitHub'}` : 'unassigned on the board';
          boardAssignee = { assignee: u ? (s.source.tracker === 'jira' ? u.name : who!) : undefined, assigneeId: who ?? undefined };
        } catch (e) { board = `board update failed: ${(e as Error).message}`; }
      }
    }
    workItems.assign(key, { owner: u?.name ?? null, ownerId: u?.id, dueAt, by, ...(boardAssignee.assigneeId !== undefined || (!u && board?.startsWith('unassigned')) ? boardAssignee : {}) });
    if (u && s.ownerId !== u.id) storyAssigned({ key, title: s.title, project: s.project, dueAt: dueAt ?? undefined }, u.id, by);
    results.push({ key, ok: true, board });
  }
  return { results };
}));

adminApi.get('/admin/people/:id', h((req) => {
  const u = users.get(String(req.params.id));
  if (!u) throw new HttpError(404, 'User not found');
  const team = teamActivity(30).find((x) => x.id === u.id)!;
  const names = new Set([u.name, u.username, u.email].filter(Boolean).map(lc));
  const me = (v?: string) => !!v && names.has(lc(v));
  const stories = workItems.list().filter((s) => s.ownerId === u.id || me(s.owner) || me(s.assignee)).map((s) => ({ key: s.key, title: s.title, project: s.project, dueAt: s.dueAt, status: s.source?.status }));
  const recentRuns = projects.list().flatMap((p) => runs.list(200, p.id).filter((r) => me(r.request.actor)).map((r) => ({ id: r.id, label: r.label, status: r.status, at: r.createdAt, project: p.name, counts: r.counts }))).sort((a, b) => b.at - a.at).slice(0, 15);
  return { ...team, email: u.email, tracker: u.tracker, storiesList: stories, recentRuns, audit: readAudit(1000).filter((a) => me(a.actor)).slice(0, 40) };
}));
