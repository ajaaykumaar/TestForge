/**
 * /api/projects/:pid — releases, test cycles (scope, assignments, results, exit criteria, sign-off) and test data.
 */
import express from 'express';
import { h, actorName, HttpError } from '../lib/http';
import { releases } from '../services/releases';
import { testData } from '../services/testdata';
import { runs } from '../services/runs';
import { testCases } from '../services/testcases';
import { bdd } from '../services/bdd';
import { users } from '../services/users';
import { projectRunRequest } from './project-runs';
import { projectOf, projectScope } from './core';

export const releasesApi = express.Router({ mergeParams: true });
releasesApi.use(projectScope);

const id = (v: unknown) => String(v);

// People who can work on this project (for owner / assignee pickers): names and roles only.
releasesApi.get('/members', h((_req, res) => {
  const p = projectOf(res);
  return { members: users.list().filter((u) => !u.disabled && u.role !== 'viewer' && users.canAccess({ id: u.id, name: u.name, role: u.role }, p.id)).map((u) => ({ id: u.id, name: u.name, role: u.role })) };
}));

// ── Releases ─────────────────────────────────────────────────────────
releasesApi.get('/releases', h((_req, res) => {
  const p = projectOf(res);
  return { releases: releases.list(p.id), cycles: releases.cycles(p.id).map(({ results: _r, signOffs, ...c }) => ({ ...c, signOffs: signOffs.map(({ evidence: _e, ...s }) => s) })) };
}));
releasesApi.post('/releases', h((req, res) => { res.status(201); return releases.createRelease(projectOf(res).id, req.body ?? {}, actorName(res)); }));
releasesApi.patch('/releases/:id', h((req, res) => releases.updateRelease(projectOf(res).id, id(req.params.id), req.body ?? {})));
releasesApi.delete('/releases/:id', h((req, res) => { releases.removeRelease(projectOf(res).id, id(req.params.id)); return { ok: true }; }));

// ── Cycles ───────────────────────────────────────────────────────────
releasesApi.get('/cycles/:id', h((req, res) => releases.cycle(projectOf(res).id, id(req.params.id))));
releasesApi.post('/cycles', h((req, res) => { res.status(201); return releases.createCycle(projectOf(res).id, req.body ?? {}, actorName(res)); }));
releasesApi.patch('/cycles/:id', h((req, res) => releases.updateCycle(projectOf(res).id, id(req.params.id), req.body ?? {}, actorName(res))));
releasesApi.delete('/cycles/:id', h((req, res) => { releases.removeCycle(projectOf(res).id, id(req.params.id)); return { ok: true }; }));
releasesApi.put('/cycles/:id/results/:tcId', h((req, res) => releases.setResult(projectOf(res).id, id(req.params.id), id(req.params.tcId), req.body ?? {}, actorName(res))));
releasesApi.post('/cycles/:id/run', h((req, res) => {
  const p = projectOf(res);
  const base = releases.startRunRequest(p.id, id(req.params.id));
  testCases.sync(p);
  if (!bdd.listFeatures(p.id).length) throw new HttpError(400, 'This project has no automated test cases yet');
  const request = projectRunRequest(p, { ...(req.body ?? {}), ...base, envId: (req.body ?? {}).envId || base.envId, approvedOnly: false }, actorName(res));
  request.cycleId = id(req.params.id);
  request.label = base.label;
  const run = runs.start(request);
  releases.linkRun(p.id, id(req.params.id), run.id);
  res.status(202);
  return { id: run.id, status: run.status };
}));
releasesApi.post('/cycles/:id/attach-run', h((req, res) => {
  const p = projectOf(res);
  const run = runs.get(String(req.body?.runId ?? ''));
  if (!run) throw new HttpError(404, 'Run not found');
  return releases.applyRun(p.id, id(req.params.id), run, actorName(res));
}));
releasesApi.post('/cycles/:id/signoff', h((req, res) => releases.signOff(projectOf(res).id, id(req.params.id), req.body ?? {}, actorName(res))));
releasesApi.post('/cycles/:id/reopen', h((req, res) => releases.reopen(projectOf(res).id, id(req.params.id), actorName(res), req.body?.reason)));

// ── Test data ────────────────────────────────────────────────────────
releasesApi.get('/testdata', h((_req, res) => ({ sets: testData.list(projectOf(res).id) })));
releasesApi.post('/testdata', h((req, res) => { res.status(201); return testData.create(projectOf(res).id, req.body ?? {}, actorName(res)); }));
releasesApi.put('/testdata/:id', h((req, res) => testData.update(projectOf(res).id, id(req.params.id), req.body ?? {}, actorName(res))));
releasesApi.delete('/testdata/:id', h((req, res) => { testData.remove(projectOf(res).id, id(req.params.id)); return { ok: true }; }));
