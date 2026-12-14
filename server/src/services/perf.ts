/**
 * Performance tests per project: k6 scripts and JMeter plans kept in framework/projects/<id>/perf (so they ship
 * with the project's pull requests), run one at a time against the project's base URL or an environment, with
 * results parsed into one metrics shape and checked against thresholds (p95, error rate, throughput).
 *
 *   k6      k6 run --out csv=results.csv  (+ the HTML web-dashboard export)   env BASE_URL, TF_VUS, TF_DURATION, TF_RAMP_UP
 *   JMeter  java -jar ApacheJMeter.jar -n -t plan.jmx -l results.jtl -e -o report   -Jthreads -Jduration -Jrampup -Jprotocol -Jhost -Jport -Jbase_path
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config';
import { hub } from '../lib/hub';
import { JsonStore } from '../lib/json-store';
import { killTree } from '../lib/proc';
import {
  checkScript, evaluateThresholds, generateK6, normaliseLoad, normaliseThresholds, parseJtl, parseK6Csv, starterJmx, starterK6,
  DEFAULT_LOAD, DEFAULT_THRESHOLDS, PERF_TOOLS,
  type LabelStats, type PerfLoad, type PerfMetrics, type PerfThresholds, type PerfTool, type SeriesPoint, type ThresholdCheck,
} from '../lib/perf';
import { projectRoot, slug } from './bdd';
import { projects, type Project } from './projects';
import { environments, secrets } from './settings';
import { testCases } from './testcases';
import { jmeterHome, javaPath, k6Path } from './tools';

export interface PerfTest {
  id: string; projectId: string; name: string; description: string; tool: PerfTool;
  file: string;                     // relative to framework/projects/<id>/perf
  source: 'upload' | 'generated' | 'starter';
  tcIds: string[];                  // API cases a generated k6 script came from
  load: PerfLoad; thresholds: PerfThresholds; envId: string;
  createdBy: string; createdAt: number; updatedAt: number;
}
export type PerfStatus = 'queued' | 'running' | 'passed' | 'failed' | 'error' | 'aborted';
export interface PerfRun {
  id: string; projectId: string; testId: string; testName: string; tool: PerfTool;
  status: PerfStatus; actor: string; trigger: string; baseURL: string;
  load: PerfLoad; thresholds: PerfThresholds;
  createdAt: number; startedAt?: number; finishedAt?: number;
  metrics?: PerfMetrics; labels?: LabelStats[]; series?: SeriesPoint[]; checks?: ThresholdCheck[];
  verdict?: string; error?: string; exitCode?: number | null; report?: boolean; log?: string[];
}

const MAX_RUNS = 500;
const LOG_LINES = 200;
export const PERF_RUNS_DIR = path.join(DATA_DIR, 'perf-runs');
fs.mkdirSync(PERF_RUNS_DIR, { recursive: true });

const testStore = new JsonStore<{ tests: PerfTest[] }>('perf-tests.json', () => ({ tests: [] }));
const runStore = new JsonStore<{ runs: PerfRun[] }>('perf-runs.json', () => ({ runs: [] }));
runStore.update((d) => {
  for (const r of d.runs) if (r.status === 'queued' || r.status === 'running') { r.status = 'error'; r.error = 'Interrupted by a control-plane restart'; r.finishedAt ??= Date.now(); }
});

const perfDir = (pid: string) => path.join(projectRoot(pid), 'perf');
const ext = (t: PerfTool) => (t === 'k6' ? '.js' : '.jmx');
const finishListeners = new Set<(r: PerfRun) => void>();
const queue: string[] = [];
let current: { runId: string; child?: ChildProcess; aborted: boolean } | undefined;

function scriptPath(t: PerfTest) {
  const dir = perfDir(t.projectId);
  const f = path.resolve(dir, t.file);
  if (!f.startsWith(dir + path.sep)) throw new Error('Invalid script path');
  return f;
}
function uniqueFile(pid: string, name: string, tool: PerfTool, own?: string) {
  const base = slug(name).slice(0, 50) || 'load-test';
  let f = base + ext(tool), n = 2;
  const taken = new Set(testStore.get().tests.filter((t) => t.projectId === pid && t.file !== own).map((t) => t.file));
  while (taken.has(f) || (f !== own && fs.existsSync(path.join(perfDir(pid), f)))) f = `${base}-${n++}${ext(tool)}`;
  return f;
}
const broadcast = (r: PerfRun) => hub.global({ type: 'perf:run', run: summary(r) }, r.projectId);
const summary = (r: PerfRun) => { const { labels, series, log, ...rest } = r; return rest; };

export const perf = {
  onFinish(fn: (r: PerfRun) => void) { finishListeners.add(fn); return () => finishListeners.delete(fn); },

  tests(pid: string) {
    const runs = runStore.get().runs.filter((r) => r.projectId === pid);
    return testStore.get().tests.filter((t) => t.projectId === pid).map((t) => {
      const last = runs.find((r) => r.testId === t.id);
      return { ...t, last: last ? summary(last) : undefined };
    });
  },
  test(pid: string, id: string) {
    const t = testStore.get().tests.find((x) => x.projectId === pid && x.id === id);
    if (!t) throw new Error('Performance test not found');
    return t;
  },
  script(pid: string, id: string) {
    const t = this.test(pid, id);
    const f = scriptPath(t);
    return { file: t.file, content: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '' };
  },

  /**
   * Creates a test from an uploaded script (`content`), from API cases (`generate: { tcIds }`, k6 only) or a starter
   * script for the tool.
   */
  create(p: Project, input: Record<string, any>, actor: string) {
    const tool = String(input.tool ?? 'k6') as PerfTool;
    if (!PERF_TOOLS.includes(tool)) throw new Error('tool must be k6 or jmeter');
    const name = String(input.name ?? '').trim().slice(0, 120);
    if (!name) throw new Error('name is required');
    let content: string, source: PerfTest['source'], tcIds: string[] = [];
    if (input.generate) {
      if (tool !== 'k6') throw new Error('Scripts are generated for k6; upload a .jmx for JMeter');
      const ids: string[] = Array.isArray(input.generate.tcIds) ? input.generate.tcIds.map(String) : [];
      const all = testCases.list(p.id);
      const cases = (ids.length ? all.filter((c) => ids.includes(c.id)) : all.filter((c) => c.type === 'api' && c.status !== 'obsolete' && c.status !== 'rejected'));
      if (!cases.length) throw new Error(ids.length ? 'None of the selected test cases exist' : 'This project has no API test cases to generate from');
      const g = generateK6(cases, name);
      if (!g.requests) throw new Error('The selected cases have no API request steps ("When I send a GET request to …")');
      content = g.script; source = 'generated'; tcIds = cases.filter((c) => !g.skipped.includes(c.id)).map((c) => c.id);
    } else if (typeof input.content === 'string' && input.content.trim()) {
      content = input.content; source = 'upload';
    } else {
      content = tool === 'k6' ? starterK6(name) : starterJmx(name, ['/']);
      source = 'starter';
    }
    const bad = checkScript(tool, content);
    if (bad) throw new Error(bad);
    const envId = String(input.envId ?? '');
    if (envId && !environments.get(envId)) throw new Error(`Environment "${envId}" not found`);
    fs.mkdirSync(perfDir(p.id), { recursive: true });
    const t: PerfTest = {
      id: 'perf_' + randomBytes(4).toString('hex'), projectId: p.id, name, description: String(input.description ?? '').slice(0, 1000),
      tool, file: uniqueFile(p.id, name, tool), source, tcIds,
      load: normaliseLoad(input.load, source === 'upload' && tool === 'k6' ? { ...DEFAULT_LOAD } : DEFAULT_LOAD),
      thresholds: normaliseThresholds(input.thresholds, DEFAULT_THRESHOLDS), envId,
      createdBy: actor, createdAt: Date.now(), updatedAt: Date.now(),
    };
    fs.writeFileSync(scriptPath(t), content);
    testStore.update((d) => { d.tests.push(t); });
    return t;
  },

  update(p: Project, id: string, input: Record<string, any>) {
    const prev = this.test(p.id, id);
    if (input.envId && !environments.get(String(input.envId))) throw new Error(`Environment "${input.envId}" not found`);
    if (typeof input.content === 'string') {
      const bad = checkScript(prev.tool, input.content);
      if (bad) throw new Error(bad);
    }
    let saved!: PerfTest;
    testStore.update((d) => {
      const t = d.tests.find((x) => x.id === id)!;
      if (input.name !== undefined) { const n = String(input.name).trim().slice(0, 120); if (!n) throw new Error('name is required'); t.name = n; }
      if (input.description !== undefined) t.description = String(input.description).slice(0, 1000);
      if (input.load) t.load = normaliseLoad(input.load, t.load);
      if (input.thresholds) t.thresholds = normaliseThresholds(input.thresholds, t.thresholds);
      if (input.envId !== undefined) t.envId = String(input.envId);
      if (typeof input.content === 'string') { fs.writeFileSync(scriptPath(t), input.content); if (t.source === 'generated') t.source = 'upload'; }
      t.updatedAt = Date.now();
      saved = { ...t };
    });
    return saved;
  },

  remove(pid: string, id: string) {
    const t = this.test(pid, id);
    if (current && runStore.get().runs.find((r) => r.id === current!.runId)?.testId === id) throw new Error('The test is running; abort it first');
    try { fs.rmSync(scriptPath(t), { force: true }); } catch { /* already gone */ }
    testStore.update((d) => { d.tests = d.tests.filter((x) => x.id !== id); });
  },

  runs(pid: string, testId?: string, limit = 50) {
    return runStore.get().runs.filter((r) => r.projectId === pid && (!testId || r.testId === testId)).slice(0, limit).map(summary);
  },
  run(pid: string, id: string) {
    const r = runStore.get().runs.find((x) => x.projectId === pid && x.id === id);
    if (!r) throw new Error('Performance run not found');
    return r;
  },
  reportDir(pid: string, id: string) { this.run(pid, id); return path.join(PERF_RUNS_DIR, id, 'report'); },

  /** Queues a run. Load tests compete for the same machine and network, so they run one at a time. */
  start(p: Project, testId: string, actor: string, opts: { envId?: string; trigger?: string } = {}) {
    const t = this.test(p.id, testId);
    const envId = opts.envId ?? t.envId;
    const env = envId ? environments.get(envId) : undefined;
    if (envId && !env) throw new Error(`Environment "${envId}" not found`);
    const baseURL = env?.baseURL ?? p.baseUrl;
    if (!baseURL) throw new Error('No target URL: set the project base URL or pick an environment');
    const r: PerfRun = {
      id: 'pr_' + randomBytes(5).toString('hex'), projectId: p.id, testId: t.id, testName: t.name, tool: t.tool,
      status: 'queued', actor, trigger: opts.trigger ?? 'Manual', baseURL, load: { ...t.load }, thresholds: { ...t.thresholds }, createdAt: Date.now(),
    };
    runStore.update((d) => { d.runs.unshift(r); d.runs.length = Math.min(d.runs.length, MAX_RUNS); });
    queue.push(r.id);
    broadcast(r);
    void pump();
    return summary(r);
  },

  /** Starts a run and resolves when it ends (QA agents). */
  async runAndWait(p: Project, testId: string, actor: string, opts: { envId?: string; trigger?: string; onStart?: (runId: string) => void } = {}): Promise<PerfRun> {
    let id = '';
    let off = () => false;
    const done = new Promise<PerfRun>((resolve) => {
      off = this.onFinish((x) => { if (x.id === id) { off(); resolve(x); } });
    });
    try { id = this.start(p, testId, actor, opts).id; } catch (e) { off(); throw e; }
    opts.onStart?.(id);
    return done;
  },

  abort(pid: string, id: string) {
    const r = this.run(pid, id);
    if (r.status === 'queued') {
      queue.splice(queue.indexOf(id), 1);
      finish(id, (x) => { x.status = 'aborted'; x.verdict = 'Aborted before it started'; });
    } else if (r.status === 'running' && current?.runId === id) {
      current.aborted = true;
      if (current.child) killTree(current.child);
    } else throw new Error('The run is not active');
  },
};

