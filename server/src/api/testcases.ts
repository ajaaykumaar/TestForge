/** /api/projects/:pid — test case repository, AI generation, exports, overview. */
import express, { type Response } from 'express';
import { h, actorName, HttpError } from '../lib/http';
import { testCases, normaliseCase, scenarioTags, PRIORITIES, TC_STATUSES, type TestCase } from '../services/testcases';
import { validateFeatureText } from '../services/bdd';
import { renderFeature } from '../lib/gherkin';
import { generateCases, casesFromTestPlan, GEN_TYPES, type GenerateRequest } from '../services/tcgen';
import { casesCsv, casesMarkdown, casesXlsx, featuresZip, postmanCollection, scriptsZip, selectCases, targetsFor, type CaseFilter } from '../services/exporters';
import { slug } from '../services/bdd';
import type { ExportTarget } from '../lib/export-templates';
import { projectOf, projectScope } from './core';
import { defects } from '../services/defects';
import { runs } from '../services/runs';

export const tcApi = express.Router({ mergeParams: true });
tcApi.use(projectScope);

const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? v.split(',') : []);
const filterOf = (q: Record<string, unknown>): CaseFilter => ({ ids: list(q.ids), status: list(q.status), types: list(q.types), includeDrafts: q.drafts !== 'false' });

tcApi.get('/testcases', h((_req, res) => {
  const p = projectOf(res);
  return { cases: testCases.list(p.id), summary: testCases.summary(p.id), meta: { statuses: TC_STATUSES, priorities: PRIORITIES, genTypes: Object.keys(GEN_TYPES) } };
}));
tcApi.get('/testcases/:id', h((req, res) => testCases.get(projectOf(res).id, req.params.id)));
tcApi.post('/testcases', h((req, res) => { const p = projectOf(res); const c = testCases.create(p, req.body ?? {}, actorName(res)); testCases.sync(p); return c; }));
tcApi.patch('/testcases/:id', h((req, res) => { const p = projectOf(res); const c = testCases.update(p, req.params.id, req.body ?? {}); testCases.sync(p); return c; }));
tcApi.post('/testcases/bulk', h((req, res) => {
  const p = projectOf(res);
  const ids = list(req.body?.ids);
  if (!ids.length) throw new HttpError(400, 'Select at least one test case.');
  const r = req.body?.delete ? testCases.remove(p.id, ids) : testCases.bulk(p, ids, req.body?.patch ?? {});
  testCases.sync(p);
  return r;
}));
tcApi.post('/testcases/generate', h(async (req, res) => {
  const p = projectOf(res);
  const body = req.body as GenerateRequest;
  if (!['story', 'document', 'area'].includes(body?.mode)) throw new HttpError(400, 'mode must be story, document or area');
  return generateCases(p, { ...body, types: list(body.types) }, actorName(res));
}));
tcApi.post('/testcases/from-plan', h((req, res) => {
  const p = projectOf(res);
  const r = casesFromTestPlan(p, String(req.body?.testPlanId ?? ''), actorName(res), req.body?.feature, list(req.body?.platforms));
  testCases.sync(p);
  return r;
}));
tcApi.post('/testcases/import-feature', h((req, res) => {
  const p = projectOf(res);
  const r = testCases.importFeature(p, String(req.body?.text ?? ''), actorName(res), req.body?.feature || undefined);
  testCases.sync(p);
  return r;
}));
/** Live validation of an unsaved case (editor): renders it as a one-scenario feature and runs the fast checks. */
tcApi.post('/testcases/preview-validate', h((req, res) => {
  const p = projectOf(res);
  const b = req.body ?? {};
  const c = normaliseCase({ title: b.title || 'Untitled case', type: b.type, priority: b.priority, storyKey: b.storyKey, gherkin: b.gherkin ?? [], tags: b.tags, status: b.status }, p);
  const fake = { ...c, id: b.id || `${p.key}-TC-0000` } as TestCase;
  return validateFeatureText(p, renderFeature({ name: c.feature, scenarios: [{ name: c.title, tags: scenarioTags(fake), steps: c.gherkin }] }));
}));
tcApi.post('/testcases/sync', h((_req, res) => testCases.sync(projectOf(res))));

// ── Exports ───────────────────────────────────────────────────────────
const send = (res: Response, name: string, type: string, body: string | Buffer) => {
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"`);
  res.send(body);
};
tcApi.get('/exports/targets', h((_req, res) => ({ targets: targetsFor(projectOf(res)) })));
tcApi.get('/exports/cases', h(async (req, res) => {
  const p = projectOf(res);
  const cases = selectCases(p, filterOf(req.query));
  if (!cases.length) throw new HttpError(400, 'No test cases match the selection.');
  const base = `${slug(p.key)}-test-cases`;
  switch (String(req.query.format ?? 'xlsx')) {
    case 'csv': return send(res, `${base}.csv`, 'text/csv; charset=utf-8', casesCsv(cases));
    case 'md': return send(res, `${base}.md`, 'text/markdown; charset=utf-8', casesMarkdown(p, cases));
    case 'feature': return send(res, `${base}-features.zip`, 'application/zip', await featuresZip(p, cases));
    case 'json': return send(res, `${base}.json`, 'application/json', JSON.stringify({ project: p.name, exportedAt: new Date().toISOString(), cases }, null, 2));
    default: return send(res, `${base}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', await casesXlsx(p, cases));
  }
}));
tcApi.get('/exports/scripts', h(async (req, res) => {
  const p = projectOf(res);
  const cases = selectCases(p, filterOf(req.query)).filter((c) => c.gherkin.length);
  if (!cases.length) throw new HttpError(400, 'No automated test cases (with Gherkin) match the selection.');
  const z = await scriptsZip(p, String(req.query.target) as ExportTarget, cases);
  return send(res, z.name, 'application/zip', z.buffer);
}));
tcApi.get('/exports/postman', h((req, res) => {
  const p = projectOf(res);
  const col = postmanCollection(p, selectCases(p, filterOf(req.query)));
  if (!col.item.length) throw new HttpError(400, 'No API test cases found. API scenarios use "I send a GET request to …" steps.');
  return send(res, `${slug(p.key)}-api.postman_collection.json`, 'application/json', JSON.stringify(col, null, 2));
}));

/** Dashboard extras: repository + defects + team workload (filled in by later services). */
tcApi.get('/overview', h((_req, res) => {
  const p = projectOf(res);
  const s = testCases.summary(p.id);
  const d = defects.summary(p.id);
  // Workload: who owns which cases (review pipeline) and who executed what in the last 7 days.
  const since = Date.now() - 7 * 86_400_000;
  const people = new Map<string, { name: string; open: number; done: number; runs: number }>();
  const person = (n: string) => { const x = people.get(n) ?? { name: n, open: 0, done: 0, runs: 0 }; people.set(n, x); return x; };
  for (const c of testCases.list(p.id)) if (c.assignee) { const x = person(c.assignee); if (['draft', 'reviewed'].includes(c.status)) x.open++; else if (c.status === 'approved') x.done++; }
  for (const r of runs.list(300, p.id)) if (r.createdAt >= since && r.request.actor && !['scheduler', 'local', 'ci-webhook'].includes(r.request.actor)) person(r.request.actor).runs++;
  return { testCases: s, defects: { open: d.open, critical: d.critical, bySeverity: d.bySeverity }, workload: [...people.values()].sort((a, b) => b.open + b.runs - (a.open + a.runs)).slice(0, 12) };
}));
