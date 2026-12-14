/**
 * /api/projects/:pid — quality: defects, self-healing, story tickets (close after execution), traceability,
 * reports and flaky tests.
 */
import express from 'express';
import { h, actorName, HttpError } from '../lib/http';
import { runs, type RunRec, type TestRec } from '../services/runs';
import { testCases, type TestCase } from '../services/testcases';
import { defects, draftFromManual, draftFromRun } from '../services/defects';
import { healing } from '../services/healing';
import { workItems } from '../services/workitems';
import { defectAssigned } from '../services/notify-events';
import { listTrackers, transitionIssue, issueStatus } from '../services/trackers';
import { linkManualDefect } from './project-runs';
import { projectOf, projectScope } from './core';
import type { Project } from '../services/projects';

export const qualityApi = express.Router({ mergeParams: true });
qualityApi.use(projectScope);

const tcOf = (t: TestRec) => t.tags.map((g) => /^@?([A-Z][A-Z0-9]*-TC-\d+)$/i.exec(g)?.[1]?.toUpperCase()).find(Boolean);
const outcome = (t: TestRec) => (t.outcome === 'flaky' ? 'flaky' : t.status === 'skipped' || t.outcome === 'skipped' ? 'skipped' : t.status === 'passed' ? 'passed' : t.state === 'done' ? 'failed' : 'running');
const projectRuns = (pid: string, limit = 300) => runs.list(limit, pid).filter((r) => !['queued', 'running'].includes(r.status));

// ── Defects ──────────────────────────────────────────────────────────
qualityApi.get('/defects', h((_req, res) => {
  const p = projectOf(res);
  const trackers = listTrackers().map((t) => ({ id: t.id, name: t.name, ready: t.ready }));
  return { defects: defects.list(p.id), summary: defects.summary(p.id), trackers };
}));
qualityApi.post('/defects/draft', h((req, res) => {
  const p = projectOf(res);
  const b = req.body ?? {};
  if (b.runId) {
    const run = runs.get(String(b.runId));
    if (!run || (run.request.projectId ?? 'default') !== p.id) throw new HttpError(404, 'Run not found in this project');
    return draftFromRun(p, run, String(b.testId ?? ''));
  }
  if (b.tcId) return draftFromManual(p, String(b.tcId), String(b.notes ?? ''), b.manualRunId ? String(b.manualRunId) : undefined, b.environment ? String(b.environment) : undefined);
  throw new HttpError(400, 'Give runId + testId (automation) or tcId (manual)');
}));
qualityApi.post('/defects', h(async (req, res) => {
  const p = projectOf(res);
  const d = await defects.create(p, req.body ?? {}, actorName(res));
  defectAssigned(d, actorName(res));
  if (d.source.kind === 'manual' && d.tcIds[0]) linkManualDefect(p.id, d.source.manualRunId, d.tcIds[0], d.tracker?.key ?? d.id);
  res.status(201);
  return d;
}));
qualityApi.patch('/defects/:id', h((req, res) => {
  const p = projectOf(res);
  const before = defects.get(p.id, req.params.id).assignee;
  const d = defects.update(p, req.params.id, req.body ?? {});
  if (d.assignee && d.assignee !== before) defectAssigned(d, actorName(res));
  return d;
}));
qualityApi.delete('/defects/:id', h((req, res) => { defects.remove(projectOf(res).id, req.params.id); return { ok: true }; }));
qualityApi.post('/defects/:id/file', h(async (req, res) => {
  const p = projectOf(res);
  const d = await defects.file(p, req.params.id, String(req.body?.tracker ?? ''));
  if (d.source.kind === 'manual' && d.tcIds[0] && d.tracker) linkManualDefect(p.id, d.source.manualRunId, d.tcIds[0], d.tracker.key);
  return d;
}));
qualityApi.post('/defects/:id/sync', h((req, res) => defects.sync(projectOf(res), req.params.id)));
qualityApi.post('/defects/:id/verify', h((req, res) => {
  const v = req.body?.verdict;
  if (v !== 'close' && v !== 'reopen') throw new HttpError(400, 'verdict is close or reopen');
  return defects.verify(projectOf(res), req.params.id, v, String(req.body?.note ?? '').slice(0, 2000), actorName(res));
}));

