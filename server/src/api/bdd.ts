/** /api/projects/:pid/bdd/* — feature files, step definitions, step catalogue and the Test validator. */
import express from 'express';
import { h, actorName } from '../lib/http';
import { JsonStore } from '../lib/json-store';
import { bdd, deepValidate, validateFeatureText, type FeatureValidation, type Check } from '../services/bdd';
import { projectOf, projectScope } from './core';

export const bddApi = express.Router({ mergeParams: true });
bddApi.use(projectScope);

export interface ValidationRun {
  at: string; by: string; ok: boolean; deep: boolean; durationMs: number;
  features: (Pick<FeatureValidation, 'file' | 'ok' | 'errors' | 'warnings' | 'checks'> & { name?: string; scenarios: number })[];
  project?: { checks: Check[]; tests: number };
}
const history = new JsonStore<Record<string, ValidationRun[]>>('validations.json', () => ({}));
export const lastValidation = (pid: string) => history.get()[pid]?.[0];

const kind = (v: unknown) => (v === 'steps' ? 'steps' : 'features');

bddApi.get('/features', h((_req, res) => ({ features: bdd.listFeatures(projectOf(res).id) })));
bddApi.get('/file', h((req, res) => ({ path: String(req.query.path), text: bdd.readFile(projectOf(res).id, String(req.query.path ?? ''), kind(req.query.kind)) })));
bddApi.put('/features', h((req, res) => {
  const p = projectOf(res);
  bdd.ensureProject(p);
  const { group, name, text } = req.body ?? {};
  const v = validateFeatureText(p, String(text ?? ''));
  if (v.checks[0].status === 'fail') return { saved: false, validation: v };
  const f = bdd.writeFeature(p.id, String(group ?? 'general'), String(name ?? ''), String(text));
  return { saved: true, file: f.rel, validation: { ...v, file: f.rel } };
}));
bddApi.delete('/file', h((req, res) => { bdd.deleteFile(projectOf(res).id, String(req.query.path ?? ''), kind(req.query.kind)); return { ok: true }; }));

bddApi.get('/steps', h((_req, res) => {
  const p = projectOf(res);
  return { files: bdd.listSteps(p.id), catalogue: bdd.catalogue(p) };
}));
bddApi.post('/steps', h((req, res) => { bdd.ensureProject(projectOf(res)); return bdd.writeSteps(projectOf(res).id, String(req.body?.name ?? ''), String(req.body?.code ?? '')); }));

/** Fast validation of one feature: unsaved text, or a saved file. */
bddApi.post('/validate', h((req, res) => {
  const p = projectOf(res);
  const file = req.body?.file ? String(req.body.file) : undefined;
  const text = file ? bdd.readFile(p.id, file, 'features') : String(req.body?.text ?? '');
  return validateFeatureText(p, text, file);
}));

/** Validates every feature (fast), plus step code, generation and discovery when deep=true. Recorded for the PR gate. */
bddApi.post('/validate-all', h(async (req, res) => {
  const p = projectOf(res);
  const t0 = Date.now();
  const features = bdd.listFeatures(p.id).map((f) => {
    const v = validateFeatureText(p, bdd.readFile(p.id, f.file, 'features'), f.file);
    return { file: f.file, name: v.feature?.name, scenarios: v.feature?.scenarios.length ?? 0, ok: v.ok, errors: v.errors, warnings: v.warnings, checks: v.checks };
  });
  const deep = req.body?.deep !== false;
  const d = deep ? await deepValidate(p) : null;
  const run: ValidationRun = {
    at: new Date().toISOString(), by: actorName(res), deep, durationMs: Date.now() - t0,
    ok: features.every((f) => f.ok) && (!d || d.checks.every((c) => c.status !== 'fail')) && features.length > 0,
    features, project: d ? { checks: d.checks, tests: d.tests.length } : undefined,
  };
  history.update((all) => { all[p.id] = [run, ...(all[p.id] ?? [])].slice(0, 20); });
  return run;
}));
bddApi.get('/validations', h((_req, res) => ({ runs: history.get()[projectOf(res).id] ?? [] })));
