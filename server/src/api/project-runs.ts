/**
 * /api/projects/:pid — execution of a project's Cucumber suite, manual test runs and delivery (raise PR).
 *
 *   GET  /runs                       project runs (newest first)
 *   POST /runs                       start a BDD run (web browsers / emulated devices, or Appium targets for mobile)
 *   GET  /manual-runs ...            manual execution sessions with per-step results
 *   GET  /delivery                   PR gate: last validation, last run, GitHub readiness
 *   POST /delivery/pr                commit features + project steps to testforge/<project>/<slug> and open a PR
 */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { h, actorName, HttpError } from '../lib/http';
import { JsonStore } from '../lib/json-store';
import { runs, runSummary, type RunRec, type RunRequest } from '../services/runs';
import { isMobile, type Project } from '../services/projects';
import { testCases } from '../services/testcases';
import { bdd, projectRoot } from '../services/bdd';
import { github, githubSettings } from '../services/github';
import { lastValidation } from './bdd';
import { projectOf, projectScope } from './core';

export const runApi = express.Router({ mergeParams: true });
runApi.use(projectScope);

const list = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === 'string' && v ? v.split(',').filter(Boolean) : []);

// ── Automated runs ───────────────────────────────────────────────────
runApi.get('/runs', h((req, res) => runs.list(Math.min(200, Number(req.query.limit ?? 50)), projectOf(res).id).map(runSummary)));

/** Builds the run request for a project. Exported for QA agents and the scheduler. */
export function projectRunRequest(p: Project, b: Record<string, any>, actor: string): RunRequest {
  const mobile = isMobile(p);
  const tcIds = list(b.tcIds).slice(0, 500);
  const types = list(b.types);
  const req: RunRequest = {
    projectId: p.id,
    bdd: { project: p.id, platform: mobile ? 'mobile' : 'web' },
    envId: b.envId || undefined,
    targetUrl: b.envId ? undefined : (b.targetUrl || p.baseUrl || undefined),
    types, tcIds,
    approvedOnly: b.approvedOnly !== false,
    includeQuarantined: !!b.includeQuarantined,
    workers: Number(b.workers) || 2,
    retries: b.retries === undefined ? 1 : Number(b.retries),
    headed: !!b.headed,
    trace: ['on', 'off', 'retain-on-failure', 'on-first-retry'].includes(b.trace) ? b.trace : undefined,
    grep: typeof b.grep === 'string' && b.grep ? b.grep : undefined,
    trigger: typeof b.trigger === 'string' ? b.trigger.slice(0, 60) : 'Manual',
    actor,
  };
  if (mobile) {
    const targets = list(b.targets);
    if (!targets.length) throw new HttpError(400, 'Pick at least one device (emulator, simulator, real device or cloud).');
    if (!b.buildId) throw new HttpError(400, 'Pick an app build to install.');
    req.app = { buildId: String(b.buildId), targets };
  } else {
    req.browsers = list(b.browsers);
    req.devices = list(b.devices);
    if (!req.browsers.length && !req.devices.length) req.browsers = ['chromium'];
  }
  const scope = tcIds.length ? `${tcIds.length} case${tcIds.length > 1 ? 's' : ''}` : types.length ? types.join(' + ') : 'All cases';
  req.label = (typeof b.label === 'string' && b.label.trim()) ? b.label.trim().slice(0, 80) : `${p.name} · ${scope}`;
  return req;
}

runApi.post('/runs', h((req, res) => {
  const p = projectOf(res);
  const body = req.body ?? {};
  // Make sure the feature files reflect the repository before generating specs.
  testCases.sync(p);
  if (!bdd.listFeatures(p.id).length) throw new HttpError(400, 'This project has no automated test cases yet. Generate or write some first.');
  const run = runs.start(projectRunRequest(p, body, actorName(res)));
  res.status(202);
  return { id: run.id, status: run.status, command: run.command };
}));