// ── Self-healing ─────────────────────────────────────────────────────
qualityApi.get('/healing', h((_req, res) => {
  const p = projectOf(res);
  return { candidates: healing.candidates(p.id), proposals: healing.list(p.id), summary: healing.summary(p.id) };
}));
qualityApi.post('/healing/analyse', h((req, res) => healing.analyse(projectOf(res), String(req.body?.runId ?? ''), String(req.body?.testId ?? ''), actorName(res), req.body?.provider || undefined)));
qualityApi.post('/healing/:id/apply', h((req, res) => healing.apply(projectOf(res), req.params.id, actorName(res), typeof req.body?.after === 'string' ? req.body.after : undefined)));
qualityApi.post('/healing/:id/reject', h((req, res) => healing.reject(projectOf(res), req.params.id)));
qualityApi.post('/healing/:id/revert', h((req, res) => healing.revert(projectOf(res), req.params.id)));

// ── Story tickets: results per story, close / reopen in the tracker with evidence ──
function storyRows(p: Project) {
  const cases = testCases.list(p.id).filter((c) => !['rejected', 'obsolete'].includes(c.status));
  const keys = new Set<string>([...cases.map((c) => c.storyKey).filter((k): k is string => !!k), ...workItems.list().filter((s) => (s as { project?: string }).project === p.id).map((s) => s.key)]);
  return [...keys].sort().map((key) => {
    const story = workItems.get(key);
    const cs = cases.filter((c) => c.storyKey === key);
    const result = (c: TestCase) => (c.automation === 'automated' ? c.lastRun?.status : c.lastManual?.result === 'pass' ? 'passed' : c.lastManual?.result === 'fail' ? 'failed' : c.lastManual?.result) ?? 'not run';
    const counts = cs.reduce<Record<string, number>>((m, c) => { const r = result(c); m[r] = (m[r] ?? 0) + 1; return m; }, {});
    const openDefects = defects.list(p.id).filter((d) => (d.storyKey === key || d.tcIds.some((id) => cs.some((c) => c.id === id))) && !['closed', 'resolved'].includes(d.status));
    const ready = cs.length > 0 && cs.every((c) => ['passed', 'flaky'].includes(result(c))) && openDefects.length === 0;
    return {
      key, title: story?.title ?? '', epic: story?.epic, sprint: story?.sprint, tracker: story?.source?.tracker, url: story?.source?.url, status: story?.source?.status,
      cases: cs.length, counts, openDefects: openDefects.map((d) => d.id), readyToClose: ready,
    };
  });
}
qualityApi.get('/tickets', h((_req, res) => ({ stories: storyRows(projectOf(res)), trackers: listTrackers().map((t) => ({ id: t.id, ready: t.ready })) })));
qualityApi.post('/tickets/:key/sync', h(async (req, res) => {
  const p = projectOf(res);
  const s = workItems.get(req.params.key);
  const tracker = s?.source?.tracker;
  if (!tracker) throw new HttpError(400, `${req.params.key} was not imported from Jira or GitHub, so there is nothing to sync`);
  return issueStatus(tracker, req.params.key).then((st) => ({ key: req.params.key, ...st, project: p.id }));
}));
qualityApi.post('/tickets/:key/transition', h(async (req, res) => {
  const p = projectOf(res);
  const key = req.params.key.toUpperCase();
  const to = req.body?.to === 'todo' ? 'todo' : req.body?.to === 'in-progress' ? 'in-progress' : 'done';
  const s = workItems.get(key);
  const tracker = s?.source?.tracker ?? (req.body?.tracker as string | undefined);
  if (!tracker) throw new HttpError(400, `${key} has no linked tracker. Import it from Jira or GitHub first.`);
  const row = storyRows(p).find((r) => r.key === key);
  if (to === 'done' && row && !row.readyToClose && !req.body?.force) throw new HttpError(409, `${key} is not ready to close: ${row.openDefects.length ? `${row.openDefects.length} open defect(s)` : 'some cases have not passed'}. Pass force to close anyway.`);
  const cases = testCases.list(p.id).filter((c) => c.storyKey === key);
  const evidence = [
    `**TestForge QA sign-off** for ${key} (${p.name}) by ${actorName(res)}`,
    '',
    '| Case | Title | Result |', '|---|---|---|',
    ...cases.map((c) => `| ${c.id} | ${c.title.replace(/\|/g, '/')} | ${c.automation === 'automated' ? c.lastRun?.status ?? 'not run' : c.lastManual?.result ?? 'not run'} |`),
    ...(row?.openDefects.length ? ['', `Open defects: ${row.openDefects.join(', ')}`] : []),
    ...(req.body?.comment ? ['', String(req.body.comment).slice(0, 4000)] : []),
  ].join('\n');
  return transitionIssue(tracker, key, to, req.body?.evidence === false ? undefined : evidence);
}));

