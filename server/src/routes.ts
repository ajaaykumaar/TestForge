import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config, FRAMEWORK_DIR } from './config';
import { configureProvider, generateSpec, listProviders, testProvider } from './services/ai';
import { authoringGuide, authoringPrompt, frameworkContext } from './services/context';
import { findingsOf } from './services/findings';
import { deviceLab } from './services/devices';
import { appium } from './services/appium';
import { notifications } from './services/notifications';
import { mailer } from './services/mailer';
import { sso } from './services/sso';
import { selftest } from './services/selftest';
import { configureTracker, fileBug, filedBugs, importStories, listEpics, listStories, listTrackers, TrackerError } from './services/trackers';
import { configureChannel, digestStats, listChannels, sendDigest, testChannel } from './services/chat';
import { DIGEST_PERIODS, type DigestPeriod } from './lib/chat';
import { readAudit } from './lib/audit';
import { storageStatus } from './lib/storage';
import { runNode, playwrightCli } from './lib/proc';
import { safeEqual, type Principal } from './lib/security';
import { agents } from './services/agents';
import { dashboardStats, runReport } from './services/analysis';
import { extractSteps, getCatalog, invalidateCatalog } from './services/catalog';
import { deleteGenerated, listGenerated, readGenerated, saveSpec, STORY_KEY_RE, validate } from './services/generated';
import { github, GitHubError } from './services/github';
import { sendTestNotification } from './services/notify';
import { runs, runSummary, slimTest, runProject, type RunRequest, type RunRec } from './services/runs';
import { users } from './services/users';
import { principal } from './lib/http';
import { environments, integrations, quarantine, secrets } from './services/settings';
import { workItems } from './services/workitems';
import { exportName, testPlans, toCsv, toMarkdown, toXlsx } from './services/testplans';
import { reschedule } from './services/scheduler';

