/**
 * Run orchestrator: turns a browser-UI selection into a Playwright invocation, spawns it,
 * parses the stream reporter's NDJSON events, keeps a live run model, persists it, and fans
 * events out over WebSocket.
 */
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BROWSER_PROJECTS, config, FRAMEWORK_DIR, RUNS_DIR, TYPE_TAGS } from '../config';
import { hub } from '../lib/hub';
import { makeRedactor, redactDeep, secretValues, type Redactor } from '../lib/redact';
import { planRetention, retentionFromEnv, type RetentionPolicy } from '../lib/retention';
import { writeJsonAtomic } from '../lib/json-store';
import { bddgenCli, killTree, playwrightCli, runNode, spawnNode } from '../lib/proc';
import { environments, integrations, QUARANTINE_FILE, secrets } from './settings';
import { testData } from './testdata';

const MARKER = '@@tf@@';
export const BASELINES_DIR = path.join(FRAMEWORK_DIR, 'baselines');

export interface RunRequest {
  /** Owning project (set by the server from the route). Runs from before projects existed belong to 'default'. */
  projectId?: string;
  envId?: string;
  targetUrl?: string;
  types?: string[];
  browsers?: string[];
  workers?: number;
  retries?: number;
  headed?: boolean;
  /** Extra regex ANDed with the type tags, e.g. "@story-CHK-101" or "@sprint-24". */
  grep?: string;
  grepInvert?: string;
  /** Spec files or file:line locations relative to framework/. */
  files?: string[];
  shard?: { current: number; total: number };
  updateSnapshots?: boolean;
  /** Run exactly these Playwright projects (overrides browsers/types mapping). */
  projects?: string[];
  forceAuth?: boolean;
  trace?: 'on' | 'off' | 'retain-on-failure' | 'on-first-retry';
  label?: string;
  trigger?: string;
  /** Who started it (signed-in user name, 'local', 'scheduler' or 'ci-webhook'). Set by the server, never by clients. */
  actor?: string;
  /** Set by the QA-agent service for runs it starts. Never taken from clients. */
  agentId?: string;
  /** Set for runs started from a test cycle; their results feed the cycle. Never taken from clients. */
  cycleId?: string;
  /** Device Lab: emulated devices for web tests (ids from /api/devices); each becomes a device-<id> project. */
  devices?: string[];
  /** Native app run: an app build on Device Lab targets (Appium); each target becomes an app-<id> project. */
  app?: { buildId: string; targets: string[] };
  /** Exploratory-testing settings (passed to the explorer as TF_EXPLORE). Set via /api/explore only. */
  explore?: Record<string, unknown>;
  /** Cucumber run of a TestForge project's features (playwright-bdd). Set by the server from the project route, never by clients. */
  bdd?: { project: string; platform: 'web' | 'mobile' };
  /** BDD: only these test cases (tags @<KEY>-TC-0001). */
  tcIds?: string[];
  /** BDD: skip scenarios still tagged @draft. */
  approvedOnly?: boolean;
  /** BDD: also run scenarios tagged @quarantine (excluded by default). */
  includeQuarantined?: boolean;
}

export type FinishListener = (run: RunRec) => void;
/** Resolves devices / app targets at spawn time (registered by the Device Lab; avoids an import cycle). */
export type DeviceResolver = (req: RunRequest, runId: string, label: string) => Promise<{ devices: unknown[]; apps: unknown[] }>;

