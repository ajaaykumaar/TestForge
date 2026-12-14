import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config, DOCS_DIR, FRAMEWORK_DIR } from './config';
import { readAudit } from './lib/audit';
import { runNode, playwrightCli } from './lib/proc';
import type { Principal } from './lib/security';
import { agents } from './services/agents';
import { dashboardStats, runReport } from './services/analysis';
import { extractSteps, getCatalog, invalidateCatalog } from './services/catalog';
import { deleteGenerated, listGenerated, readGenerated, saveSpec, STORY_KEY_RE, validate } from './services/generated';
import { github, GitHubError } from './services/github';
import { sendTestNotification } from './services/notify';
import { runs, runSummary, slimTest, type RunRequest } from './services/runs';
import { environments, integrations, quarantine, secrets } from './services/settings';
import { workItems } from './services/workitems';
import { reschedule } from './services/scheduler';

type Handler = (req: Request, res: Response) => unknown;
/** Wraps async handlers: thrown errors become JSON { error } with a sensible status. */
const h = (fn: Handler) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) {
    const err = e as Error & { status?: number };
    const status = err instanceof GitHubError ? err.status : /not found/i.test(err.message) ? 404 : 400;
    if (!res.headersSent) res.status(status).json({ error: err.message });
    else next(err);
  }
};

/** Name of the signed-in user (set by the access-control middleware); 'local' in single-user mode. */
const actor = (res: Response) => (res.locals.principal as Principal | null)?.name ?? 'local';

export const api = express.Router();
api.use(express.json({ limit: '1mb' }));

api.get('/audit', h((req) => readAudit(Math.min(1000, Number(req.query.limit ?? 200)), req.query.actor ? String(req.query.actor) : undefined)));

// ── Meta ──────────────────────────────────────────────────────────────
let pwVersion = '';
api.get('/meta', h(async () => {
  if (!pwVersion) {
    try { pwVersion = JSON.parse(fs.readFileSync(require.resolve('@playwright/test/package.json', { paths: [FRAMEWORK_DIR] }), 'utf8')).version; } catch { pwVersion = 'n/a'; }
  }
  const gh = await github.status().catch(() => ({ configured: false }));
  const active = runs.active();
  return {
    workspace: config.workspace,
    playwrightVersion: pwVersion,
    git: { branch: process.env.GITHUB_HEAD_REF || process.env.GIT_BRANCH || 'local', sha: (process.env.GITHUB_SHA || process.env.GIT_SHA || '').slice(0, 7) || 'workspace' },
    github: gh,
    runningRuns: active.filter((r) => r.status === 'running').length,
    queuedRuns: active.filter((r) => r.status === 'queued').length,
    maxWorkers: config.maxWorkers,
    busyWorkers: active.reduce((s, r) => s + (r.status === 'running' ? r.workers : 0), 0),
  };
}));

// ── Runs ──────────────────────────────────────────────────────────────
api.post('/runs/start', h((req, res) => {
  // updateSnapshots is admin-only (/baselines/update); agentId is set by the agent service only.
  const run = runs.start({ ...(req.body as RunRequest), updateSnapshots: undefined, agentId: undefined, trigger: (req.body as RunRequest).trigger ?? 'Manual', actor: actor(res) });
  res.status(202);
  return { id: run.id, status: run.status, command: run.command, statusUrl: `/api/runs/${run.id}/status`, ws: { path: '/ws', subscribe: { type: 'subscribe', runId: run.id } } };
}));
api.get('/runs', h((req) => runs.list(Number(req.query.limit ?? 50)).map(runSummary)));
api.get('/runs/latest', h((req) => {
  const done = req.query.finished === '1';
  const r = runs.latest((x) => !done || !['queued', 'running'].includes(x.status));
  if (!r) throw new Error('No runs found');
  return runSummary(r);
}));
api.get('/runs/:id/status', h((req) => {
  const r = runs.get(String(req.params.id));
  if (!r) throw new Error('Run not found');
  return { ...runSummary(r), tests: Object.values(r.tests).map(slimTest) };
}));
api.get('/runs/:id', h((req) => {
  const r = runs.get(String(req.params.id));
  if (!r) throw new Error('Run not found');
  return r;
}));
api.get('/runs/:id/tests/:testId/frame', h((req) => runs.frame(String(req.params.id), String(req.params.testId)) ?? null));
api.post('/runs/:id/abort', h((req) => runSummary(runs.abort(String(req.params.id)))));
api.get('/runs/:id/report', h((req) => {
  const r = runs.get(String(req.params.id));
  if (!r) throw new Error('Run not found');
  return runReport(r);
}));
api.post('/runs/:id/tests/:testId/flag', h((req) => slimTest(runs.flagTest(String(req.params.id), String(req.params.testId), req.body?.flagged !== false))));

