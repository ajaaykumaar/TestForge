#!/usr/bin/env node
/**
 * TestForge MCP server: exposes the control plane to MCP-capable code editors
 * (VS Code Copilot Chat, Cursor, Claude Code, Windsurf, Zed…).
 *
 * The AI in the editor can read the authoring contract, generate a spec, save it
 * (validated + type-checked by the server), run it, inspect results, and deliver
 * it through a GitHub pull request — never a direct push.
 *
 * Transport: stdio. Talks to the control plane REST API at TESTFORGE_URL.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const BASE = (process.env.TESTFORGE_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
const TOKEN = process.env.TESTFORGE_TOKEN; // optional, forwarded as Bearer for deployments behind auth

type Json = unknown;

async function call(method: string, path: string, body?: Json): Promise<{ status: number; data: any }> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(`TestForge control plane not reachable at ${BASE} (${(e as Error).message}). Start it with "npm start" or set TESTFORGE_URL.`);
  }
  const text = await res.text();
  let data: any = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* keep text */ }
  return { status: res.status, data };
}

async function api(method: string, path: string, body?: Json): Promise<any> {
  const { status, data } = await call(method, path, body);
  if (status === 401) throw new Error('TestForge requires an access token: set TESTFORGE_TOKEN (the value of TF_API_TOKEN) in the MCP server env.');
  if (status === 421) throw new Error(`TestForge refused the host (${data?.error ?? ''}). Check TESTFORGE_URL / TF_ALLOWED_HOSTS.`);
  if (status === 403) throw new Error(`Permission denied: ${data?.error ?? 'forbidden'} Ask an admin for a token with the needed role (viewer < runner < admin).`);
  if (status >= 400) throw new Error(typeof data === 'object' && data?.error ? data.error : `HTTP ${status}: ${String(data).slice(0, 500)}`);
  return data;
}

const ok = (data: Json, note?: string) => ({
  content: [{ type: 'text' as const, text: (note ? note + '\n\n' : '') + (typeof data === 'string' ? data : JSON.stringify(data, null, 2)) }],
});
const fail = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: (e as Error).message ?? String(e) }] });

/** Wraps a handler so thrown errors become MCP tool errors the model can read and react to. */
function safe<A>(fn: (args: A) => Promise<ReturnType<typeof ok>>) {
  return async (args: A) => { try { return await fn(args); } catch (e) { return fail(e); } };
}

const TERMINAL = (s: string) => !['queued', 'running'].includes(s);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ui = (p: string) => `${BASE}${p}`;

async function waitForRun(id: string, timeoutSec: number) {
  const until = Date.now() + timeoutSec * 1000;
  let s = await api('GET', `/runs/${id}/status`);
  while (!TERMINAL(s.status) && Date.now() < until) {
    await sleep(2000);
    s = await api('GET', `/runs/${id}/status`);
  }
  return s;
}

/** Compact run view: counts plus only the failing/flaky tests with their first error line. */
function digest(s: any) {
  const tests: any[] = s.tests ?? [];
  const bad = tests.filter((t) => (t.status && !['passed', 'skipped'].includes(t.status)) || t.classification === 'flaky');
  return {
    id: s.id, status: s.status, label: s.label, env: s.env, durationMs: s.durationMs, counts: s.counts,
    liveView: ui(`/live-execution-trace/LiveExecutionTrace.html?run=${s.id}`),
    htmlReport: s.reportUrl ? ui(s.reportUrl) : undefined,
    problems: bad.slice(0, 25).map((t) => ({
      id: t.id, title: t.title, project: t.project, file: t.file && t.line ? `${t.file}:${t.line}` : t.file,
      status: t.status, classification: t.classification, retries: t.retries, error: t.error,
    })),
    stillRunning: !TERMINAL(s.status),
  };
}

const server = new McpServer({ name: 'testforge', version: '1.0.0' }, {
  instructions:
    'TestForge runs Playwright tests from a browser-managed control plane. To author tests: call testforge_get_authoring_guide and ' +
    'testforge_get_framework_context first, write a spec that follows the contract, save it with testforge_save_spec (it is ' +
    'validated and type-checked; fix the reported issues and save again if rejected), run it with testforge_run_work_item or ' +
    'testforge_run_tests, then deliver with testforge_create_story_branch + testforge_raise_pull_request. Code reaches GitHub ' +
    'only through pull requests; there is no push tool.',
});

