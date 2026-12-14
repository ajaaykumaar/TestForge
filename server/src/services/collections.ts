/**
 * Postman collections per project, run with Newman against the project URL or an environment ({{baseUrl}}).
 * A collection is either uploaded or generated from the project's API test cases; generated ones are rebuilt from
 * the cases before every run, so the repository stays the source of truth. Files live in
 * framework/projects/<id>/postman. Runs go one at a time; a failed request can become a defect.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config';
import { hub } from '../lib/hub';
import { JsonStore } from '../lib/json-store';
import { checkCollection, parseNewmanReport, requestMarkdown, variablesUsed, type NewmanRequest, type NewmanResult } from '../lib/newman';
import { runTool, SerialQueue } from '../lib/tool-runner';
import { projectRoot, slug } from './bdd';
import { defects } from './defects';
import { postmanCollection } from './exporters';
import { projects, type Project } from './projects';
import { environments, secrets } from './settings';
import { testCases } from './testcases';

export interface ApiCollection {
  id: string; projectId: string; name: string; file: string; source: 'upload' | 'generated';
  requests: number; envId: string; variables: Record<string, string>;
  createdBy: string; createdAt: number; updatedAt: number;
}
export type CollectionRunStatus = 'queued' | 'running' | 'passed' | 'failed' | 'error' | 'aborted';
export interface CollectionRun {
  id: string; projectId: string; collectionId: string; name: string; status: CollectionRunStatus;
  target: string; envId: string; actor: string; trigger: string;
  createdAt: number; startedAt?: number; finishedAt?: number;
  stats?: NewmanResult['stats']; requests?: (NewmanRequest & { defectId?: string })[];
  verdict?: string; error?: string; log?: string[];
}

const MAX_RUNS = 300;
const RUNS_DIR = path.join(DATA_DIR, 'collection-runs');
fs.mkdirSync(RUNS_DIR, { recursive: true });
const colStore = new JsonStore<{ collections: ApiCollection[] }>('api-collections.json', () => ({ collections: [] }));
const runStore = new JsonStore<{ runs: CollectionRun[] }>('api-collection-runs.json', () => ({ runs: [] }));
runStore.update((d) => {
  for (const r of d.runs) if (r.status === 'queued' || r.status === 'running') { r.status = 'error'; r.error = 'Interrupted by a control-plane restart'; r.finishedAt ??= Date.now(); }
});
const queue = new SerialQueue();
const dirOf = (pid: string) => path.join(projectRoot(pid), 'postman');
const summary = (r: CollectionRun) => { const { requests, log, ...rest } = r; return rest; };
const broadcast = (r: CollectionRun) => hub.global({ type: 'collection:run', run: summary(r) }, r.projectId);

function fileOf(c: ApiCollection) {
  const dir = dirOf(c.projectId);
  const f = path.resolve(dir, c.file);
  if (!f.startsWith(dir + path.sep)) throw new Error('Invalid collection path');
  return f;
}
function cleanVars(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== 'object') return out;
  for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, 50)) {
    if (!/^[\w.-]{1,64}$/.test(k)) throw new Error(`Variable name "${k}" is not allowed`);
    if (k === 'baseUrl') continue; // set from the target
    out[k] = String(val ?? '').slice(0, 2000);
  }
  return out;
}
function generated(p: Project) {
  const cases = testCases.list(p.id).filter((c) => c.type === 'api' && !['obsolete', 'rejected'].includes(c.status));
  const col = postmanCollection(p, cases);
  if (!col.item.length) throw new Error('This project has no API test cases with request steps to build a collection from');
  return JSON.stringify(col, null, 2);
}
const finishListeners = new Set<(x: CollectionRun) => void>();
const TERMINAL = new Set(['passed', 'failed', 'error', 'aborted']);
function save(id: string, fn: (r: CollectionRun) => void) {
  let out!: CollectionRun;
  let was = '';
  runStore.update((d) => { const r = d.runs.find((x) => x.id === id); if (r) { was = r.status; fn(r); out = r; } });
  if (out) broadcast(out);
  if (out && !TERMINAL.has(was) && TERMINAL.has(out.status)) for (const l of finishListeners) { try { l(out); } catch (e) { console.warn(`[collections] ${(e as Error).message}`); } }
  return out;
}

export const collections = {
  /** Called once when a run reaches a terminal state. */
  onFinish(fn: (x: CollectionRun) => void) { finishListeners.add(fn); return () => finishListeners.delete(fn); },
  list(pid: string) {
    const runs = runStore.get().runs.filter((r) => r.projectId === pid);
    return colStore.get().collections.filter((c) => c.projectId === pid).map((c) => {
      const last = runs.find((r) => r.collectionId === c.id);
      return { ...c, last: last ? summary(last) : undefined };
    });
  },
  get(pid: string, id: string) {
    const c = colStore.get().collections.find((x) => x.projectId === pid && x.id === id);
    if (!c) throw new Error('Collection not found');
    return c;
  },
  content(pid: string, id: string) {
    const c = this.get(pid, id);
    return { file: c.file, content: fs.existsSync(fileOf(c)) ? fs.readFileSync(fileOf(c), 'utf8') : '' };
  },

  /** `content` uploads a collection; without it the collection is generated from the project's API cases. */
  create(p: Project, input: Record<string, any>, actor: string) {
    const source: ApiCollection['source'] = typeof input.content === 'string' && input.content.trim() ? 'upload' : 'generated';
    const text = source === 'upload' ? String(input.content) : generated(p);
    const info = checkCollection(text);
    const name = String(input.name ?? '').trim().slice(0, 120) || info.name;
    const envId = String(input.envId ?? '');
    if (envId && !environments.get(envId)) throw new Error(`Environment "${envId}" not found`);
    fs.mkdirSync(dirOf(p.id), { recursive: true });
    const taken = new Set(colStore.get().collections.filter((c) => c.projectId === p.id).map((c) => c.file));
    const base = slug(name).slice(0, 50) || 'collection';
    let file = `${base}.postman_collection.json`, n = 2;
    while (taken.has(file) || fs.existsSync(path.join(dirOf(p.id), file))) file = `${base}-${n++}.postman_collection.json`;
    const c: ApiCollection = {
      id: 'col_' + randomBytes(4).toString('hex'), projectId: p.id, name, file, source, requests: info.requests, envId,
      variables: cleanVars(input.variables), createdBy: actor, createdAt: Date.now(), updatedAt: Date.now(),
    };
    fs.writeFileSync(fileOf(c), text);
    colStore.update((d) => { d.collections.push(c); });
    return c;
  },

  update(p: Project, id: string, input: Record<string, any>) {
    this.get(p.id, id);
    if (input.envId && !environments.get(String(input.envId))) throw new Error(`Environment "${input.envId}" not found`);
    const info = typeof input.content === 'string' ? checkCollection(input.content) : undefined;
    let out!: ApiCollection;
    colStore.update((d) => {
      const c = d.collections.find((x) => x.id === id)!;
      if (input.name !== undefined) { const n = String(input.name).trim().slice(0, 120); if (!n) throw new Error('name is required'); c.name = n; }
      if (input.envId !== undefined) c.envId = String(input.envId);
      if (input.variables !== undefined) c.variables = cleanVars(input.variables);
      if (info) { fs.writeFileSync(fileOf(c), input.content); c.requests = info.requests; c.source = 'upload'; }
      c.updatedAt = Date.now();
      out = { ...c };
    });
    return out;
  },

  remove(pid: string, id: string) {
    const c = this.get(pid, id);
    if (queue.current && runStore.get().runs.find((r) => r.id === queue.current!.id)?.collectionId === id) throw new Error('The collection is running; abort it first');
    fs.rmSync(fileOf(c), { force: true });
    colStore.update((d) => { d.collections = d.collections.filter((x) => x.id !== id); });
  },

  runs(pid: string, collectionId?: string, limit = 50) {
    return runStore.get().runs.filter((r) => r.projectId === pid && (!collectionId || r.collectionId === collectionId)).slice(0, limit).map(summary);
  },
  run(pid: string, id: string) {
    const r = runStore.get().runs.find((x) => x.projectId === pid && x.id === id);
    if (!r) throw new Error('Collection run not found');
    return r;
  },

  start(p: Project, id: string, actor: string, opts: { envId?: string; trigger?: string } = {}) {
    const c = this.get(p.id, id);
    const envId = opts.envId ?? c.envId;
    const env = envId ? environments.get(envId) : undefined;
    if (envId && !env) throw new Error(`Environment "${envId}" not found`);
    const target = env?.baseURL ?? p.baseUrl;
    if (!target) throw new Error('No target URL: set the project base URL or pick an environment');
    const r: CollectionRun = {
      id: 'cr_' + randomBytes(5).toString('hex'), projectId: p.id, collectionId: c.id, name: c.name, status: 'queued',
      target: target.replace(/\/+$/, ''), envId, actor, trigger: opts.trigger ?? 'Manual', createdAt: Date.now(),
    };
    runStore.update((d) => { d.runs.unshift(r); d.runs.length = Math.min(d.runs.length, MAX_RUNS); });
    broadcast(r);
    queue.push(r.id, () => execute(r.id).catch((e) => { save(r.id, (x) => { x.status = 'error'; x.error = (e as Error).message; x.verdict = 'Run errored'; x.finishedAt = Date.now(); }); }));
    return summary(r);
  },

  abort(pid: string, id: string) {
    const r = this.run(pid, id);
    if (r.status === 'queued' && queue.drop(id)) save(id, (x) => { x.status = 'aborted'; x.verdict = 'Aborted before it started'; x.finishedAt = Date.now(); });
    else if (!(r.status === 'running' && queue.abort(id))) throw new Error('The run is not active');
  },

  async fileRequest(p: Project, runId: string, index: number, actor: string, fileTo?: string) {
    const r = this.run(p.id, runId);
    const req = r.requests?.[index];
    if (!req) throw new Error('Request not found in this run');
    if (!req.failed) throw new Error('This request passed');
    if (req.defectId) return { defect: defects.get(p.id, req.defectId), existing: true };
    const first = req.error ?? req.assertions.find((a) => !a.ok)?.name ?? 'failed';
    const d = await defects.create(p, {
      title: `${req.method} ${req.name}: ${first}`.slice(0, 200), description: requestMarkdown(req, r.name, r.target, r.id), severity: 'major',
      environment: r.envId || 'project URL', source: { kind: 'api', collectionRunId: r.id }, ...(fileTo ? { fileTo } : {}),
    }, actor);
    save(runId, (x) => { const q = x.requests?.[index]; if (q) q.defectId = d.id; });
    return { defect: d, existing: false };
  },
};