export interface StepRec { id: string; parentId?: string; title: string; category: string; startTime: number; duration?: number; error?: { message: string }; location?: { file: string; line: number } }
export interface LogRec { kind: 'console' | 'network' | 'pageerror' | 'stdout' | 'stderr'; ts: number; level?: string; text?: string; method?: string; url?: string; status?: number | null; ms?: number | null; failure?: string }
export interface Attachment { name: string; contentType: string; path?: string; url?: string; body?: string }
export interface AttemptRec { retry: number; status?: string; startTime: number; duration?: number; workerIndex: number; steps: StepRec[]; errors: { message: string; snippet?: string; location?: { file: string; line: number } }[]; attachments: Attachment[]; logs: LogRec[] }
export interface TestRec {
  id: string; title: string; titlePath: string[]; file: string; line: number; project: string; tags: string[];
  annotations: { type: string; description?: string }[];
  state: 'queued' | 'running' | 'retrying' | 'done';
  status?: string; outcome?: string; classification?: string; signature?: string;
  attempts: AttemptRec[]; duration: number; flagged?: boolean;
}
export type RunStatus = 'queued' | 'running' | 'passed' | 'failed' | 'flaky' | 'aborted' | 'error' | 'interrupted';
export interface RunRec {
  id: string; label: string; trigger: string; status: RunStatus;
  createdAt: number; startedAt?: number; finishedAt?: number; durationMs?: number;
  request: RunRequest; env: { id: string; name: string; baseURL: string; readOnly: boolean };
  command: string; projects: string[]; workers: number; total: number;
  counts: { passed: number; failed: number; flaky: number; skipped: number; running: number };
  tests: Record<string, TestRec>; log: string[]; exitCode?: number | null; error?: string; version?: string;
  /** Heavy artifacts removed by retention; run.json (history/trends) is kept. */
  artifactsPruned?: boolean;
  reportUrl?: string;
}

const LOG_CAP = 2000;
const PER_ATTEMPT_LOG_CAP = 600;

class RunManager {
  private runs = new Map<string, RunRec>();
  private procs = new Map<string, ChildProcess>();
  private queue: string[] = [];
  private lastFrame = new Map<string, Record<string, unknown>>(); // `${runId}:${testId}` → frame event
  private dirty = new Set<string>();
  private finishListeners = new Set<FinishListener>();
  private preparing = new Set<string>();
  private resolveDevices: DeviceResolver | null = null;

  setDeviceResolver(fn: DeviceResolver) { this.resolveDevices = fn; }

  /** Called once for every run that reaches a terminal state. Returns an unsubscribe function. */
  onFinish(fn: FinishListener) {
    this.finishListeners.add(fn);
    return () => { this.finishListeners.delete(fn); };
  }

  constructor() {
    for (const id of fs.existsSync(RUNS_DIR) ? fs.readdirSync(RUNS_DIR) : []) {
      try {
        const run = JSON.parse(fs.readFileSync(path.join(RUNS_DIR, id, 'run.json'), 'utf8')) as RunRec;
        if (run.status === 'running' || run.status === 'queued') run.status = 'interrupted';
        this.runs.set(run.id, run);
      } catch { /* incomplete dir */ }
    }
    setInterval(() => this.flushDirty(), 2000).unref();
    setTimeout(() => this.prune(), 5_000).unref();
    setInterval(() => this.prune(), 6 * 3_600_000).unref();
  }

  /** Applies the retention policy (TF_*_RETENTION_*). Returns what was removed. */
  prune(policy: RetentionPolicy = retentionFromEnv()) {
    const plan = planRetention([...this.runs.values()], policy);
    for (const id of plan.deleteRuns) {
      try {
        fs.rmSync(this.runDir(id), { recursive: true, force: true });
        this.runs.delete(id);
      } catch (e) { console.warn(`[retention] could not delete ${id}: ${(e as Error).message}`); }
    }
    for (const id of plan.pruneArtifacts) {
      const run = this.runs.get(id);
      if (!run) continue;
      try {
        for (const entry of fs.readdirSync(this.runDir(id))) {
          if (entry !== 'run.json') fs.rmSync(path.join(this.runDir(id), entry), { recursive: true, force: true });
        }
        run.artifactsPruned = true;
        run.reportUrl = undefined;
        for (const t of Object.values(run.tests)) for (const a of t.attempts) a.attachments = a.attachments.filter((x) => !x.url);
        this.persist(run);
      } catch (e) { console.warn(`[retention] could not prune ${id}: ${(e as Error).message}`); }
    }
    if (plan.deleteRuns.length || plan.pruneArtifacts.length) {
      console.log(`[retention] deleted ${plan.deleteRuns.length} run(s), pruned artifacts of ${plan.pruneArtifacts.length}`);
    }
    return plan;
  }

