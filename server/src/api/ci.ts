/**
 * /api/projects/:pid/ci — called by pipelines (GitHub Actions, GitLab CI, Jenkins, Azure DevOps) with a
 * personal API token or a runner service token.
 *   POST /ci/runs                {agent?, types?, tcIds?, browsers?, envId?, ctx:{provider, repo, sha, ref, pr, buildUrl}}
 *   GET  /ci/runs                recent CI jobs of the project
 *   GET  /ci/runs/:id            state (pending | success | failure | error), summary, counts, link
 *   GET  /ci/runs/:id/junit.xml  JUnit report of the (agent's) run
 */
import express from 'express';
import { h, actorName, HttpError } from '../lib/http';
import { projectOf, projectScope } from './core';
import { projectRunRequest } from './project-runs';
import { runs } from '../services/runs';
import { agents } from '../services/agents';
import { testCases } from '../services/testcases';
import { bdd } from '../services/bdd';
import { ci, cleanContext, triggerLabel, junitXml } from '../services/ci';

export const ciApi = express.Router({ mergeParams: true });
ciApi.use(projectScope);

ciApi.post('/ci/runs', h((req, res) => {
  const p = projectOf(res);
  const b = req.body ?? {};
  const ctx = cleanContext(b.ctx);
  const actor = actorName(res);
  const trigger = triggerLabel(ctx);
  res.status(202);
  if (b.agent) {
    const a = agents.list(p.id).find((x) => x.id === b.agent || x.name.toLowerCase() === String(b.agent).toLowerCase());
    if (!a) throw new HttpError(404, `No agent "${b.agent}" in project ${p.name}`);
    if (!a.enabled) throw new HttpError(409, `Agent "${a.name}" is disabled`);
    const e = agents.run(a.id, actor, trigger);
    return ci.record({ projectId: p.id, kind: 'agent', execId: e.id, agentId: a.id, ctx, actor });
  }
  testCases.sync(p);
  if (!bdd.listFeatures(p.id).length) throw new HttpError(400, 'This project has no automated test cases yet.');
  const run = runs.start(projectRunRequest(p, { ...b, trigger, label: b.label || `${p.name} · ${trigger}` }, actor));
  return ci.record({ projectId: p.id, kind: 'run', runId: run.id, ctx, actor });
}));
ciApi.get('/ci/runs', h((_req, res) => ci.list(projectOf(res).id)));
ciApi.get('/ci/runs/:id', h((req, res) => ci.get(projectOf(res).id, String(req.params.id)).view));
ciApi.get('/ci/runs/:id/junit.xml', h((req, res) => {
  const p = projectOf(res);
  const { view } = ci.get(p.id, String(req.params.id));
  const run = view.runId ? runs.get(view.runId) : undefined;
  if (!run) throw new HttpError(404, 'No run yet for this job');
  res.type('application/xml').attachment(`testforge-${run.id}.xml`).send(junitXml(run, p));
}));
