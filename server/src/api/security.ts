/**
 * Security scans (OWASP ZAP baseline) and Postman collections (Newman) for a project.
 *   GET  /security/scans                       history          POST /security/scans {envId?, options?}
 *   GET  /security/scans/:id                   alerts, counts, log
 *   POST /security/scans/:id/abort
 *   POST /security/scans/:id/alerts/:ref/defect   {fileTo?} → defect (an alert already filed returns its defect)
 *   GET  /security/scans/:id/report/…          ZAP's HTML report
 *
 *   GET  /collections                          POST /collections {name?, content? | (generated), envId?, variables?}
 *   GET  /collections/:id/content              PUT /collections/:id   DELETE /collections/:id
 *   POST /collections/:id/run {envId?}         GET /collections/runs?collectionId=   GET /collections/runs/:id
 *   POST /collections/runs/:id/abort           POST /collections/runs/:id/requests/:index/defect {fileTo?}
 */
import express from 'express';
import { h, actorName } from '../lib/http';
import { sendReportFile } from '../lib/tool-runner';
import { projectOf, projectScope } from './core';
import { security } from '../services/security';
import { collections } from '../services/collections';

export const securityApi = express.Router({ mergeParams: true });
securityApi.use('/security', projectScope);
securityApi.use('/collections', projectScope);

securityApi.get('/security/scans', h((_req, res) => security.list(projectOf(res).id)));
securityApi.post('/security/scans', h((req, res) => { res.status(202); return security.start(projectOf(res), req.body ?? {}, actorName(res)); }));
securityApi.get('/security/scans/:id', h((req, res) => security.get(projectOf(res).id, String(req.params.id))));
securityApi.post('/security/scans/:id/abort', h((req, res) => { security.abort(projectOf(res).id, String(req.params.id)); return { ok: true }; }));
securityApi.post('/security/scans/:id/alerts/:ref/defect', h((req, res) =>
  security.fileAlert(projectOf(res), String(req.params.id), String(req.params.ref), actorName(res), req.body?.fileTo ? String(req.body.fileTo) : undefined)));
securityApi.get(/^\/security\/scans\/([\w-]+)\/report(?:\/(.*))?$/, (req, res) => {
  let dir: string;
  try { dir = security.reportDir(projectOf(res).id, String(req.params[0])); } catch { return res.status(404).json({ error: 'Security scan not found' }); }
  sendReportFile(req, res, dir, req.params[1]);
});

securityApi.get('/collections', h((_req, res) => collections.list(projectOf(res).id)));
securityApi.post('/collections', h((req, res) => { res.status(201); return collections.create(projectOf(res), req.body ?? {}, actorName(res)); }));
securityApi.get('/collections/runs', h((req, res) => collections.runs(projectOf(res).id, req.query.collectionId ? String(req.query.collectionId) : undefined, Math.min(200, Number(req.query.limit) || 50))));
securityApi.get('/collections/runs/:id', h((req, res) => collections.run(projectOf(res).id, String(req.params.id))));
securityApi.post('/collections/runs/:id/abort', h((req, res) => { collections.abort(projectOf(res).id, String(req.params.id)); return { ok: true }; }));
securityApi.post('/collections/runs/:id/requests/:index/defect', h((req, res) =>
  collections.fileRequest(projectOf(res), String(req.params.id), Number(req.params.index), actorName(res), req.body?.fileTo ? String(req.body.fileTo) : undefined)));
securityApi.get('/collections/:id/content', h((req, res) => collections.content(projectOf(res).id, String(req.params.id))));
securityApi.put('/collections/:id', h((req, res) => collections.update(projectOf(res), String(req.params.id), req.body ?? {})));
securityApi.delete('/collections/:id', h((req, res) => { collections.remove(projectOf(res).id, String(req.params.id)); return { ok: true }; }));
securityApi.post('/collections/:id/run', h((req, res) => {
  res.status(202);
  return collections.start(projectOf(res), String(req.params.id), actorName(res), { envId: req.body?.envId === undefined ? undefined : String(req.body.envId) });
}));