// ── Authoring context ────────────────────────────────────────────────
server.registerTool('testforge_get_authoring_guide', {
  title: 'Get AI test authoring contract',
  description: 'Returns the rules generated Playwright specs must follow (imports, fixtures, tags, no hard waits, POM usage). Read before writing a spec.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, safe(async () => ok((await api('GET', '/authoring-guide')).markdown)));

server.registerTool('testforge_get_framework_context', {
  title: 'Get framework context',
  description: 'Page objects, components, fixtures, routes, factories and tags available to specs, plus an example. Use it to write code that compiles.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, safe(async () => ok(await api('GET', '/framework-context'))));

server.registerTool('testforge_list_tests', {
  title: 'List test catalog',
  description: 'Lists specs and tests with tags, projects and sprint/epic/story. Optional filter by tag (e.g. "@smoke", "@story-CHK-101") or text.',
  inputSchema: {
    filter: z.string().optional().describe('Tag or substring to match against title/file/tags'),
    refresh: z.boolean().optional().describe('Re-scan specs on disk'),
  },
  annotations: { readOnlyHint: true },
}, safe(async ({ filter, refresh }) => {
  const cat = await api('GET', `/catalog${refresh ? '?refresh=1' : ''}`);
  let tests: any[] = cat.tests ?? [];
  if (filter) {
    const f = filter.toLowerCase();
    tests = tests.filter((t) => [t.title, t.file, ...(t.tags ?? [])].some((x: string) => String(x).toLowerCase().includes(f)));
  }
  return ok({
    total: tests.length,
    tests: tests.slice(0, 200).map((t) => ({ id: t.id, title: t.title, file: `${t.file}:${t.line}`, tags: t.tags, projects: t.projects, story: t.story, generated: t.generated })),
    errors: cat.errors,
  });
}));

server.registerTool('testforge_get_test_source', {
  title: 'Read a spec file',
  description: 'Returns the source of a spec under framework/tests (path relative to framework/, e.g. "tests/smoke/app-health.spec.ts").',
  inputSchema: { file: z.string() },
  annotations: { readOnlyHint: true },
}, safe(async ({ file }) => ok((await api('GET', `/catalog/source?file=${encodeURIComponent(file.replace(/^framework\//, ''))}`)).source)));

server.registerTool('testforge_retest_failures', {
  title: 'Retest failed tests of a run',
  description: 'Confirmation testing: re-runs only the failed tests of a run (or the given testIds) once, without retries, on the same environment. Waits for the result by default. Needs the runner role.',
  inputSchema: { runId: z.string(), testIds: z.array(z.string()).optional(), wait: z.boolean().optional(), timeoutSec: z.number().optional() },
}, safe(async ({ runId, testIds, wait, timeoutSec }) => {
  const r = await api('POST', `/runs/${runId}/retest`, { testIds });
  if (wait === false) return ok(r);
  return ok(digest(await waitForRun(r.id, timeoutSec ?? 900)));
}));

// ── Exploratory testing ──────────────────────────────────────────────
server.registerTool('testforge_explore', {
  title: 'Exploratory testing: find bugs nobody wrote a test for',
  description: 'Crawls the app as each role, fuzzes forms (XSS, SQL, long, unicode, negative values) and clicks through controls. Reports 5xx, broken links, JS errors, XSS, leaked stack traces, broken images, slow pages and WCAG violations as findings with steps and screenshots. Re-use the returned seed to replay the session. Needs the runner role.',
  inputSchema: {
    envId: z.string().optional(), roles: z.array(z.enum(['anonymous', 'customer', 'admin'])).optional(), start: z.string().optional(),
    maxPages: z.number().optional(), maxActionsPerPage: z.number().optional(), seed: z.number().optional(), fuzz: z.boolean().optional(), a11y: z.boolean().optional(),
    wait: z.boolean().optional(), timeoutSec: z.number().optional(),
  },
}, safe(async ({ wait, timeoutSec, ...body }) => {
  const r = await api('POST', '/explore', body);
  if (wait === false) return ok(r);
  await waitForRun(r.id, timeoutSec ?? 1800);
  return ok(await api('GET', `/runs/${r.id}/findings`));
}));

server.registerTool('testforge_get_findings', {
  title: 'Bugs found by an exploratory run',
  description: 'Findings of an exploratory run (severity, kind, page, steps, screenshot URL), plus which were already filed and which trackers are ready.',
  inputSchema: { runId: z.string() },
}, safe(async ({ runId }) => ok(await api('GET', `/runs/${runId}/findings`))));

server.registerTool('testforge_file_bug', {
  title: 'File a finding as a Jira / GitHub issue',
  description: 'Creates a bug (once per finding and tracker) with severity, steps to reproduce, actual result and a link to the run; posts to Google Chat / Teams if subscribed. Needs the runner role.',
  inputSchema: { runId: z.string(), findingId: z.string(), tracker: z.enum(['jira', 'github-issues']) },
}, safe(async ({ runId, findingId, tracker }) => ok(await api('POST', `/runs/${runId}/findings/${encodeURIComponent(findingId)}/file`, { tracker }))));

// ── Jira / GitHub Issues import ───────────────────────────────────────
server.registerTool('testforge_list_epics', {
  title: 'List epics (and their stories) from Jira or GitHub Issues',
  description: 'Without epic: open epics of the configured Jira project / GitHub repo. With epic: its stories, including acceptance criteria and sprint.',
  inputSchema: { tracker: z.enum(['jira', 'github-issues']), epic: z.string().optional() },
}, safe(async ({ tracker, epic }) => ok(await api('GET', epic ? `/trackers/${tracker}/epics/${encodeURIComponent(epic)}/stories` : `/trackers/${tracker}/epics`))));

server.registerTool('testforge_import_stories', {
  title: 'Import stories from Jira or GitHub Issues',
  description: 'Registers an epic\'s stories (all, or the given keys) as work items with their acceptance criteria, ready for AI test generation, story branches and PRs. Needs the runner role.',
  inputSchema: { tracker: z.enum(['jira', 'github-issues']), epic: z.string(), stories: z.array(z.string()).optional(), sprint: z.string().optional(), createBranches: z.boolean().optional() },
}, safe(async ({ tracker, ...body }) => ok(await api('POST', `/trackers/${tracker}/import`, body))));

// ── Google Chat / Teams reports ───────────────────────────────────────
server.registerTool('testforge_qa_report', {
  title: 'Daily / weekly / monthly QA report',
  description: 'Run counts, test pass rate, most frequent failures, bugs filed and test PRs for the period. With send=true (admin) it is posted to the enabled Google Chat / Teams channels.',
  inputSchema: { period: z.enum(['daily', 'weekly', 'monthly']), send: z.boolean().optional() },
}, safe(async ({ period, send }) => ok(send ? await api('POST', '/chat/digest', { period }) : await api('GET', `/chat/digest/${period}`))));

// ── Device Lab: mobile web, native apps (Appium) ─────────────────────
server.registerTool('testforge_list_devices', {
  title: 'Device Lab: emulated devices and native-app targets',
  description: 'kind=web: every emulated phone / tablet / foldable (Playwright profiles + admin-added), filterable. kind=app: Android emulators/devices, iOS simulators and BrowserStack real devices, plus uploaded app builds.',
  inputSchema: { kind: z.enum(['web', 'app']), platform: z.enum(['ios', 'android']).optional(), search: z.string().optional() },
}, safe(async ({ kind, platform, search }) => {
  const q = (search ?? '').toLowerCase();
  if (kind === 'web') {
    const list = (await api('GET', '/devices')) as { id: string; name: string; platform: string; formFactor: string; orientation: string; engine: string }[];
    return ok(list.filter((d) => (!platform || d.platform === platform) && (!q || d.name.toLowerCase().includes(q))).map(({ id, name, platform: p, formFactor, orientation, engine }) => ({ id, name, platform: p, formFactor, orientation, engine })));
  }
  const lab = await api('GET', '/devices/lab') as { targets: { id: string; name: string; platform: string }[]; builds: unknown[]; discovery: unknown };
  return ok({ discovery: lab.discovery, builds: lab.builds, targets: lab.targets.filter((t) => (!platform || t.platform === platform) && (!q || t.name.toLowerCase().includes(q))) });
}));

server.registerTool('testforge_run_on_devices', {
  title: 'Run web tests on emulated mobile devices and browsers',
  description: 'Runs the chosen suites on emulated devices (ids from testforge_list_devices kind=web) and optionally browsers (chromium, firefox, webkit, chrome, edge, mobile-chrome, mobile-safari). Needs the runner role.',
  inputSchema: { devices: z.array(z.string()).min(1), types: z.array(z.string()).optional(), browsers: z.array(z.string()).optional(), envId: z.string().optional(), wait: z.boolean().optional(), timeoutSec: z.number().optional() },
}, safe(async ({ wait, timeoutSec, ...body }) => {
  const r = await api('POST', '/runs/start', { ...body, types: body.types ?? ['smoke'], label: `Devices: ${body.devices.join(', ')}`.slice(0, 120), trigger: 'MCP' });
  if (wait === false) return ok(r);
  return ok(digest(await waitForRun(r.id, timeoutSec ?? 1800)));
}));

server.registerTool('testforge_run_app', {
  title: 'Run native Android / iOS app tests (Appium)',
  description: 'Runs tests/mobile-app on the given targets (ids from testforge_list_devices kind=app) for an app build. grep e.g. "@smoke". Needs the runner role.',
  inputSchema: { buildId: z.string(), targets: z.array(z.string()).min(1), grep: z.string().optional(), envId: z.string().optional(), wait: z.boolean().optional(), timeoutSec: z.number().optional() },
}, safe(async ({ buildId, targets, grep, envId, wait, timeoutSec }) => {
  const r = await api('POST', '/runs/start', { envId, app: { buildId, targets }, files: ['tests/mobile-app'], grep, workers: Math.min(targets.length, 4), retries: 1, label: `App run · ${targets.length} device(s)`, trigger: 'MCP' });
  if (wait === false) return ok(r);
  return ok(digest(await waitForRun(r.id, timeoutSec ?? 3600)));
}));

// ── Server-side AI providers ─────────────────────────────────────────
server.registerTool('testforge_generate_with_provider', {
  title: 'Generate a spec with a configured AI provider',
  description: 'Asks one of the AI providers configured in TestForge (claude, copilot, gemini, grok; default if omitted) to write a spec for a story. TestForge validates it (guardrails, tsc, playwright --list), gives the provider up to two repair turns, and saves it only if it passes. Use testforge_save_spec instead when you are writing the spec yourself. Needs the runner role.',
  inputSchema: {
    provider: z.enum(['claude', 'copilot', 'gemini', 'grok']).optional(),
    story: z.string().describe('Story key, e.g. CHK-101'),
    sprint: z.string().optional(),
    epic: z.string().optional(),
    type: z.string().optional().describe('Primary type tag, default regression'),
    name: z.string().describe('kebab-case file name, e.g. promo-codes'),
    criteria: z.string().describe('Acceptance criteria / scenario'),
    overwrite: z.boolean().optional(),
  },
}, safe(async (a) => {
  const r = await api('POST', '/ai/generate', a);
  return ok(r, r.ok ? `Saved ${r.file} with ${r.providerName}.` : `${r.providerName} could not produce a valid spec; nothing was saved.`);
}));

// ── QA agents (preselected checks, on demand or scheduled) ───────────
server.registerTool('testforge_list_agents', {
  title: 'List QA agents',
  description: 'QA agents are saved bundles of preselected checks (suites, browsers, preflight/auth/triage/gates/notify) that run on demand or on a cron schedule. Lists them with schedule, next run and last verdict, plus the templates and checks available.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, safe(async () => {
  const [agents, cat] = await Promise.all([api('GET', '/agents'), api('GET', '/agents/catalogue')]);
  return ok({ agents, templates: cat.templates.map((t: any) => ({ id: t.id, name: t.name, description: t.description })), checks: cat.checks, suites: cat.suites, browsers: cat.browsers });
}));

server.registerTool('testforge_save_agent', {
  title: 'Create or update a QA agent (and its schedule)',
  description: 'Creates a QA agent, or updates one when agentId is given (only the fields passed change). Schedule with a 5-field cron in an IANA time zone (at most every 5 minutes). Scope to specific test cases with files (tests/<folder> or tests/<path>.spec.ts[:line]) and/or a tag filter. Needs the runner role.',
  inputSchema: {
    agentId: z.string().optional().describe('Existing agent id (agt_…) to update'),
    template: z.string().optional().describe('Template id to start from (see testforge_list_agents), e.g. "nightly-regression"'),
    name: z.string().optional(),
    description: z.string().optional(),
    envId: z.string().optional().describe('Environment id; defaults to "local" for new agents'),
    suites: z.array(z.string()).optional().describe('smoke, sanity, e2e, regression, api, visual, a11y, perf, crossbrowser, security, integration, health'),
    browsers: z.array(z.string()).optional(),
    checks: z.array(z.enum(['preflight', 'freshAuth', 'triage', 'gates', 'notify'])).optional(),
    gates: z.object({ minPassRate: z.number().optional(), maxFailures: z.number().optional(), maxFlaky: z.number().optional(), maxDurationMin: z.number().optional() }).optional(),
    files: z.array(z.string()).optional().describe('Test-case scope: spec files/folders under tests/'),
    grep: z.string().optional().describe('Test-case scope: tag filter, e.g. "@story-CHK-101"'),
    workers: z.number().optional(),
    retries: z.number().optional(),
    cron: z.string().optional().describe('Cron expression; setting it enables the schedule unless scheduleEnabled=false'),
    timezone: z.string().optional().describe('IANA time zone, default UTC'),
    scheduleEnabled: z.boolean().optional(),
    enabled: z.boolean().optional(),
  },
}, safe(async (a) => {
  let body: Record<string, any> = {};
  if (a.template) {
    const cat = await api('GET', '/agents/catalogue');
    const t = cat.templates.find((x: any) => x.id === a.template);
    if (!t) throw new Error(`Unknown template "${a.template}". Available: ${cat.templates.map((x: any) => x.id).join(', ')}`);
    const { id, ...rest } = t;
    body = { ...rest, template: id };
  }
  for (const k of ['name', 'description', 'envId', 'suites', 'browsers', 'checks', 'gates', 'workers', 'retries', 'enabled'] as const) if (a[k] !== undefined) body[k] = a[k];
  if (a.files || a.grep !== undefined) body.scope = { ...(a.files ? { files: a.files } : {}), ...(a.grep ? { grep: a.grep } : {}) };
  if (a.cron || a.timezone || a.scheduleEnabled !== undefined) {
    const cur = a.agentId ? (await api('GET', `/agents/${a.agentId}`)).schedule : body.schedule ?? {};
    body.schedule = { ...cur, ...(a.cron ? { cron: a.cron, enabled: true } : {}), ...(a.timezone ? { timezone: a.timezone } : {}), ...(a.scheduleEnabled !== undefined ? { enabled: a.scheduleEnabled } : {}) };
  }
  if (!a.agentId) body.envId ??= 'local';
  const saved = a.agentId ? await api('PATCH', `/agents/${a.agentId}`, body) : await api('POST', '/agents', body);
  return ok(saved, saved.nextRunAt ? `Next scheduled run: ${new Date(saved.nextRunAt).toISOString()}` : 'Runs on demand (no schedule).');
}));

server.registerTool('testforge_run_agent', {
  title: 'Run a QA agent',
  description: 'Starts a QA agent now (preflight → fresh auth → suites → triage → quality gates → notify, as configured). By default waits up to timeoutSec and returns each step with its verdict. Needs the runner role.',
  inputSchema: {
    agentId: z.string(),
    wait: z.boolean().optional().describe('Wait for the verdict (default true)'),
    timeoutSec: z.number().optional().describe('Max seconds to wait (default 900)'),
  },
}, safe(async ({ agentId, wait, timeoutSec }) => {
  let ex = await api('POST', `/agents/${agentId}/run`);
  const until = Date.now() + (timeoutSec ?? 900) * 1000;
  while (wait !== false && ex.status === 'running' && Date.now() < until) {
    await sleep(3000);
    ex = await api('GET', `/agents/executions/${ex.id}`);
  }
  return ok({ ...ex, report: ex.runId ? ui(`/reports-coverage/ReportsCoverage.html?run=${ex.runId}`) : undefined },
    ex.status === 'running' ? `Still running; poll with testforge_get_agent_execution("${ex.id}").` : undefined);
}));

server.registerTool('testforge_get_agent_execution', {
  title: 'Get a QA agent execution',
  description: 'Status, verdict and per-step results of one agent execution (agx_…), or the latest executions of an agent when agentId is given.',
  inputSchema: { executionId: z.string().optional(), agentId: z.string().optional() },
  annotations: { readOnlyHint: true },
}, safe(async ({ executionId, agentId }) => {
  if (executionId) return ok(await api('GET', `/agents/executions/${executionId}`));
  return ok(await api('GET', `/agents/executions?limit=10${agentId ? `&agent=${encodeURIComponent(agentId)}` : ''}`));
}));

// ── Generated specs ──────────────────────────────────────────────────
server.registerTool('testforge_save_spec', {
  title: 'Save an AI-generated spec',
  description:
    'Saves a spec to framework/tests/generated/<STORY-KEY>/<name>.spec.ts. The server strips markdown fences, fixes import depth, ' +
    'runs guardrails, TypeScript and `playwright --list`. A rejected spec is NOT kept: read the issues, fix the code and call again.',
  inputSchema: {
    storyKey: z.string().regex(/^[A-Za-z][A-Za-z0-9]+-\d+$/).describe('Story key, e.g. CHK-101'),
    name: z.string().describe('File name without extension, kebab-case, e.g. promo-codes'),
    source: z.string().describe('Full TypeScript spec source'),
    overwrite: z.boolean().optional(),
  },
}, safe(async ({ storyKey, name, source, overwrite }) => {
  const { status, data } = await call('POST', '/generated', { storyKey, name, source, overwrite });
  if (status === 422 || data?.ok === false) {
    return { isError: true, content: [{ type: 'text' as const, text: 'Rejected: nothing was saved. Fix these issues and save again.\n\n' + JSON.stringify(data, null, 2) }] };
  }
  if (status === 401) throw new Error('TestForge requires an access token: set TESTFORGE_TOKEN in the MCP server env.');
  if (status >= 400) throw new Error(data?.error ?? `HTTP ${status}`);
  return ok(data, `Saved ${data.file}. Run it with testforge_run_work_item { key: "${storyKey.toUpperCase()}" }.`);
}));

server.registerTool('testforge_validate_spec', {
  title: 'Re-validate a generated spec',
  description: 'Runs guardrails + type-check + listing for an existing file under tests/generated/<STORY-KEY>/.',
  inputSchema: { file: z.string().describe('e.g. tests/generated/CHK-101/promo-codes.spec.ts') },
  annotations: { readOnlyHint: true },
}, safe(async ({ file }) => ok(await api('POST', '/generated/validate', { file: file.replace(/^framework\//, '') }))));

server.registerTool('testforge_list_generated', {
  title: 'List generated specs',
  description: 'Lists AI-generated specs grouped by story.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, safe(async () => ok(await api('GET', '/generated'))));

// ── Environments ─────────────────────────────────────────────────────
server.registerTool('testforge_list_environments', {
  title: 'List environments',
  description: 'Saved target environments (base URL, auth status, read-only flag). Credentials are always masked.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, safe(async () => ok(await api('GET', '/environments'))));

server.registerTool('testforge_refresh_auth', {
  title: 'Refresh stored login sessions',
  description: 'Runs the auth setup project for an environment to regenerate storageState for each role.',
  inputSchema: { envId: z.string(), wait: z.boolean().optional() },
}, safe(async ({ envId, wait }) => {
  const r = await api('POST', `/environments/${encodeURIComponent(envId)}/auth/refresh`);
  return ok(wait === false ? r : digest(await waitForRun(r.id, 180)));
}));

// ── Runs ─────────────────────────────────────────────────────────────
const TYPES = ['smoke', 'sanity', 'e2e', 'regression', 'api', 'visual', 'a11y', 'perf', 'cross-browser', 'security'] as const;
const BROWSERS = ['chromium', 'firefox', 'webkit', 'mobile-chrome', 'mobile-safari', 'chrome', 'edge'] as const;

server.registerTool('testforge_run_tests', {
  title: 'Run tests',
  description:
    'Starts a Playwright run on the control plane. Pick test types and browsers like the Test Matrix screen, or give spec files / file:line, ' +
    'or a grep. By default waits up to 10 minutes and returns a digest with failures; set wait=false to return immediately.',
  inputSchema: {
    envId: z.string().optional().describe('Environment id from testforge_list_environments (default: first)'),
    targetUrl: z.string().url().optional().describe('Ad-hoc base URL instead of a saved environment'),
    types: z.array(z.enum(TYPES)).optional(),
    browsers: z.array(z.enum(BROWSERS)).optional().describe('Default chromium'),
    files: z.array(z.string()).optional().describe('Paths relative to framework/, e.g. tests/generated/CHK-101/promo-codes.spec.ts:12'),
    grep: z.string().optional().describe('Extra regex, e.g. "@story-CHK-101"'),
    workers: z.number().int().min(1).max(16).optional(),
    retries: z.number().int().min(0).max(3).optional(),
    trace: z.enum(['on', 'off', 'retain-on-failure', 'on-first-retry']).optional(),
    wait: z.boolean().optional(),
    timeoutSec: z.number().int().min(10).max(3600).optional(),
  },
}, safe(async ({ wait, timeoutSec, ...req }) => {
  const r = await api('POST', '/runs/start', { ...req, browsers: req.browsers ?? ['chromium'], label: 'MCP run', trigger: 'MCP' });
  if (wait === false) return ok({ ...r, liveView: ui(`/live-execution-trace/LiveExecutionTrace.html?run=${r.id}`) });
  return ok(digest(await waitForRun(r.id, timeoutSec ?? 600)));
}));

server.registerTool('testforge_get_run', {
  title: 'Get run status',
  description: 'Status, counts and failing tests of a run. Use "latest" for the most recent run.',
  inputSchema: { runId: z.string() },
  annotations: { readOnlyHint: true },
}, safe(async ({ runId }) => {
  const id = runId === 'latest' ? (await api('GET', '/runs/latest')).id : runId;
  return ok(digest(await api('GET', `/runs/${id}/status`)));
}));

server.registerTool('testforge_wait_for_run', {
  title: 'Wait for a run',
  description: 'Blocks until the run finishes (or timeout) and returns the digest.',
  inputSchema: { runId: z.string(), timeoutSec: z.number().int().min(10).max(3600).optional() },
  annotations: { readOnlyHint: true },
}, safe(async ({ runId, timeoutSec }) => ok(digest(await waitForRun(runId, timeoutSec ?? 600)))));

server.registerTool('testforge_get_test_details', {
  title: 'Get one test result in depth',
  description: 'Steps, full error, console/network logs and artifact URLs (screenshot, trace, diff) for one test of a run.',
  inputSchema: { runId: z.string(), testId: z.string() },
  annotations: { readOnlyHint: true },
}, safe(async ({ runId, testId }) => {
  const run = await api('GET', `/runs/${runId}`);
  const t = run.tests?.[testId] ?? Object.values(run.tests ?? {}).find((x: any) => x.id === testId);
  if (!t) throw new Error('Test not found in run');
  const { attempts = [], ...rest } = t as any;
  return ok({
    ...rest,
    attempts: attempts.map((a: any) => {
      const trace = (a.attachments ?? []).find((x: any) => x.name === 'trace' && x.url);
      return {
        retry: a.retry, status: a.status, duration: a.duration,
        errors: (a.errors ?? []).map((e: any) => ({ message: e.message, location: e.location })),
        steps: (a.steps ?? []).filter((s: any) => s.category === 'test.step' || s.error).slice(0, 80)
          .map((s: any) => ({ title: s.title, duration: s.duration, error: s.error?.message, location: s.location })),
        attachments: (a.attachments ?? []).filter((x: any) => x.url).map((x: any) => ({ name: x.name, contentType: x.contentType, url: ui(x.url) })),
        logs: (a.logs ?? []).filter((l: any) => l.level === 'error' || l.kind === 'pageerror' || (l.status ?? 0) >= 400 || l.failure).slice(0, 50),
        traceViewer: trace ? ui(`/trace-viewer/index.html?trace=${encodeURIComponent(ui(trace.url))}`) : undefined,
      };
    }),
  });
}));

server.registerTool('testforge_get_run_report', {
  title: 'Get run analytics report',
  description: 'Coverage per project, flaky classification, visual diffs, Web Vitals and accessibility violations for a run.',
  inputSchema: { runId: z.string() },
  annotations: { readOnlyHint: true },
}, safe(async ({ runId }) => ok(await api('GET', `/runs/${runId}/report`))));

server.registerTool('testforge_abort_run', {
  title: 'Abort a run',
  description: 'Stops a queued or running run.',
  inputSchema: { runId: z.string() },
  annotations: { destructiveHint: true },
}, safe(async ({ runId }) => ok(await api('POST', `/runs/${runId}/abort`))));

server.registerTool('testforge_update_baselines', {
  title: 'Approve visual baselines',
  description: 'Re-runs the visual tests of a run with --update-snapshots so the current screenshots become the baseline. Only call after a human confirmed the change is intended.',
  inputSchema: { runId: z.string(), testIds: z.array(z.string()).optional().describe('Default: all @visual tests of the run') },
  annotations: { destructiveHint: true },
}, safe(async ({ runId, testIds }) => {
  const r = await api('POST', '/baselines/update', { runId, testIds });
  return ok(digest(await waitForRun(r.id, 300)));
}));

server.registerTool('testforge_quarantine_tests', {
  title: 'Quarantine or release flaky tests',
  description: 'Quarantined tests are skipped by future runs until released. action=list shows the current list.',
  inputSchema: {
    action: z.enum(['add', 'remove', 'list']),
    tests: z.array(z.object({ testId: z.string(), title: z.string().optional(), project: z.string().optional(), reason: z.string().optional() })).optional(),
  },
}, safe(async ({ action, tests = [] }) => {
  if (action === 'list') return ok(await api('GET', '/quarantine'));
  if (action === 'add') return ok(await api('POST', '/quarantine', { tests: tests.map((t) => ({ testId: t.testId, title: t.title ?? t.testId, project: t.project ?? '', reason: t.reason ?? 'Quarantined via MCP' })) }));
  return ok(await api('DELETE', '/quarantine', { testIds: tests.map((t) => t.testId) }));
}));

// ── Sprints / epics / stories + GitHub (PR-only) ─────────────────────
server.registerTool('testforge_list_work_items', {
  title: 'List sprints, epics and stories',
  description: 'Sprint → epic → story tree with branches, generated specs, last run and PR links.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, safe(async () => ok(await api('GET', '/workitems'))));

server.registerTool('testforge_create_story_branch', {
  title: 'Create a story branch',
  description: 'Creates test/sprint-<n>/<EPIC>/<STORY>-<slug> from the base branch on GitHub (or records it locally if GitHub is not configured). Never touches protected branches.',
  inputSchema: {
    sprint: z.string().describe('Sprint number or name, e.g. "24"'),
    epic: z.string().describe('Epic key, e.g. CHK-100'),
    story: z.string().describe('Story key, e.g. CHK-101'),
    title: z.string().optional().describe('Short story title for the branch slug'),
  },
}, safe(async (args) => ok(await api('POST', '/workitems/branch', args))));

server.registerTool('testforge_run_work_item', {
  title: 'Run tests for a story, epic or sprint',
  description: 'Runs every test tagged @story-<KEY>, @epic-<KEY> or @sprint-<n>. Waits for the result by default.',
  inputSchema: {
    key: z.string().describe('CHK-101, CHK-100 or sprint-24'),
    envId: z.string().optional(),
    browsers: z.array(z.enum(BROWSERS)).optional(),
    wait: z.boolean().optional(),
  },
}, safe(async ({ key, wait, ...rest }) => {
  const r = await api('POST', `/workitems/${encodeURIComponent(key)}/run`, rest);
  return ok(wait === false ? r : digest(await waitForRun(r.id, 600)));
}));

server.registerTool('testforge_raise_pull_request', {
  title: 'Raise a pull request for a story',
  description:
    'Re-validates the story\'s generated specs, commits them to the story branch and opens (or updates) a PR into the base branch. ' +
    'This is the only way code reaches GitHub — direct pushes to base/protected branches are refused. ' +
    'If Slack PR notifications are enabled, the team channel is notified; the result reports `notification`.',
  inputSchema: {
    storyKey: z.string(),
    draft: z.boolean().optional(),
    reviewers: z.array(z.string()).optional().describe('GitHub usernames'),
  },
}, safe(async ({ storyKey, draft, reviewers }) => ok(await api('POST', `/workitems/${encodeURIComponent(storyKey.toUpperCase())}/pr`, { draft, reviewers }))));

server.registerTool('testforge_github_status', {
  title: 'GitHub integration status',
  description: 'Whether GitHub is configured, which repo/base branch, and token permissions.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, safe(async () => ok(await api('GET', '/github/status'))));

// ── Prompt: end-to-end story workflow ────────────────────────────────
server.registerPrompt('generate_tests_for_story', {
  title: 'Generate Playwright tests for a story',
  description: 'Writes, validates, runs and (optionally) raises a PR for tests covering a user story.',
  argsSchema: {
    storyKey: z.string().describe('e.g. CHK-101'),
    epicKey: z.string().describe('e.g. CHK-100'),
    sprint: z.string().describe('e.g. 24'),
    acceptanceCriteria: z.string().describe('Story description / acceptance criteria'),
  },
}, ({ storyKey, epicKey, sprint, acceptanceCriteria }) => ({
  messages: [{
    role: 'user',
    content: {
      type: 'text',
      text:
`Generate Playwright tests for story ${storyKey} (epic ${epicKey}, sprint ${sprint}) using the TestForge MCP tools.

Acceptance criteria:
${acceptanceCriteria}

Steps:
1. Call testforge_get_authoring_guide and testforge_get_framework_context.
2. Write one spec covering every criterion (positive, negative, edge). Tag each test with a type tag plus @sprint-${sprint} @epic-${epicKey} @story-${storyKey}.
3. Save it with testforge_save_spec (storyKey ${storyKey}). If rejected, fix every issue and save again.
4. Run it with testforge_run_work_item { key: "${storyKey}" }. If tests fail, use testforge_get_test_details, decide whether the test or the app is wrong, fix the test if it is the test, and re-run.
5. Report the results. Ask me before calling testforge_create_story_branch and testforge_raise_pull_request.`,
    },
  }],
}));

await server.connect(new StdioServerTransport());