/** Per test case outcome of a BDD run, keyed by its @<KEY>-TC-0001 tag. Worst outcome across browsers/devices wins. */
export function tcResults(run: Pick<RunRec, 'tests'>) {
  const rank: Record<string, number> = { skipped: 0, passed: 1, flaky: 2, failed: 3 };
  const by = new Map<string, string>();
  for (const t of Object.values(run.tests)) {
    const st = t.outcome === 'flaky' ? 'flaky' : t.outcome === 'skipped' || t.status === 'skipped' ? 'skipped' : t.status === 'passed' ? 'passed' : 'failed';
    for (const tag of t.tags) {
      const m = /^@?([A-Z][A-Z0-9]*-TC-\d+)$/i.exec(tag);
      if (!m) continue;
      const id = m[1].toUpperCase();
      const prev = by.get(id);
      if (!prev || rank[st] > rank[prev]) by.set(id, st);
    }
  }
  return [...by].map(([tcId, status]) => ({ tcId, status }));
}
export function recordRunResults(run: RunRec) {
  if (!run.request.bdd || !run.request.projectId) return;
  const results = tcResults(run);
  if (results.length) testCases.recordRun(run.request.projectId, results, run.id);
}
runs.onFinish((run) => recordRunResults(run));

// ── Manual execution ─────────────────────────────────────────────────
export interface ManualResult {
  result: 'pass' | 'fail' | 'blocked' | 'skipped';
  steps: ('pass' | 'fail' | 'blocked' | 'skipped' | null)[];
  notes: string; defect?: string; by: string; at: string;
}
export interface ManualRun {
  id: string; name: string; caseIds: string[]; status: 'open' | 'closed';
  results: Record<string, ManualResult>; environment?: string; build?: string;
  createdBy: string; createdAt: string; closedAt?: string;
}
const manualStores = new Map<string, JsonStore<{ runs: ManualRun[] }>>();
const manualStore = (pid: string) => {
  let s = manualStores.get(pid);
  if (!s) { s = new JsonStore<{ runs: ManualRun[] }>(`manual-runs-${pid}.json`, () => ({ runs: [] })); manualStores.set(pid, s); }
  return s;
};
const RESULTS = ['pass', 'fail', 'blocked', 'skipped'] as const;

function manualSummary(r: ManualRun) {
  const c = { pass: 0, fail: 0, blocked: 0, skipped: 0, pending: 0 };
  for (const id of r.caseIds) { const x = r.results[id]; if (x) c[x.result]++; else c.pending++; }
  return { ...r, counts: c };
}