type Handler = (req: Request, res: Response) => unknown;
/** Wraps async handlers: thrown errors become JSON { error } with a sensible status. */
const h = (fn: Handler) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) {
    const err = e as Error & { status?: number };
    const status = err instanceof GitHubError || err instanceof TrackerError ? err.status : /not found/i.test(err.message) ? 404 : 400;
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
  const run = runs.start({ ...(req.body as RunRequest), updateSnapshots: undefined, agentId: undefined, explore: undefined, bdd: undefined, projectId: undefined, trigger: (req.body as RunRequest).trigger ?? 'Manual', actor: actor(res) });
  res.status(202);
  return { id: run.id, status: run.status, command: run.command, statusUrl: `/api/runs/${run.id}/status`, ws: { path: '/ws', subscribe: { type: 'subscribe', runId: run.id } } };
}));
const visible = (res: express.Response) => (r: RunRec) => { const who = principal(res); return !who || users.canAccess(who, runProject(r)); };
api.get('/runs', h((req, res) => runs.list(Math.min(500, Number(req.query.limit ?? 50)) * 4).filter(visible(res)).slice(0, Math.min(500, Number(req.query.limit ?? 50))).map(runSummary)));
api.get('/runs/latest', h((req, res) => {
  const done = req.query.finished === '1';
  const ok = visible(res);
  const r = runs.latest((x) => ok(x) && (!done || !['queued', 'running'].includes(x.status)));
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
// ── Exploratory testing ──────────────────────────────────────────────
api.post('/explore', h((req, res) => {
  const b = req.body ?? {};
  const envRec = b.envId ? environments.get(String(b.envId)) : undefined;
  if (b.envId && !envRec) throw new Error(`Unknown environment "${b.envId}"`);
  const roles = (Array.isArray(b.roles) ? b.roles : ['anonymous']).filter((r: string) => ['anonymous', 'customer', 'admin'].includes(r));
  const start = (Array.isArray(b.start) ? b.start : String(b.start ?? '/').split(/[\s,]+/)).map((s: string) => s.trim()).filter((s: string) => /^\/[\w\-./?=&%]*$/.test(s)).slice(0, 10);
  const readOnly = envRec?.readOnly ?? false;
  const explore = {
    roles: roles.length ? roles : ['anonymous'], start: start.length ? start : ['/'],
    maxPages: b.maxPages, maxActionsPerPage: b.maxActionsPerPage, fuzz: b.fuzz !== false, a11y: b.a11y !== false,
    allowDestructive: !readOnly && b.allowDestructive === true, seed: Number.isFinite(Number(b.seed)) ? Number(b.seed) : Math.floor(Math.random() * 1e6),
    slowPageMs: b.slowPageMs,
  };
  const run = runs.start({
    envId: envRec?.id, targetUrl: envRec ? undefined : b.targetUrl, files: ['tests/explore/explore.spec.ts'], projects: [b.browser && ['chromium', 'firefox', 'webkit'].includes(b.browser) ? b.browser : 'chromium'],
    workers: Math.min(3, explore.roles.length), retries: 0, trace: 'retain-on-failure', explore,
    label: `Exploratory · ${explore.roles.join(', ')} · seed ${explore.seed}`, trigger: 'Exploratory testing', actor: actor(res),
  });
  res.status(202);
  return { id: run.id, status: run.status, seed: explore.seed, readOnly };
}));
/** Bugs found by an exploratory run, merged across roles, with screenshot URLs. */
api.get('/runs/:id/findings', h((req) => ({ ...findingsOf(String(req.params.id)), filed: filedBugs(String(req.params.id)), trackers: listTrackers().filter((t) => t.ready).map((t) => ({ id: t.id, name: t.name })) })));
api.post('/runs/:id/findings/:fid/file', h((req, res) => fileBug(String(req.body?.tracker ?? ''), String(req.params.id), String(req.params.fid), actor(res))));

// ── Device Lab (mobile web devices, native-app targets, app builds) ──
api.get('/devices', h(() => deviceLab.catalogue()));
api.post('/devices', h((req, res) => deviceLab.addCustom(req.body ?? {}, actor(res))));
api.delete('/devices/:id', h((req) => { deviceLab.removeCustom(String(req.params.id)); return { ok: true }; }));
api.get('/devices/lab', h(() => ({ ...deviceLab.status(), targets: deviceLab.targets(), builds: deviceLab.builds() })));
api.post('/devices/lab/refresh', h(() => deviceLab.discover()));
api.patch('/devices/lab/settings', h((req) => {
  const b = req.body ?? {};
  const settings: Record<string, string> = {};
  if (b.appiumUrl !== undefined) {
    const u = new URL(String(b.appiumUrl));
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new Error('Appium URL must be http(s) without credentials');
    settings.appiumUrl = u.origin + u.pathname.replace(/\/+$/, '');
  }
  if (b.androidSdk !== undefined) {
    const dir = String(b.androidSdk).trim();
    if (dir && (!path.isAbsolute(dir) || !fs.existsSync(path.join(dir, 'platform-tools')))) throw new Error('Android SDK path must be an absolute folder that contains platform-tools');
    settings.androidSdk = dir;
  }
  if (b.browserstack !== undefined) settings.browserstack = b.browserstack ? 'true' : 'false';
  integrations.update('device-lab', { settings });
  return deviceLab.status();
}));
api.post('/apps/upload', express.raw({ type: () => true, limit: '1gb' }), h((req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error('Send the app file as the request body');
  return deviceLab.saveBinary(String(req.query.name ?? ''), req.body, actor(res));
}));
api.post('/apps', h((req, res) => deviceLab.saveInstalled(req.body ?? {}, actor(res))));
api.delete('/apps/:id', h((req) => { deviceLab.removeBuild(String(req.params.id)); return { ok: true }; }));

// Managed Appium server (admin): status, driver install, start / stop.
api.get('/appium', h(() => appium.status()));
api.post('/appium/drivers/:name', h((req) => appium.installDriver(String(req.params.name))));
api.post('/appium/start', h(async (req) => {
  const st = await appium.start(Number(req.body?.port ?? 4723));
  integrations.update('device-lab', { settings: { appiumUrl: st.url } });
  return st;
}));
api.post('/appium/stop', h(() => appium.stop()));

// ── Notifications (per user) ────────────────────────────────────────
const who = (res: Response) => res.locals.principal as Principal | null;
api.get('/notifications', h((_req, res) => ({ unread: notifications.unread(who(res)), items: notifications.list(who(res)) })));
api.post('/notifications/read', h((req, res) => notifications.markRead(who(res), Array.isArray(req.body?.ids) ? req.body.ids.map(String) : undefined)));
api.get('/notifications/prefs', h((_req, res) => ({ kinds: notifications.kinds(), prefs: notifications.prefs(who(res)), email: notifications.emailStatus() })));
api.put('/notifications/prefs', h((req, res) => notifications.setPrefs(who(res), req.body)));
api.post('/notifications/email/test', h(async (req, res) => {
  const p = who(res);
  const u = p?.id ? users.get(p.id) : undefined;
  const to = String(req.body?.to ?? u?.email ?? '').trim();
  if (!to) throw new Error('Add an email address to your account, or give one to send the test to');
  return mailer.send([to], '[TestForge] Test email', 'This is a test email from TestForge. Email notifications are working.', { force: true });
}));

// ── Single sign-on providers (admin) ────────────────────────────────
api.get('/sso', h((req) => ({ providers: sso.list(), ...sso.settings(), redirectBase: config.publicUrl || `${req.protocol}://${req.headers.host}` })));
api.post('/sso/providers', h((req, res) => { res.status(201); return sso.upsert(req.body ?? {}); }));
api.put('/sso/providers/:id', h((req) => sso.upsert(req.body ?? {}, String(req.params.id))));
api.delete('/sso/providers/:id', h((req) => { sso.remove(String(req.params.id)); return { ok: true }; }));
api.post('/sso/providers/:id/test', h((req) => sso.test(String(req.params.id))));
api.put('/sso/settings', h((req) => sso.setPasswordLogin(req.body?.passwordLogin)));
api.delete('/users/:id/sso/:provider', h((req) => { users.unlinkSso(String(req.params.id), String(req.params.provider)); return { ok: true }; }));

// ── Issue trackers (Jira, GitHub Issues) ────────────────────────────
api.get('/trackers', h(() => listTrackers()));
api.patch('/trackers/:id', h((req) => configureTracker(String(req.params.id), req.body ?? {})));
api.get('/trackers/:id/epics', h((req) => listEpics(String(req.params.id))));
api.get('/trackers/:id/epics/:key/stories', h((req) => listStories(String(req.params.id), String(req.params.key))));
api.post('/trackers/:id/import', h((req) => importStories(String(req.params.id), req.body ?? {})));

// ── Google Chat / Microsoft Teams ───────────────────────────────────
const period = (p: unknown): DigestPeriod => { if (!(DIGEST_PERIODS as unknown[]).includes(p)) throw new Error('period is daily, weekly or monthly'); return p as DigestPeriod; };
api.get('/chat', h(() => listChannels()));
api.patch('/chat/:id', h((req) => configureChannel(String(req.params.id), req.body ?? {})));
api.post('/chat/:id/test', h((req) => testChannel(String(req.params.id))));
api.get('/chat/digest/:period', h((req) => digestStats(period(req.params.period))));
api.post('/chat/digest', h((req) => sendDigest(period(req.body?.period), req.body?.channel)));

/** Retest (confirmation testing): re-runs only the failed tests of a run — or the given testIds — once, without retries. */
api.post('/runs/:id/retest', h((req, res) => {
  const src = runs.get(String(req.params.id));
  if (!src) throw new Error('Run not found');
  const ids: string[] = Array.isArray(req.body?.testIds) ? req.body.testIds : [];
  const picked = Object.values(src.tests).filter((t) => (ids.length ? ids.includes(t.id)
    : t.state === 'done' && t.outcome !== 'flaky' && t.outcome !== 'skipped' && t.status !== 'skipped' && t.status !== 'passed'));
  if (!picked.length) throw new Error(ids.length ? 'None of those tests are in this run' : 'This run has no failed tests to retest');
  if (picked.length > 200) throw new Error('Retest is limited to 200 tests; narrow the selection');
  // Cucumber runs: re-select by test-case tag (generated spec paths are not stable inputs).
  const tcIds = src.request.bdd ? [...new Set(picked.flatMap((t) => t.tags.map((g) => /^@?([A-Z][A-Z0-9]*-TC-\d+)$/i.exec(g)?.[1]).filter((x): x is string => !!x)))] : [];
  if (src.request.bdd && !tcIds.length) throw new Error('These scenarios have no test-case id tag to retest by');
  const run = runs.start(src.request.bdd ? {
    ...src.request, tcIds, types: [], grep: undefined, retries: 0, workers: Math.min(4, src.workers),
    projects: [...new Set(picked.map((t) => t.project))], label: `Retest · ${src.label}`, trigger: `Retest of ${src.id}`, actor: actor(res),
  } : {
    envId: src.env.id === 'adhoc' ? undefined : src.env.id, targetUrl: src.env.id === 'adhoc' ? src.env.baseURL : undefined,
    files: [...new Set(picked.map((t) => `${t.file.startsWith('tests/') ? t.file : 'tests/' + t.file}:${t.line}`))],
    projects: [...new Set(picked.map((t) => t.project))], workers: Math.min(4, src.workers), retries: 0,
    label: `Retest · ${src.label}`, trigger: `Retest of ${src.id}`, actor: actor(res),
  });
  res.status(202);
  return { id: run.id, status: run.status, command: run.command, tests: picked.length };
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
api.get('/authoring-guide', h(() => ({ markdown: authoringGuide() })));
api.get('/framework-context', h(() => frameworkContext()));

// ── AI providers (Claude, Copilot/GitHub Models, Gemini, Grok) ───────
api.get('/ai/providers', h(() => listProviders()));
api.patch('/ai/providers/:id', h((req) => configureProvider(String(req.params.id), req.body ?? {})));
api.post('/ai/providers/:id/test', h(async (req) => testProvider(String(req.params.id))));
/** Prompt for pasting into any AI tool (same text the server sends to providers). */
api.get('/ai/prompt', h((req) => {
  const q = req.query as Record<string, string>;
  if (!q.story || !q.criteria) throw new Error('story and criteria are required');
  return { prompt: authoringPrompt({ story: q.story, sprint: q.sprint, epic: q.epic, type: q.type || 'regression', criteria: q.criteria }) };
}));
api.post('/ai/generate', h(async (req, res) => {
  const b = req.body ?? {};
  return generateSpec({ provider: b.provider, story: String(b.story ?? ''), sprint: b.sprint, epic: b.epic, type: String(b.type || 'regression'), criteria: String(b.criteria ?? ''), name: String(b.name ?? ''), overwrite: !!b.overwrite, maxAttempts: b.maxAttempts }, actor(res));
}));

// ── Sprints / epics / stories + GitHub (PR-only) ─────────────────────
// ── Test plans from requirement documents (PRD / FRD / BRD) ───────────────
const planOpts = (q: Request['query'], b: Record<string, unknown> = {}) => ({
  name: String(q.name ?? b.name ?? ''), docType: String(q.docType ?? b.docType ?? 'auto'), product: String(q.product ?? b.product ?? ''),
  mode: String(q.mode ?? b.mode ?? 'rules'), provider: q.provider || b.provider ? String(q.provider ?? b.provider) : undefined,
});
api.post('/testplans/upload', express.raw({ type: () => true, limit: '21mb' }), h(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error('Send the document as the request body');
  res.status(201);
  return testPlans.fromUpload(req.body, planOpts(req.query), actor(res));
}));
api.post('/testplans/text', h(async (req, res) => {
  res.status(201);
  return testPlans.fromText(String(req.body?.text ?? ''), planOpts({}, req.body ?? {}), actor(res));
}));
api.get('/testplans', h(() => testPlans.list()));
api.get('/testplans/:id', h((req) => testPlans.get(String(req.params.id))));
api.delete('/testplans/:id', h((req) => testPlans.remove(String(req.params.id))));
api.get('/testplans/:id/export', h(async (req, res) => {
  const rec = testPlans.get(String(req.params.id));
  const fmt = String(req.query.format ?? 'xlsx');
  const send = (type: string, ext: string, body: string | Buffer) => {
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `attachment; filename="${exportName(rec, ext)}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(body);
  };
  if (fmt === 'xlsx') return void send('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx', await toXlsx(rec));
  if (fmt === 'md') return void send('text/markdown; charset=utf-8', 'md', toMarkdown(rec));
  if (fmt === 'csv') return void send('text/csv; charset=utf-8', 'csv', toCsv(rec));
  throw new Error('format must be xlsx, md or csv');
}));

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
// Connection checks (admin): read-only sign-in and access checks per integration; 'sends' checks only on demand.
api.get('/selftest', h(() => selftest.list()));
api.post('/selftest', h((_req, res) => selftest.runAll(actor(res))));
api.post('/selftest/:id', h((req, res) => selftest.run(String(req.params.id), actor(res))));
api.post('/integrations/slack-pr/test', h(async () => sendTestNotification(config.publicUrl)));
api.get('/quarantine', h(() => quarantine.list()));
api.post('/quarantine', h((req) => { quarantine.add(req.body?.tests ?? []); return quarantine.list(); }));
api.delete('/quarantine', h((req) => { quarantine.remove(req.body?.testIds ?? []); return quarantine.list(); }));
api.get('/stats', h(() => dashboardStats()));

// ── Inbound CI trigger (bearer token) ────────────────────────────────
api.post('/hooks/trigger', h((req, res) => {
  if (!config.triggerToken) { res.status(404); return { error: 'Trigger hook disabled (set TF_TRIGGER_TOKEN)' }; }
  if (!safeEqual(String(req.headers.authorization ?? ''), `Bearer ${config.triggerToken}`)) { res.status(401); return { error: 'Invalid token' }; }
  const run = runs.start({ ...(req.body as RunRequest), updateSnapshots: undefined, agentId: undefined, explore: undefined, trigger: (req.body as RunRequest)?.trigger ?? 'CI webhook', actor: 'ci-webhook' });
  res.status(202);
  return { id: run.id, statusUrl: `/api/runs/${run.id}/status` };
}));

api.post('/catalog/refresh', h(async () => { invalidateCatalog(); return getCatalog(true); }));
api.get('/health', h(async () => {
  const st = storageStatus();
  const storageOk = st.kind !== 'postgres' || !st.lastError;
  return { status: storageOk ? 'ok' : 'degraded', storage: st.kind, ...(storageOk ? {} : { storageError: 'database writes are failing; see the server log' }), playwright: (await runNode(playwrightCli(), ['--version'])).stdout.trim() };
}));