  list(limit = 50, projectId?: string) {
    return [...this.runs.values()].filter((r) => !projectId || runProject(r) === projectId).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  get(id: string) {
    return this.runs.get(id);
  }

  latest(filter: (r: RunRec) => boolean = () => true) {
    return this.list(500).find(filter);
  }

  active(projectId?: string) {
    return [...this.runs.values()].filter((r) => (r.status === 'running' || r.status === 'queued') && (!projectId || runProject(r) === projectId));
  }

  frame(runId: string, testId: string) {
    return this.lastFrame.get(`${runId}:${testId}`);
  }

  runDir(id: string) {
    return path.join(RUNS_DIR, id);
  }

  start(req: RunRequest): RunRec {
    const envId = req.envId ?? 'local';
    const envRec = environments.raw(envId);
    if (!envRec && !req.targetUrl) throw new Error(`Unknown environment "${envId}" and no targetUrl given`);
    const baseURL = (req.targetUrl || envRec!.baseURL).replace(/\/+$/, '');
    let parsed: URL;
    try { parsed = new URL(baseURL); } catch { throw new Error('targetUrl must be an absolute http(s) URL'); }
    // file:, javascript:, ftp: … would point the browsers at local files or script, not a web app.
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('targetUrl must use http or https');

    const id = 'run_' + randomBytes(3).toString('hex');
    const { args, projects } = buildArgs(req, envRec?.readOnly ?? false);
    const workers = clamp(req.workers ?? 4, 1, config.maxWorkers);
    const run: RunRec = {
      id,
      label: req.label || describe(req),
      trigger: req.trigger ?? 'Manual',
      status: 'queued',
      createdAt: Date.now(),
      request: { ...req, envId },
      env: { id: envRec?.id ?? 'adhoc', name: envRec?.name ?? 'Ad-hoc', baseURL, readOnly: envRec?.readOnly ?? false },
      command: req.bdd
        ? `TF_BDD_PROJECT=${req.bdd.project} npx bddgen test -c playwright.bdd.config.ts && BASE_URL=${baseURL} npx playwright test ${args.join(' ')}`
        : `BASE_URL=${baseURL} npx playwright test ${args.join(' ')}`,
      projects,
      workers,
      total: 0,
      counts: { passed: 0, failed: 0, flaky: 0, skipped: 0, running: 0 },
      tests: {},
      log: [],
    };
    this.runs.set(id, run);
    fs.mkdirSync(this.runDir(id), { recursive: true });
    this.persist(run);
    this.queue.push(id);
    this.broadcastSummary(run);
    this.pump();
    return run;
  }

  abort(id: string) {
    const run = this.runs.get(id);
    if (!run) throw new Error('Run not found');
    if (run.status === 'queued') {
      this.queue = this.queue.filter((q) => q !== id);
      this.finish(run, 'aborted', null);
    } else if (run.status === 'running') {
      run.status = 'aborted';
      const proc = this.procs.get(id);
      if (proc) killTree(proc);
    }
    return run;
  }

  flagTest(runId: string, testId: string, flagged: boolean) {
    const t = this.runs.get(runId)?.tests[testId];
    if (!t) throw new Error('Test not found in run');
    t.flagged = flagged;
    this.persist(this.runs.get(runId)!);
    return t;
  }

  private pump() {
    while (this.procs.size + this.preparing.size < config.maxConcurrentRuns && this.queue.length) {
      const id = this.queue.shift()!;
      const run = this.runs.get(id);
      if (run && run.status === 'queued') this.spawn(run);
    }
  }

private spawn(run: RunRec) {
    const req = run.request;
    if (!req.devices?.length && !req.app) return this.launch(run, {});
    if (!this.resolveDevices) { run.error = 'Device Lab is not available'; this.finish(run, 'error', null); return; }
    this.preparing.add(run.id);
    run.status = 'running';
    run.startedAt = Date.now();
    this.pushLog(run, req.app ? 'Preparing native-app targets (BrowserStack uploads can take a minute)…' : 'Preparing device profiles…');
    this.broadcastSummary(run);
    this.resolveDevices(req, run.id, run.label).then((r) => {
      this.preparing.delete(run.id);
      if ((run.status as RunStatus) === 'aborted') { this.finish(run, 'aborted', null); this.pump(); return; }
      this.launch(run, { TF_DEVICES: r.devices.length ? JSON.stringify(r.devices) : '', TF_APP_TARGETS: r.apps.length ? JSON.stringify(r.apps) : '' });
    }).catch((e) => {
      this.preparing.delete(run.id);
      run.error = (e as Error).message;
      this.pushLog(run, `Device Lab: ${run.error}`, 'stderr');
      this.finish(run, 'error', null);
      this.pump();
    });
  }

  private launch(run: RunRec, extraEnv: Record<string, string>) {
    const req = run.request;
    const { args } = buildArgs(req, run.env.readOnly);
    const dir = this.runDir(run.id);
    const slack = integrations.get('slack');
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...secrets.asEnv(),
      ...environments.runEnv(run.env.id),
      BASE_URL: run.env.baseURL,
      TF_ENV_ID: run.env.id === 'adhoc' ? 'adhoc' : run.env.id,
      TF_STREAM: '1',
      TF_LIVE_SCREENCAST: config.liveScreencast ? '1' : '0',
      TF_OUTPUT_DIR: path.join(dir, 'test-results'),
      TF_REPORT_DIR: path.join(dir, 'report'),
      TF_QUARANTINE_FILE: QUARANTINE_FILE,
      TF_WORKERS: String(run.workers),
      TF_RETRIES: String(clamp(req.retries ?? 0, 0, 5)),
      TF_HEADED: req.headed ? '1' : '0',
      TF_FORCE_AUTH: req.forceAuth ? '1' : '0',
      TF_EXPLORE: req.explore ? JSON.stringify(req.explore) : '',
      TF_DEVICES: '',
      TF_APP_TARGETS: '',
      ...extraEnv,
      TF_TRACE: req.trace ?? 'retain-on-failure',
      TF_WEBHOOK_URL: slack?.enabled ? secrets.value('SLACK_WEBHOOK_URL') : '',
      FORCE_COLOR: '0',
      PW_TEST_HTML_REPORT_OPEN: 'never',
      ...(req.bdd ? { TF_BDD_PROJECT: req.bdd.project, TF_BDD_PLATFORM: req.bdd.platform, TF_TEST_DATA_FILE: testData.writeRunFile(req.bdd.project, run.env.id, run.id) } : {}),
    };
    // Secret values never reach the run's log, steps, errors or live stream (Playwright names steps after typed text).
    this.redactors.set(run.id, makeRedactor(secretValues(secrets.asEnv(), childEnv)));
    if (req.bdd && !extraEnv.__generated) return this.generate(run, childEnv, extraEnv);

    run.status = 'running';
    run.startedAt = Date.now();
    this.pushLog(run, `$ ${run.command}`);
    this.emit(run, { type: 'run:started', command: run.command, startedAt: run.startedAt });
    this.broadcastSummary(run);

    const child = spawnNode(playwrightCli(), ['test', ...args], { cwd: FRAMEWORK_DIR, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    this.procs.set(run.id, child);

    let buf = '';
    child.stdout!.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        this.onLine(run, line);
      }
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) if (line.trim()) this.pushLog(run, line, 'stderr');
    });
    child.on('error', (e) => { run.error = e.message; });
    child.on('close', (code) => {
      if (buf) this.onLine(run, buf);
      this.procs.delete(run.id);
      const aborted = run.status === 'aborted';
      const status: RunStatus = aborted ? 'aborted'
        : run.counts.failed > 0 ? 'failed'
        : code !== 0 && run.total === 0 ? 'error'
        : code !== 0 ? 'failed'
        : run.counts.flaky > 0 ? 'flaky' : 'passed';
      this.finish(run, status, code);
      this.pump();
    });
  }

  /** BDD runs: feature files → Playwright specs (bddgen) before the test process starts. Undefined steps fail here, not mid-run. */
  private generate(run: RunRec, childEnv: NodeJS.ProcessEnv, extraEnv: Record<string, string>) {
    this.preparing.add(run.id);
    run.status = 'running';
    run.startedAt ??= Date.now();
    this.pushLog(run, '$ bddgen test -c playwright.bdd.config.ts');
    this.broadcastSummary(run);
    runNode(bddgenCli(), ['test', '-c', 'playwright.bdd.config.ts'], { cwd: FRAMEWORK_DIR, env: childEnv, timeoutMs: 180_000 }).then((g) => {
      this.preparing.delete(run.id);
      if ((run.status as RunStatus) === 'aborted') { this.finish(run, 'aborted', null); this.pump(); return; }
      if (g.code !== 0) {
        for (const line of (g.stderr + g.stdout).split(/\r?\n/).filter((l) => l.trim()).slice(0, 60)) this.pushLog(run, line, 'stderr');
        run.error = 'Feature generation failed (bddgen). Run the Test validator for details.';
        this.finish(run, 'error', g.code);
        this.pump();
        return;
      }
      this.launch(run, { ...extraEnv, __generated: '1' });
    });
  }

  private finish(run: RunRec, status: RunStatus, code: number | null) {
    testData.removeRunFile(run.id);
    run.status = status;
    run.exitCode = code;
    run.finishedAt = Date.now();
    run.durationMs = run.startedAt ? run.finishedAt - run.startedAt : 0;
    for (const t of Object.values(run.tests)) if (t.state !== 'done') { t.state = 'done'; t.status ??= status === 'aborted' ? 'interrupted' : 'skipped'; }
    if (fs.existsSync(path.join(this.runDir(run.id), 'report', 'html', 'index.html'))) run.reportUrl = `/artifacts/${run.id}/report/html/index.html`;
    recount(run);
    this.persist(run);
    this.emit(run, { type: 'run:finished', status, exitCode: code, durationMs: run.durationMs, counts: run.counts, reportUrl: run.reportUrl });
    this.broadcastSummary(run);
    for (const fn of this.finishListeners) {
      try { fn(run); } catch (e) { console.error('[runs] finish listener failed:', (e as Error).message); }
    }
    this.redactors.delete(run.id);
  }

  private onLine(run: RunRec, line: string) {
    const at = line.indexOf(MARKER);
    if (at < 0) {
      if (line.trim()) this.pushLog(run, line);
      return;
    }
    let ev: Record<string, any>;
    try { ev = JSON.parse(line.slice(at + MARKER.length)); } catch { return; }
    this.apply(run, ev);
  }

  /** Applies one reporter event to the run model, then forwards it (sometimes enriched) to subscribers. */
  private apply(run: RunRec, ev: Record<string, any>) {
    if (ev.type !== 'live:frame') ev = redactDeep(ev, this.redact(run));
    const attemptOf = (t: TestRec | undefined, retry: number) => t?.attempts.find((a) => a.retry === retry);
    switch (ev.type) {
      case 'run:begin': {
        run.total = ev.total;
        run.version = ev.version;
        for (const m of ev.tests as any[]) run.tests[m.testId] = this.newTest(m);
        this.emit(run, { type: 'run:begin', total: ev.total, version: ev.version, projects: ev.projects, workers: ev.workers, tests: Object.values(run.tests).map(slimTest) });
        this.dirty.add(run.id);
        return;
      }
      case 'test:begin': {
        const t = (run.tests[ev.testId] ??= this.newTest(ev));
        t.state = 'running';
        t.attempts.push({ retry: ev.retry, startTime: ev.startTime, workerIndex: ev.workerIndex, steps: [], errors: [], attachments: [], logs: [] });
        recount(run);
        break;
      }
      case 'step:begin': {
        const a = attemptOf(run.tests[ev.testId], ev.retry);
        a?.steps.push({ id: ev.stepId, parentId: ev.parentStepId, title: ev.title, category: ev.category, startTime: ev.startTime, location: ev.location });
        break;
      }
      case 'step:end': {
        const s = attemptOf(run.tests[ev.testId], ev.retry)?.steps.find((x) => x.id === ev.stepId);
        if (s) { s.duration = ev.duration; if (ev.error) s.error = { message: ev.error.message }; }
        break;
      }
      case 'test:end': {
        const t = run.tests[ev.testId];
        if (!t) break;
        const a = attemptOf(t, ev.retry);
        if (a) {
          a.status = ev.status;
          a.duration = ev.duration;
          a.errors = (ev.errors ?? []).map((e: any) => ({ message: e.message, snippet: e.snippet, location: e.location }));
          a.attachments = (ev.attachments ?? []).map((x: Attachment) => ({ ...x, url: x.path ? this.artifactUrl(run.id, x.path) : undefined }));
        }
        t.annotations = ev.annotations ?? t.annotations;
        t.status = ev.status;
        t.outcome = ev.outcome;
        t.duration += ev.duration ?? 0;
        if (ev.willRetry) t.state = 'retrying';
        else { t.state = 'done'; t.classification = ev.classification; t.signature = ev.signature; }
        recount(run);
        this.dirty.add(run.id);
        ev = { ...ev, attachments: a?.attachments };
        break;
      }
      case 'live:frame': {
        this.lastFrame.set(`${run.id}:${ev.testId}`, ev);
        this.emit(run, ev);
        return; // frames are never persisted
      }
      case 'live:console': case 'live:network': case 'live:pageerror': case 'log': {
        const a = attemptOf(run.tests[ev.testId], ev.retry ?? 0);
        const kind = ev.type === 'log' ? ev.stream : ev.type.slice(5);
        const rec: LogRec = { kind, ts: ev.ts, level: ev.level, text: ev.text, method: ev.method, url: ev.url, status: ev.status, ms: ev.ms, failure: ev.failure };
        if (a && a.logs.length < PER_ATTEMPT_LOG_CAP) a.logs.push(rec);
        if (ev.type === 'log' && !ev.testId) this.pushLog(run, ev.text, ev.stream);
        break;
      }
      case 'run:error':
        this.pushLog(run, `ERROR: ${ev.error?.message ?? 'unknown'}`, 'stderr');
        run.error = ev.error?.message;
        break;
      case 'run:end':
        break;
    }
    this.emit(run, ev);
  }

  private newTest(m: any): TestRec {
    return {
      id: m.testId, title: m.title, titlePath: m.titlePath ?? [m.title], file: m.file, line: m.line, project: m.project,
      tags: m.tags ?? [], annotations: m.annotations ?? [], state: 'queued', attempts: [], duration: 0,
    };
  }

  artifactUrl(runId: string, abs: string) {
    const enc = (rel: string) => rel.split(path.sep).map(encodeURIComponent).join('/');
    const rel = path.relative(this.runDir(runId), abs);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return `/artifacts/${runId}/${enc(rel)}`;
    // Visual "expected" attachments point straight at the committed baseline file.
    const base = path.relative(BASELINES_DIR, abs);
    if (!base.startsWith('..') && !path.isAbsolute(base)) return `/baselines/${enc(base)}`;
    return undefined;
  }

  /** Per-run secret masks; kept in memory only, never persisted. */
  private redactors = new Map<string, Redactor>();
  private redact(run: RunRec): Redactor { return this.redactors.get(run.id) ?? ((t) => t); }

  private pushLog(run: RunRec, text: string, stream = 'stdout') {
    text = this.redact(run)(text);
    run.log.push(text);
    if (run.log.length > LOG_CAP) run.log.splice(0, run.log.length - LOG_CAP);
    this.emit(run, { type: 'runner:log', stream, text, ts: Date.now() });
  }

  private emit(run: RunRec, event: Record<string, unknown>) {
    hub.run(run.id, { ts: Date.now(), ...event });
    if (event.type === 'test:end' || event.type === 'test:begin') this.broadcastSummary(run);
  }

  private broadcastSummary(run: RunRec) {
    hub.global({ type: 'run:summary', run: runSummary(run) }, runProject(run));
  }

  private flushDirty() {
    for (const id of this.dirty) { const r = this.runs.get(id); if (r) this.persist(r); }
    this.dirty.clear();
  }

  private persist(run: RunRec) {
    writeJsonAtomic(path.join(this.runDir(run.id), 'run.json'), run);
  }
}