function save(id: string, fn: (r: PerfRun) => void) {
  let out!: PerfRun;
  runStore.update((d) => { const r = d.runs.find((x) => x.id === id); if (r) { fn(r); out = r; } });
  return out;
}
function finish(id: string, fn: (r: PerfRun) => void) {
  const r = save(id, (x) => { fn(x); x.finishedAt = Date.now(); });
  if (!r) return;
  broadcast(r);
  for (const l of finishListeners) { try { l(r); } catch (e) { console.warn('[perf] listener:', (e as Error).message); } }
}

async function pump() {
  if (current) return;
  const id = queue.shift();
  if (!id) return;
  current = { runId: id, aborted: false };
  try { await execute(id); }
  catch (e) { finish(id, (r) => { r.status = 'error'; r.error = (e as Error).message; r.verdict = 'Run errored'; }); }
  finally { current = undefined; void pump(); }
}

async function execute(id: string) {
  const r = runStore.get().runs.find((x) => x.id === id)!;
  const p = projects.list().find((x) => x.id === r.projectId);
  if (!p) throw new Error('Project no longer exists');
  const t = perf.test(r.projectId, r.testId);
  const script = scriptPath(t);
  if (!fs.existsSync(script)) throw new Error(`Script ${t.file} is missing`);
  const dir = path.join(PERF_RUNS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  const results = path.join(dir, r.tool === 'k6' ? 'results.csv' : 'results.jtl');
  const report = path.join(dir, 'report');
  const target = new URL(r.baseURL);
  const L = r.load;
  const env: NodeJS.ProcessEnv = { ...process.env, ...secrets.asEnv(), BASE_URL: r.baseURL, TF_VUS: String(L.vus), TF_DURATION: String(L.durationSec), TF_RAMP_UP: String(L.rampUpSec) };

  let file: string, args: string[];
  if (r.tool === 'k6') {
    const k6 = k6Path();
    if (!k6) throw new Error('k6 is not installed on the TestForge server (see Infrastructure › Test tools)');
    file = k6;
    args = ['run', '--no-color', '--quiet', '--out', `csv=${results}`, ...(L.override ? ['--vus', String(L.vus), '--duration', `${L.durationSec}s`] : []), script];
    fs.mkdirSync(report, { recursive: true });
    Object.assign(env, { K6_WEB_DASHBOARD: 'true', K6_WEB_DASHBOARD_PORT: '-1', K6_WEB_DASHBOARD_EXPORT: path.join(report, 'index.html'), K6_WEB_DASHBOARD_PERIOD: `${Math.max(1, Math.round((L.durationSec + L.rampUpSec) / 60))}s`, K6_NO_USAGE_REPORT: 'true' });
  } else {
    const java = javaPath(), home = jmeterHome();
    if (!home) throw new Error('JMeter is not installed on the TestForge server (see Infrastructure › Test tools)');
    if (!java) throw new Error('A Java runtime is needed for JMeter (see Infrastructure › Test tools)');
    file = java;
    const port = target.port || (target.protocol === 'https:' ? '443' : '80');
    args = [
      '-jar', path.join(home, 'bin', 'ApacheJMeter.jar'), '-n', '-t', script, '-l', results, '-j', path.join(dir, 'jmeter.log'), '-e', '-o', report,
      '-Jjmeter.save.saveservice.output_format=csv', `-Jthreads=${L.vus}`, `-Jduration=${L.durationSec}`, `-Jrampup=${L.rampUpSec}`,
      `-Jprotocol=${target.protocol.replace(':', '')}`, `-Jhost=${target.hostname}`, `-Jport=${port}`, `-Jbase_path=${target.pathname.replace(/\/+$/, '')}`, `-Jbase_url=${r.baseURL}`,
    ];
  }

  save(id, (x) => { x.status = 'running'; x.startedAt = Date.now(); });
  broadcast(runStore.get().runs.find((x) => x.id === id)!);
  const log: string[] = [];
  const push = (chunk: string) => { for (const l of chunk.split(/\r?\n/)) if (l.trim()) log.push(l.slice(0, 500)); if (log.length > LOG_LINES * 2) log.splice(0, log.length - LOG_LINES); };
  // Hard stop well after the planned duration, so a hung tool cannot hold the queue.
  const limitMs = (L.durationSec + L.rampUpSec + 600) * 1000;
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(file, args, { cwd: path.dirname(script), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    current!.child = child;
    const timer = setTimeout(() => { push(`TestForge: stopped after ${Math.round(limitMs / 60000)} min`); killTree(child); }, limitMs);
    child.stdout!.on('data', (d) => push(String(d)));
    child.stderr!.on('data', (d) => push(String(d)));
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (c) => { clearTimeout(timer); resolve(c); });
  });
  fs.writeFileSync(path.join(dir, 'run.log'), log.join('\n'));

  const parsed = fs.existsSync(results) ? await (r.tool === 'k6' ? parseK6Csv(results) : parseJtl(results)) : undefined;
  const hasReport = fs.existsSync(path.join(report, 'index.html'));
  const aborted = current?.aborted;
  finish(id, (x) => {
    x.exitCode = code; x.log = log.slice(-LOG_LINES); x.report = hasReport;
    if (parsed && parsed.metrics.requests) { x.metrics = parsed.metrics; x.labels = parsed.labels; x.series = parsed.series; }
    if (aborted) { x.status = 'aborted'; x.verdict = 'Aborted'; return; }
    if (!x.metrics) {
      x.status = 'error';
      x.error = code === 0 ? 'The test sent no requests' : `${r.tool === 'k6' ? 'k6' : 'JMeter'} exited with code ${code}; see the log`;
      x.verdict = 'No results';
      return;
    }
    const checks = evaluateThresholds(x.metrics, x.thresholds);
    // k6 exits 99 when the script's own thresholds fail.
    if (r.tool === 'k6' && code === 99) checks.push({ key: 'script', label: 'Script thresholds', ok: false, actual: 'crossed', limit: 'as defined in the script' });
    else if (code !== 0 && code !== 99) checks.push({ key: 'script', label: 'Tool exit code', ok: false, actual: String(code), limit: '0' });
    x.checks = checks;
    const ok = checks.every((c) => c.ok);
    x.status = ok ? 'passed' : 'failed';
    const m = x.metrics;
    x.verdict = `${ok ? 'Passed' : 'Failed'} · p95 ${m.p95Ms} ms · ${m.errorRatePct}% errors · ${m.rps} req/s`;
  });
}