runApi.get('/manual-runs', h((_req, res) => ({ runs: manualStore(projectOf(res).id).get().runs.map(manualSummary) })));
runApi.get('/manual-runs/:id', h((req, res) => {
  const p = projectOf(res);
  const r = manualStore(p.id).get().runs.find((x) => x.id === req.params.id);
  if (!r) throw new HttpError(404, 'Manual run not found');
  const cases = testCases.list(p.id).filter((c) => r.caseIds.includes(c.id));
  return { ...manualSummary(r), cases };
}));
runApi.post('/manual-runs', h((req, res) => {
  const p = projectOf(res);
  const b = req.body ?? {};
  const all = testCases.list(p.id).filter((c) => !['rejected', 'obsolete'].includes(c.status));
  const ids = list(b.caseIds);
  const types = list(b.types);
  const picked = ids.length ? all.filter((c) => ids.includes(c.id)) : types.length ? all.filter((c) => types.includes(c.type)) : all.filter((c) => c.automation !== 'automated');
  if (!picked.length) throw new HttpError(400, 'No test cases match. Pick cases, or a test type that has cases.');
  const run: ManualRun = {
    id: 'mr_' + randomBytes(3).toString('hex'),
    name: String(b.name || `Manual run ${new Date().toISOString().slice(0, 10)}`).slice(0, 100),
    caseIds: picked.map((c) => c.id).slice(0, 1000), status: 'open', results: {},
    environment: b.environment ? String(b.environment).slice(0, 80) : undefined,
    build: b.build ? String(b.build).slice(0, 80) : undefined,
    createdBy: actorName(res), createdAt: new Date().toISOString(),
  };
  manualStore(p.id).update((d) => { d.runs.unshift(run); d.runs = d.runs.slice(0, 200); });
  res.status(201);
  return manualSummary(run);
}));
runApi.put('/manual-runs/:id/results/:tcId', h((req, res) => {
  const p = projectOf(res);
  const b = req.body ?? {};
  if (!RESULTS.includes(b.result)) throw new HttpError(400, 'result must be pass, fail, blocked or skipped');
  let out: ManualRun | undefined;
  manualStore(p.id).update((d) => {
    const r = d.runs.find((x) => x.id === req.params.id);
    if (!r) throw new HttpError(404, 'Manual run not found');
    if (r.status === 'closed') throw new HttpError(409, 'This manual run is closed.');
    if (!r.caseIds.includes(req.params.tcId)) throw new HttpError(404, 'That case is not in this run');
    r.results[req.params.tcId] = {
      result: b.result,
      steps: Array.isArray(b.steps) ? b.steps.slice(0, 100).map((s: unknown) => (RESULTS as readonly unknown[]).includes(s) ? s as ManualResult['steps'][number] : null) : [],
      notes: String(b.notes ?? '').slice(0, 4000), defect: b.defect ? String(b.defect).slice(0, 60) : undefined,
      by: actorName(res), at: new Date().toISOString(),
    };
    out = r;
  });
  const x = out!.results[req.params.tcId];
  testCases.recordManual(p.id, req.params.tcId, { result: x.result, at: x.at, by: x.by, defect: x.defect });
  return manualSummary(out!);
}));
runApi.post('/manual-runs/:id/close', h((req, res) => {
  let out: ManualRun | undefined;
  manualStore(projectOf(res).id).update((d) => {
    const r = d.runs.find((x) => x.id === req.params.id);
    if (!r) throw new HttpError(404, 'Manual run not found');
    r.status = req.body?.reopen ? 'open' : 'closed';
    r.closedAt = r.status === 'closed' ? new Date().toISOString() : undefined;
    out = r;
  });
  return manualSummary(out!);
}));
runApi.delete('/manual-runs/:id', h((req, res) => {
  manualStore(projectOf(res).id).update((d) => { d.runs = d.runs.filter((x) => x.id !== req.params.id); });
  return { ok: true };
}));

// ── Delivery (raise PR) ──────────────────────────────────────────────
function projectFiles(pid: string) {
  const root = projectRoot(pid);
  const out: { rel: string; abs: string }[] = [];
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else if (/\.(feature|ts|md)$/.test(e.name)) out.push({ abs, rel: path.relative(root, abs).split(path.sep).join('/') });
    }
  };
  walk(path.join(root, 'features'));
  walk(path.join(root, 'steps'));
  return out;
}

/** The gate: a passing validation that is newer than every feature/step file. */
function gate(p: Project) {
  const v = lastValidation(p.id);
  const files = projectFiles(p.id);
  const newest = files.reduce((m, f) => Math.max(m, fs.statSync(f.abs).mtimeMs), 0);
  const fresh = !!v && Date.parse(v.at) >= newest - 1000;
  const lastRun = runs.list(200, p.id).find((r) => r.request.bdd && !['queued', 'running'].includes(r.status));
  const problems: string[] = [];
  if (!files.length) problems.push('No feature files to deliver.');
  if (!v) problems.push('The Test validator has not been run.');
  else if (!v.ok) problems.push('The last validation failed. Fix the errors and validate again.');
  else if (!v.deep) problems.push('The last validation skipped the deep checks (step code, generation, discovery).');
  if (v && !fresh) problems.push('Features or steps changed after the last validation. Validate again.');
  return {
    ok: problems.length === 0, problems,
    validation: v ? { at: v.at, by: v.by, ok: v.ok, deep: v.deep, features: v.features.length, errors: v.features.reduce((n, f) => n + f.errors, 0), warnings: v.features.reduce((n, f) => n + f.warnings, 0) } : null,
    lastRun: lastRun ? runSummary(lastRun) : null,
    files: files.map((f) => f.rel),
  };
}

