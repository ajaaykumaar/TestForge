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
import fs from 'node:fs';
import path from 'node:path';
import { h, actorName } from '../lib/http';
import { projectOf, projectScope } from './core';
import { perf } from '../services/perf';
import { tools } from '../services/tools';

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

// The reports are the tools' own HTML. They are served from this origin (the session cookie is SameSite=Strict, so a
// sandboxed copy could not load its own script files), with a CSP that forbids any network call from script: a
// label or error message injected into a report can neither call the API nor send data elsewhere.
const REPORT_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; form-action 'none'; frame-ancestors 'self'; base-uri 'none'";
perfApi.get(/^\/perf\/runs\/([\w-]+)\/report(?:\/(.*))?$/, (req, res) => {
  const p = projectOf(res);
  let dir: string;
  try { dir = perf.reportDir(p.id, String(req.params[0])); } catch { return res.status(404).json({ error: 'Performance run not found' }); }
  const rel = String(req.params[1] || 'index.html');
  // A trailing-slash-less URL breaks the report's relative links.
  if (!req.params[1] && !req.path.endsWith('/')) return res.redirect(req.originalUrl.replace(/\/report(\?|$)/, '/report/$1'));
  const file = path.resolve(dir, rel);
  if (!file.startsWith(dir + path.sep) || /(^|[\\/])\./.test(rel) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.status(404).json({ error: 'Not in this report' });
  res.setHeader('Content-Security-Policy', REPORT_CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(file);
});

export const toolsApi = express.Router();
toolsApi.get('/tools', h(async (req) => tools.list(req.query.refresh === '1')));