// ── Visual baselines ─────────────────────────────────────────────────
/** Re-runs the selected visual test(s) with --update-snapshots=all against the same target; returns the new run. */
api.post('/baselines/update', h((req, res) => {
  const { runId, testIds, files, projects, envId, targetUrl } = req.body ?? {};
  let fileList: string[] = Array.isArray(files) ? files : [];
  let projectList: string[] = Array.isArray(projects) ? projects : [];
  let baseEnv = envId;
  let baseUrl = targetUrl;
  if (runId) {
    const src = runs.get(String(runId));
    if (!src) throw new Error('Run not found');
    const picked = Object.values(src.tests).filter((t) => (Array.isArray(testIds) && testIds.length ? testIds.includes(t.id) : t.tags.includes('@visual')));
    if (!picked.length) throw new Error('No visual tests selected');
    fileList = [...new Set(picked.map((t) => `${t.file.startsWith('tests/') ? t.file : 'tests/' + t.file}:${t.line}`))];
    projectList = [...new Set(picked.map((t) => t.project))];
    baseEnv ??= src.env.id === 'adhoc' ? undefined : src.env.id;
    baseUrl ??= src.env.baseURL;
  }
  if (!fileList.length) fileList = ['tests/visual'];
  const run = runs.start({
    envId: baseEnv, targetUrl: baseUrl, files: fileList, projects: projectList.length ? projectList : ['chromium'],
    updateSnapshots: true, workers: 2, retries: 0, label: 'Baseline update', trigger: 'Approve Baseline', actor: actor(res),
  });
  res.status(202);
  return { id: run.id, status: run.status, command: run.command };
}));

// ── Catalog / test cases ─────────────────────────────────────────────
api.get('/catalog', h((req) => getCatalog(req.query.refresh === '1')));
api.get('/catalog/steps', h((req) => extractSteps(String(req.query.file ?? ''), Number(req.query.line ?? 1))));
api.get('/catalog/source', h((req) => {
  const rel = String(req.query.file ?? '');
  const abs = path.join(FRAMEWORK_DIR, rel);
  if (!abs.startsWith(path.join(FRAMEWORK_DIR, 'tests') + path.sep) || !/\.(spec|setup)\.ts$/.test(abs) || !fs.existsSync(abs)) throw new Error('Spec not found');
  return { file: rel, absolutePath: abs, source: fs.readFileSync(abs, 'utf8') };
}));