// ─── helpers ─────────────────────────────────────────────────────────
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number(n) || lo)));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function buildArgs(req: RunRequest, readOnly: boolean): { args: string[]; projects: string[] } {
  const args: string[] = [];
  const bdd = !!req.bdd;
  if (bdd) args.push('-c', 'playwright.bdd.config.ts');
  const files = (req.files ?? []).filter((f) => /^[\w./@-]+(:\d+)?$/.test(f) && !f.includes('..'));
  args.push(...files);

  // BDD scenarios carry their test type as a plain @<type> tag.
  const tags = (req.types ?? []).map((t) => TYPE_TAGS[t] ?? (bdd && /^[a-z0-9-]{2,30}$/.test(t) ? `@${t}` : '')).filter(Boolean);
  const parts: string[] = [];
  if (tags.length) parts.push(`(?=.*(${tags.map(escapeRe).join('|')})\\b)`);
  const tcIds = (req.tcIds ?? []).filter((t) => /^[A-Z][A-Z0-9]*-TC-\d+$/i.test(t));
  if (bdd && tcIds.length) parts.push(`(?=.*@(${tcIds.map(escapeRe).join('|')})\\b)`);
  if (req.grep) parts.push(`(?=.*${req.grep})`);
  if (parts.length) args.push('--grep', parts.join(''));

  const inverts = [req.grepInvert, readOnly ? '@destructive' : '', bdd && req.approvedOnly ? '@draft\\b' : '', bdd && !req.includeQuarantined && !tcIds.length ? '@quarantine\\b' : ''].filter(Boolean);
  if (inverts.length) args.push('--grep-invert', inverts.join('|'));

  let projects: string[];
  if (req.projects?.length) projects = req.projects;
  else {
    const onDevices = !!req.devices?.length || !!req.app;
    const browsers = (req.browsers?.length ? req.browsers : onDevices ? [] : ['chromium']).filter((b) => (BROWSER_PROJECTS as readonly string[]).includes(b));
    projects = [...browsers];
    for (const d of req.devices ?? []) if (/^[a-z0-9][a-z0-9-]{0,59}$/.test(d)) projects.push(`device-${d}`);
    for (const a of req.app?.targets ?? []) if (/^[a-z0-9][a-z0-9-]{0,99}$/.test(a)) projects.push(`app-${a}`);
    const apiSelected = (req.types ?? []).includes('api') || (!req.types?.length && files.some((f) => f.includes('.api.spec.')));
    if (!bdd && (apiSelected || (!req.types?.length && !files.length))) projects.push('api');
  }
  for (const p of projects) args.push(`--project=${p}`);

  if (req.shard && req.shard.total > 1) args.push(`--shard=${req.shard.current}/${req.shard.total}`);
  if (req.updateSnapshots) args.push('--update-snapshots=all');
  args.push(`--workers=${clamp(req.workers ?? 4, 1, config.maxWorkers)}`, `--retries=${clamp(req.retries ?? 0, 0, 5)}`);
  return { args, projects };
}