// ── Traceability: requirement / story → cases → results → defects ──
qualityApi.get('/traceability', h((_req, res) => {
  const p = projectOf(res);
  const cases = testCases.list(p.id).filter((c) => !['rejected', 'obsolete'].includes(c.status));
  const ds = defects.list(p.id);
  const row = (c: TestCase) => ({
    id: c.id, title: c.title, type: c.type, priority: c.priority, status: c.status, automation: c.automation,
    lastRun: c.lastRun ?? null, lastManual: c.lastManual ?? null, defects: ds.filter((d) => d.tcIds.includes(c.id)).map((d) => ({ id: d.id, status: d.status, severity: d.severity, key: d.tracker?.key })),
  });
  const groups = new Map<string, { kind: 'story' | 'requirement' | 'none'; key: string; title: string; cases: ReturnType<typeof row>[] }>();
  for (const c of cases) {
    const refs: [('story' | 'requirement' | 'none'), string][] = c.storyKey ? [['story', c.storyKey]] : c.requirementIds.length ? c.requirementIds.map((r) => ['requirement', r] as ['requirement', string]) : [['none', 'Unlinked']];
    for (const [kind, key] of refs) {
      const g = groups.get(`${kind}:${key}`) ?? { kind, key, title: kind === 'story' ? workItems.get(key)?.title ?? '' : kind === 'requirement' ? (c.source.label ?? '') : 'Cases without a story or requirement', cases: [] };
      g.cases.push(row(c));
      groups.set(`${kind}:${key}`, g);
    }
  }
  const stories = workItems.list().filter((s) => (s as { project?: string }).project === p.id && !groups.has(`story:${s.key}`)).map((s) => ({ kind: 'story' as const, key: s.key, title: s.title, cases: [] }));
  const all = [...groups.values(), ...stories].sort((a, b) => (a.kind === 'none' ? 1 : b.kind === 'none' ? -1 : a.key.localeCompare(b.key)));
  const covered = all.filter((g) => g.kind !== 'none' && g.cases.length).length;
  return { rows: all, summary: { items: all.filter((g) => g.kind !== 'none').length, covered, uncovered: all.filter((g) => g.kind !== 'none' && !g.cases.length).length, cases: cases.length } };
}));

// ── Reports ─────────────────────────────────────────────────────────
qualityApi.get('/reports', h((req, res) => {
  const p = projectOf(res);
  const days = Math.min(90, Math.max(7, Number(req.query.days ?? 30)));
  const since = Date.now() - days * 86_400_000;
  const rs = projectRuns(p.id).filter((r) => r.createdAt >= since);
  const dayKey = (ts: number) => new Date(ts).toISOString().slice(0, 10);
  const trend = new Map<string, { day: string; passed: number; failed: number; flaky: number; skipped: number; runs: number }>();
  for (let i = days - 1; i >= 0; i--) { const d = dayKey(Date.now() - i * 86_400_000); trend.set(d, { day: d, passed: 0, failed: 0, flaky: 0, skipped: 0, runs: 0 }); }
  for (const r of rs) { const t = trend.get(dayKey(r.createdAt)); if (!t) continue; t.runs++; t.passed += r.counts.passed; t.failed += r.counts.failed; t.flaky += r.counts.flaky; t.skipped += r.counts.skipped; }
  const tot = rs.reduce((m, r) => ({ passed: m.passed + r.counts.passed, failed: m.failed + r.counts.failed, flaky: m.flaky + r.counts.flaky }), { passed: 0, failed: 0, flaky: 0 });
  const executed = tot.passed + tot.failed + tot.flaky;
  const cases = testCases.list(p.id).filter((c) => !['rejected', 'obsolete'].includes(c.status));
  const byType = new Map<string, { type: string; total: number; automated: number; passed: number; failed: number; notRun: number }>();
  for (const c of cases) {
    const t = byType.get(c.type) ?? { type: c.type, total: 0, automated: 0, passed: 0, failed: 0, notRun: 0 };
    t.total++; if (c.automation === 'automated') t.automated++;
    const r = c.automation === 'automated' ? c.lastRun?.status : c.lastManual ? (c.lastManual.result === 'pass' ? 'passed' : c.lastManual.result === 'fail' ? 'failed' : undefined) : undefined;
    if (r === 'passed' || r === 'flaky') t.passed++; else if (r === 'failed') t.failed++; else t.notRun++;
    byType.set(c.type, t);
  }
  const failing = new Map<string, { tcId: string; title: string; failures: number }>();
  for (const r of rs) for (const t of Object.values(r.tests)) if (outcome(t) === 'failed') { const id = tcOf(t) ?? t.title; const f = failing.get(id) ?? { tcId: id, title: t.title, failures: 0 }; f.failures++; failing.set(id, f); }
  const durations = rs.filter((r) => r.durationMs).map((r) => r.durationMs!);
  return {
    days, trend: [...trend.values()],
    kpis: {
      runs: rs.length, passRate: executed ? Math.round((tot.passed / executed) * 1000) / 10 : null,
      executed, automation: cases.length ? Math.round((cases.filter((c) => c.automation === 'automated').length / cases.length) * 1000) / 10 : 0,
      executionCoverage: cases.length ? Math.round((cases.filter((c) => c.lastRun || c.lastManual).length / cases.length) * 1000) / 10 : 0,
      avgDurationMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
      openDefects: defects.summary(p.id).open,
    },
    byType: [...byType.values()].sort((a, b) => b.total - a.total),
    topFailing: [...failing.values()].sort((a, b) => b.failures - a.failures).slice(0, 10),
    defects: defects.summary(p.id),
  };
}));