// ── AI-generated specs ───────────────────────────────────────────────
api.get('/generated', h(() => listGenerated()));
api.get('/generated/file', h((req) => ({ file: req.query.file, source: readGenerated(String(req.query.file)) })));
api.post('/generated', h(async (req, res) => {
  const { storyKey, name, source, overwrite } = req.body ?? {};
  if (typeof source !== 'string' || !source.trim()) throw new Error('source is required');
  const result = await saveSpec({ storyKey: String(storyKey ?? '').toUpperCase(), name: String(name ?? ''), source, overwrite: !!overwrite });
  res.status(result.ok ? 201 : 422);
  return result;
}));
api.post('/generated/validate', h(async (req) => {
  const file = String(req.body?.file ?? '');
  const story = file.match(/tests\/generated\/([A-Z][A-Z0-9]+-\d+)\//)?.[1];
  if (!story) throw new Error('file must be under tests/generated/<STORY-KEY>/');
  return validate(file, story);
}));
api.delete('/generated', h((req) => { deleteGenerated(String(req.query.file ?? '')); return { ok: true }; }));
api.get('/authoring-guide', h(() => ({ markdown: fs.readFileSync(path.join(DOCS_DIR, 'AI_TEST_AUTHORING.md'), 'utf8') })));
api.get('/framework-context', h(() => frameworkContext()));

// ── Sprints / epics / stories + GitHub (PR-only) ─────────────────────
api.get('/workitems', h(() => workItems.tree()));
api.post('/workitems/branch', h((req) => workItems.createBranch(req.body ?? {})));
api.post('/workitems/:key/pr', h((req, res) => workItems.raisePullRequest(String(req.params.key).toUpperCase(), { draft: req.body?.draft, reviewers: req.body?.reviewers, raisedBy: actor(res) })));
api.post('/workitems/:key/run', h((req, res) => {
  const key = String(req.params.key).toUpperCase();
  if (!STORY_KEY_RE.test(key) && !/^sprint-[a-z0-9.]+$/i.test(key)) throw new Error('Key must be a story/epic key (CHK-101) or sprint-<n>');
  const tag = /^sprint-/i.test(key) ? `@${key.toLowerCase()}` : `@(story|epic)-${key}`;
  const b = req.body ?? {};
  const run = runs.start({ envId: b.envId, targetUrl: b.targetUrl, browsers: b.browsers ?? ['chromium'], workers: b.workers ?? 4, retries: b.retries ?? 1, grep: `${tag}\\b`, label: `Work item ${key}`, trigger: 'Work item', actor: actor(res) });
  res.status(202);
  return { id: run.id, status: run.status, command: run.command };
}));
api.get('/github/status', h(() => github.status()));

// ── QA agents (preselected checks, on demand or scheduled) ───────────
api.get('/agents', h(() => agents.list()));
api.get('/agents/catalogue', h(() => agents.catalogue()));
api.get('/agents/executions', h((req) => agents.executions(req.query.agent ? String(req.query.agent) : undefined, Math.min(300, Number(req.query.limit ?? 50)))));
api.get('/agents/executions/:execId', h((req) => agents.execution(String(req.params.execId))));
api.get('/agents/:id', h((req) => agents.view(agents.get(String(req.params.id)))));
api.post('/agents', h((req, res) => { res.status(201); return agents.create(req.body ?? {}, actor(res)); }));
api.patch('/agents/:id', h((req, res) => agents.update(String(req.params.id), req.body ?? {}, actor(res))));
api.delete('/agents/:id', h((req) => { agents.remove(String(req.params.id)); return { ok: true }; }));
api.post('/agents/:id/run', h((req, res) => { res.status(202); return agents.run(String(req.params.id), actor(res)); }));
api.post('/agents/:id/abort', h((req) => agents.abort(String(req.params.id))));

// ── Environments & auth ──────────────────────────────────────────────
api.get('/environments', h(() => environments.list()));
api.post('/environments', h((req, res) => { res.status(201); return environments.upsert(req.body ?? {}); }));
api.put('/environments/:id', h((req) => environments.upsert({ ...(req.body ?? {}), id: String(req.params.id) })));
api.delete('/environments/:id', h((req) => { environments.remove(String(req.params.id)); return { ok: true }; }));
/** Refreshes storageState for the environment by running only the auth `setup` project with TF_FORCE_AUTH=1. */
api.post('/environments/:id/auth/refresh', h((req, res) => {
  const env = environments.get(String(req.params.id));
  if (!env) throw new Error('Environment not found');
  const run = runs.start({ envId: env.id, projects: ['setup'], forceAuth: true, workers: 2, retries: 0, label: `Refresh auth · ${env.name}`, trigger: 'Refresh Auth', actor: actor(res) });
  res.status(202);
  return { id: run.id, status: run.status };
}));
api.post('/environments/:id/probe', h(async (req) => {
  const env = environments.get(String(req.params.id));
  if (!env) throw new Error('Environment not found');
  const t0 = Date.now();
  try {
    const r = await fetch(env.baseURL, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    return { ok: r.status < 400, status: r.status, ms: Date.now() - t0, csp: !!r.headers.get('content-security-policy') };
  } catch (e) {
    return { ok: false, status: null, ms: Date.now() - t0, error: (e as Error).message };
  }
}));

// ── Secrets ──────────────────────────────────────────────────────────
api.get('/secrets', h(() => secrets.list()));
api.post('/secrets', h((req, res) => { secrets.set(String(req.body?.key ?? ''), String(req.body?.value ?? '')); res.status(201); return { ok: true }; }));
api.post('/secrets/:key/rotate', h((req) => { secrets.set(String(req.params.key), String(req.body?.value ?? '')); return { ok: true }; }));
api.delete('/secrets/:key', h((req) => { secrets.remove(String(req.params.key)); return { ok: true }; }));

// ── Integrations, quarantine, stats ──────────────────────────────────
api.get('/integrations', h(() => integrations.list()));
api.patch('/integrations/:id', h((req) => { const out = integrations.update(String(req.params.id), req.body ?? {}); reschedule(); return out; }));
api.post('/integrations/slack-pr/test', h(async () => sendTestNotification(config.publicUrl)));
api.get('/quarantine', h(() => quarantine.list()));
api.post('/quarantine', h((req) => { quarantine.add(req.body?.tests ?? []); return quarantine.list(); }));
api.delete('/quarantine', h((req) => { quarantine.remove(req.body?.testIds ?? []); return quarantine.list(); }));
api.get('/stats', h(() => dashboardStats()));

// ── Inbound CI trigger (bearer token) ────────────────────────────────
api.post('/hooks/trigger', h((req, res) => {
  if (!config.triggerToken) { res.status(404); return { error: 'Trigger hook disabled (set TF_TRIGGER_TOKEN)' }; }
  if (req.headers.authorization !== `Bearer ${config.triggerToken}`) { res.status(401); return { error: 'Invalid token' }; }
  const run = runs.start({ ...(req.body as RunRequest), updateSnapshots: undefined, agentId: undefined, trigger: (req.body as RunRequest)?.trigger ?? 'CI webhook', actor: 'ci-webhook' });
  res.status(202);
  return { id: run.id, statusUrl: `/api/runs/${run.id}/status` };
}));

api.post('/catalog/refresh', h(async () => { invalidateCatalog(); return getCatalog(true); }));
api.get('/health', h(async () => ({ status: 'ok', playwright: (await runNode(playwrightCli(), ['--version'])).stdout.trim() })));

/** Compact API surface of pages/components/fixtures, extracted from source, for AI prompts. */
function frameworkContext() {
  const read = (dir: string) => fs.readdirSync(path.join(FRAMEWORK_DIR, dir)).filter((f) => f.endsWith('.ts') && f !== 'index.ts').map((f) => {
    const src = fs.readFileSync(path.join(FRAMEWORK_DIR, dir, f), 'utf8');
    const classes = [...src.matchAll(/export (?:abstract )?class (\w+)(?: extends (\w+))?/g)].map((m) => ({ name: m[1], extends: m[2] }));
    const methods = [...src.matchAll(/^\s{2}(?:async )?(\w+)\(([^)]*)\)(?::\s*[^{]+)?\s*\{/gm)].map((m) => `${m[1]}(${m[2].replace(/\s+/g, ' ')})`).filter((m) => !/^(constructor|if|for|while|switch|get)\(/.test(m));
    const ui = [...src.matchAll(/^\s{4}(\w+): this\./gm)].map((m) => m[1]);
    const routePath = src.match(/readonly path(?:: string)? = '([^']+)'/)?.[1];
    return { file: `${dir}/${f}`, classes, path: routePath, methods, uiLocators: ui };
  });
  return {
    pages: read('pages'),
    components: read('components'),
    pageManager: 'pm.home | pm.login | pm.catalog | pm.cart | pm.checkout | pm.orders | pm.adminOrders | pm.product(id)',
    fixtures: ['page', 'pm', 'diagnostics', 'actor(role)', 'api', 'apiAs(role)', 'gql', 'network'],
    matchers: ['toMatchSchema(zodSchema)', 'toBeWithinBudget(budget, label)'],
    tags: { types: ['@smoke', '@sanity', '@e2e', '@regression', '@api', '@visual', '@a11y', '@perf', '@security', '@crossbrowser'], traceability: ['@sprint-<n>', '@epic-<KEY>', '@story-<KEY>'], other: ['@destructive'] },
    examples: ['tests/regression/cart-promo.spec.ts', 'tests/e2e/checkout-multi-role.spec.ts', 'tests/api/catalog-contract.api.spec.ts'],
  };
}