function newmanCli() {
  return require.resolve('newman/bin/newman.js');
}

async function execute(id: string) {
  const r = runStore.get().runs.find((x) => x.id === id)!;
  const p = projects.list().find((x) => x.id === r.projectId);
  if (!p) throw new Error('Project no longer exists');
  const c = collections.get(r.projectId, r.collectionId);
  if (c.source === 'generated') {
    const text = generated(p);
    fs.writeFileSync(fileOf(c), text);
    colStore.update((d) => { const x = d.collections.find((y) => y.id === c.id); if (x) x.requests = checkCollection(text).requests; });
  }
  const colFile = fileOf(c);
  if (!fs.existsSync(colFile)) throw new Error(`Collection file ${c.file} is missing`);
  const dir = path.join(RUNS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  // Only the secrets the collection refers to are written, to a file deleted when the run ends.
  const used = variablesUsed(fs.readFileSync(colFile, 'utf8'));
  const values = [
    { key: 'baseUrl', value: r.target },
    ...Object.entries(c.variables).map(([key, value]) => ({ key, value })),
    ...Object.entries(secrets.asEnv()).filter(([k]) => used.has(k) && !(k in c.variables)).map(([key, value]) => ({ key, value, type: 'secret' })),
  ];
  const envFile = path.join(dir, 'environment.json');
  const report = path.join(dir, 'newman.json');
  fs.writeFileSync(envFile, JSON.stringify({ name: 'TestForge', values }), { mode: 0o600 });
  save(id, (x) => { x.status = 'running'; x.startedAt = Date.now(); });
  let code: number | null, log: string[];
  try {
    ({ code, log } = await runTool({
      file: process.execPath,
      args: [newmanCli(), 'run', colFile, '-e', envFile, '--reporters', 'cli,json', '--reporter-json-export', report, '--color', 'off', '--disable-unicode', '--timeout-request', '30000', '--timeout', String(30 * 60_000)],
      cwd: path.dirname(colFile), env: { ...process.env, NO_COLOR: '1' }, limitMs: 35 * 60_000,
      onChild: (ch) => { if (queue.current) queue.current.child = ch; },
    }));
  } finally {
    fs.rmSync(envFile, { force: true });
  }
  const aborted = queue.current?.aborted;
  let result: NewmanResult | undefined;
  if (fs.existsSync(report)) {
    try { result = parseNewmanReport(JSON.parse(fs.readFileSync(report, 'utf8'))); } catch { /* reported below */ }
    fs.rmSync(report, { force: true }); // it echoes the environment, secrets included
  }
  // Newman's CLI output can echo variable values; drop lines that contain a secret.
  const secretValues = values.filter((v) => (v as { type?: string }).type === 'secret' && v.value.length >= 4).map((v) => v.value);
  save(id, (x) => {
    x.finishedAt = Date.now();
    x.log = log.filter((l) => !secretValues.some((s) => l.includes(s)));
    if (aborted) { x.status = 'aborted'; x.verdict = 'Aborted'; return; }
    if (!result) { x.status = 'error'; x.error = `Newman exited with code ${code} without a report; see the log`; x.verdict = 'No results'; return; }
    x.stats = result.stats; x.requests = result.requests;
    const failed = result.requests.filter((q) => q.failed).length;
    x.status = failed || result.stats.failedAssertions ? 'failed' : 'passed';
    x.verdict = `${failed ? 'Failed' : 'Passed'} · ${result.stats.requests} requests · ${result.stats.assertions - result.stats.failedAssertions}/${result.stats.assertions} assertions passed${failed ? ` · ${failed} request(s) failed` : ''}`;
  });
}