// ── Flaky tests ─────────────────────────────────────────────────────
qualityApi.get('/flaky', h((_req, res) => {
  const p = projectOf(res);
  const history = new Map<string, { tcId: string; title: string; results: { runId: string; at: number; outcome: string }[] }>();
  for (const r of projectRuns(p.id, 200).filter((x) => x.request.bdd).reverse()) {
    const per = new Map<string, string>();
    for (const t of Object.values(r.tests)) { const id = tcOf(t); if (!id) continue; const o = outcome(t); const prev = per.get(id); per.set(id, prev === 'failed' || o === 'failed' ? 'failed' : prev === 'flaky' || o === 'flaky' ? 'flaky' : o); }
    for (const [id, o] of per) {
      const h = history.get(id) ?? { tcId: id, title: Object.values(r.tests).find((t) => tcOf(t) === id)?.title ?? id, results: [] };
      h.results.push({ runId: r.id, at: r.createdAt, outcome: o });
      history.set(id, h);
    }
  }
  const quarantined = new Set(testCases.list(p.id).filter((c) => c.tags.includes('quarantine')).map((c) => c.id));
  // A changed case starts a fresh history: a fixed or healed scenario is not flaky.
  const changedAt = new Map(testCases.list(p.id).map((c) => [c.id, Date.parse(c.updatedAt) || 0]));
  const rows = [...history.values()].map((h) => {
    const rs = h.results.filter((x) => x.outcome !== 'skipped' && x.at >= (changedAt.get(h.tcId) ?? 0) - 1000).slice(-20);
    let flips = 0;
    for (let i = 1; i < rs.length; i++) if ((rs[i].outcome === 'passed') !== (rs[i - 1].outcome === 'passed')) flips++;
    const flaky = rs.filter((x) => x.outcome === 'flaky').length;
    const failed = rs.filter((x) => x.outcome === 'failed').length;
    const score = rs.length > 1 ? Math.min(1, (flaky + flips) / rs.length) : 0;
    return { tcId: h.tcId, title: h.title, runs: rs.length, passed: rs.filter((x) => x.outcome === 'passed').length, failed, flaky, flips, score: Math.round(score * 100) / 100, last: rs.at(-1)?.outcome, history: rs.map((x) => x.outcome), quarantined: quarantined.has(h.tcId) };
  }).filter((r) => r.flaky > 0 || r.flips > 0 || r.quarantined).sort((a, b) => b.score - a.score);
  return { rows, quarantined: quarantined.size };
}));

qualityApi.post('/testcases/:id/quarantine', h((req, res) => {
  const p = projectOf(res);
  const c = testCases.get(p.id, req.params.id);
  const on = req.body?.on !== false;
  const tags = on ? [...new Set([...c.tags, 'quarantine'])] : c.tags.filter((t) => t !== 'quarantine');
  const out = testCases.update(p, c.id, { ...c, tags });
  testCases.sync(p);
  return out;
}));

export type { RunRec };
