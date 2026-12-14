/**
 * Performance testing (k6, JMeter) for a project, and the external tool status.
 *   GET    /perf/tests                 tests with their last run
 *   POST   /perf/tests                 {name, tool, content? | generate:{tcIds?}, load, thresholds, envId}
 *   GET    /perf/tests/:id/script      the script text
 *   PUT    /perf/tests/:id             {name?, description?, load?, thresholds?, envId?, content?}
 *   DELETE /perf/tests/:id
 *   POST   /perf/tests/:id/run         {envId?} → queued run
 *   GET    /perf/runs?testId=          history (newest first)
 *   GET    /perf/runs/:id              metrics, per-request stats, time series, threshold checks, log tail
 *   POST   /perf/runs/:id/abort
 *   GET    /perf/runs/:id/report/…     the tool's HTML report (k6 web dashboard, JMeter dashboard)
 *   GET    /api/tools[?refresh=1]      k6 / Java / JMeter detection
 */
import express from 'express';
import { h, actorName } from '../lib/http';
import { projectOf, projectScope } from './core';
import { perf } from '../services/perf';
import { tools } from '../services/tools';
import { sendReportFile } from '../lib/tool-runner';

export const perfApi = express.Router({ mergeParams: true });
perfApi.use('/perf', projectScope);

perfApi.get('/perf/tests', h((_req, res) => perf.tests(projectOf(res).id)));
perfApi.post('/perf/tests', h((req, res) => { res.status(201); return perf.create(projectOf(res), req.body ?? {}, actorName(res)); }));
perfApi.get('/perf/tests/:id/script', h((req, res) => perf.script(projectOf(res).id, String(req.params.id))));
perfApi.put('/perf/tests/:id', h((req, res) => perf.update(projectOf(res), String(req.params.id), req.body ?? {})));
perfApi.delete('/perf/tests/:id', h((req, res) => { perf.remove(projectOf(res).id, String(req.params.id)); return { ok: true }; }));
perfApi.post('/perf/tests/:id/run', h((req, res) => {
  res.status(202);
  const envId = req.body?.envId === undefined ? undefined : String(req.body.envId);
  return perf.start(projectOf(res), String(req.params.id), actorName(res), { envId });
}));
perfApi.get('/perf/runs', h((req, res) => perf.runs(projectOf(res).id, req.query.testId ? String(req.query.testId) : undefined, Math.min(200, Number(req.query.limit) || 50))));
perfApi.get('/perf/runs/:id', h((req, res) => perf.run(projectOf(res).id, String(req.params.id))));
perfApi.post('/perf/runs/:id/abort', h((req, res) => { perf.abort(projectOf(res).id, String(req.params.id)); return { ok: true }; }));

perfApi.get(/^\/perf\/runs\/([\w-]+)\/report(?:\/(.*))?$/, (req, res) => {
  let dir: string;
  try { dir = perf.reportDir(projectOf(res).id, String(req.params[0])); } catch { return res.status(404).json({ error: 'Performance run not found' }); }
  sendReportFile(req, res, dir, req.params[1]);
});

export const toolsApi = express.Router();
toolsApi.get('/tools', h(async (req) => tools.list(req.query.refresh === '1')));