runApi.get('/delivery', h(async (_req, res) => {
  const p = projectOf(res);
  const gh = githubSettings();
  let githubStatus: unknown = { configured: false };
  try { githubStatus = await github.status(); } catch (e) { githubStatus = { configured: false, error: (e as Error).message }; }
  return { gate: gate(p), github: githubStatus, repo: gh.repo || null, base: gh.baseBranch, root: `${gh.projectsRoot}/${p.id}`, suggestedBranch: `testforge/${p.id}/update-${new Date().toISOString().slice(0, 10)}` };
}));

runApi.post('/delivery/pr', h(async (req, res) => {
  const p = projectOf(res);
  const b = req.body ?? {};
  const g = gate(p);
  if (!g.ok) throw new HttpError(409, `PR gate failed:\n${g.problems.join('\n')}`);
  const slugPart = String(b.slug || `update-${new Date().toISOString().slice(0, 10)}`).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'update';
  const branch = `testforge/${p.id}/${slugPart}`;
  const { projectsRoot } = githubSettings();
  const root = `${projectsRoot}/${p.id}`;
  const files = projectFiles(p.id).map((f) => ({ path: `${root}/${f.rel}`, content: fs.readFileSync(f.abs, 'utf8') }));
  await github.ensureBranch(branch);
  const title = String(b.title || `test(${p.key}): update ${p.name} test suite`).slice(0, 120);
  const commit = await github.commitFiles(branch, files, `${title}\n\nProject: ${p.name} (${p.key})\nDelivered by TestForge.`, root);
  const s = testCases.summary(p.id);
  const lr = g.lastRun;
  const body = [
    `## ${p.name} (${p.key}): Cucumber test suite`,
    '',
    `| Test cases | Automated | Approved | Features |`, `|---|---|---|---|`, `| ${s.total} | ${s.automated} | ${s.approved} | ${g.files.filter((f) => f.endsWith('.feature')).length} |`,
    '',
    `**Test validator:** passed on ${g.validation!.at} by ${g.validation!.by} (${g.validation!.warnings} warning(s)).`,
    lr ? `**Last run:** \`${lr.id}\`: ${lr.status.toUpperCase()} (${lr.counts.passed} passed, ${lr.counts.failed} failed, ${lr.counts.flaky} flaky)` : '**Last run:** none yet.',
    `**Raised by:** ${actorName(res)} via TestForge`,
    ...(b.notes ? ['', String(b.notes).slice(0, 4000)] : []),
    '',
    '### Reviewer checklist',
    '- [ ] Scenarios describe behaviour in business language',
    '- [ ] Each scenario has a test-case id tag and a type tag',
    '- [ ] No hard-coded URLs, secrets or hard waits',
    '- [ ] New step definitions are reusable and typed',
    '',
    '_Delivered by TestForge (pull request only; no direct pushes)._',
  ].join('\n');
  const pr = await github.openPullRequest({ branch, title, body, labels: ['testforge', `project:${p.key.toLowerCase()}`], draft: !!b.draft, reviewers: list(b.reviewers) });
  return { branch, commit, pr, files: files.length };
}));


/** Links a logged defect to a manual result (run + case) and to the case's last manual result. */
export function linkManualDefect(pid: string, manualRunId: string | undefined, tcId: string, key: string) {
  if (manualRunId) manualStore(pid).update((d) => { const r = d.runs.find((x) => x.id === manualRunId); const res = r?.results[tcId]; if (res) res.defect = key; });
  const c = testCases.list(pid).find((x) => x.id === tcId);
  if (c?.lastManual) testCases.recordManual(pid, tcId, { ...c.lastManual, defect: key });
}