function describe(req: RunRequest) {
  if (req.updateSnapshots) return 'Baseline update';
  if (req.files?.length) return req.files.length === 1 ? req.files[0] : `${req.files.length} specs`;
  const names: Record<string, string> = { smoke: 'Smoke', sanity: 'Sanity', e2e: 'E2E', regression: 'Regression', api: 'API', visual: 'Visual', a11y: 'WCAG', perf: 'Vitals', integration: 'Integration', health: 'Health', crossbrowser: 'Cross-Browser', security: 'Security' };
  const t = (req.types ?? []).map((x) => names[x] ?? x);
  const base = t.length >= 9 ? 'Full Matrix' : t.length ? t.join(' + ') : 'All specs';
  return req.grep ? `${base} · ${req.grep}` : base;
}

function recount(run: RunRec) {
  const c = { passed: 0, failed: 0, flaky: 0, skipped: 0, running: 0 };
  for (const t of Object.values(run.tests)) {
    if (t.state === 'running' || t.state === 'retrying') c.running++;
    else if (t.state !== 'done') continue;
    else if (t.outcome === 'flaky') c.flaky++;
    else if (t.outcome === 'skipped' || t.status === 'skipped') c.skipped++;
    else if (t.outcome === 'unexpected' || (t.status && t.status !== 'passed')) c.failed++;
    else c.passed++;
  }
  run.counts = c;
}

export function slimTest(t: TestRec) {
  const last = t.attempts[t.attempts.length - 1];
  return {
    id: t.id, title: t.title, titlePath: t.titlePath, file: t.file, line: t.line, project: t.project, tags: t.tags,
    state: t.state, status: t.status, outcome: t.outcome, classification: t.classification, duration: t.duration,
    retries: Math.max(0, t.attempts.length - 1), error: last?.errors[0]?.message?.split('\n')[0], flagged: t.flagged,
    workerIndex: last?.workerIndex,
  };
}

export function runSummary(r: RunRec) {
  return {
    id: r.id, label: r.label, trigger: r.trigger, status: r.status, env: r.env, createdAt: r.createdAt,
    startedAt: r.startedAt, finishedAt: r.finishedAt, durationMs: r.durationMs ?? (r.startedAt ? Date.now() - r.startedAt : 0),
    total: r.total, counts: r.counts, projects: r.projects, workers: r.workers, command: r.command, reportUrl: r.reportUrl,
    error: r.error, request: r.request, actor: r.request.actor ?? 'local', projectId: runProject(r),
  };
}

export const runProject = (r: { request: RunRequest }) => r.request.projectId ?? 'default';
export const runs = new RunManager();
