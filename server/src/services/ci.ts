/**
 * CI / CD integration: a pipeline (GitHub Actions, GitLab CI, Jenkins, Azure DevOps…) asks TestForge to run a
 * project's agent or a selection of its cases for a commit, polls the verdict and downloads JUnit XML.
 * For GitHub, TestForge also sets a commit status (pending → success / failure) and can comment on the PR.
 */
import { randomBytes } from 'node:crypto';
import { config } from '../config';
import { JsonStore } from '../lib/json-store';
import { runs, runProject, type RunRec } from './runs';
import { agents, type AgentExecution } from './agents';
import { projects, type Project } from './projects';
import { githubSettings } from './github';

export interface CiContext {
  provider: 'github' | 'gitlab' | 'jenkins' | 'azure' | 'other';
  repo?: string; sha?: string; ref?: string; pr?: number; buildUrl?: string;
  /** Set the GitHub commit status / comment on the PR (default true when repo + sha are given). */
  reportStatus?: boolean; comment?: boolean;
}
export interface CiJob {
  id: string; projectId: string; kind: 'run' | 'agent'; runId?: string; execId?: string; agentId?: string;
  ctx: CiContext; actor: string; createdAt: number; finishedAt?: number; reported?: string;
}
export type CiState = 'pending' | 'success' | 'failure' | 'error';

const MAX_JOBS = 500;
const store = new JsonStore<{ jobs: CiJob[] }>('ci-jobs.json', () => ({ jobs: [] }));
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const SHA_RE = /^[0-9a-f]{7,40}$/i;

/** Validates the CI context sent by a pipeline: only well-formed values are kept. */
export function cleanContext(v: unknown): CiContext {
  const c = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const provider = (['github', 'gitlab', 'jenkins', 'azure'] as const).find((p) => p === c.provider) ?? 'other';
  const out: CiContext = { provider };
  if (typeof c.repo === 'string' && REPO_RE.test(c.repo)) out.repo = c.repo;
  if (typeof c.sha === 'string' && SHA_RE.test(c.sha)) out.sha = c.sha.toLowerCase();
  if (typeof c.ref === 'string' && c.ref.length <= 200 && /^[\w./-]+$/.test(c.ref)) out.ref = c.ref;
  const pr = Number(c.pr);
  if (Number.isInteger(pr) && pr > 0) out.pr = pr;
  if (typeof c.buildUrl === 'string' && /^https?:\/\/[^\s]{1,500}$/.test(c.buildUrl)) out.buildUrl = c.buildUrl;
  if (c.reportStatus !== undefined) out.reportStatus = c.reportStatus === true || c.reportStatus === 'true';
  if (c.comment !== undefined) out.comment = c.comment === true || c.comment === 'true';
  return out;
}

export function triggerLabel(ctx: CiContext) {
  const where = ctx.pr ? `PR #${ctx.pr}` : ctx.ref ? ctx.ref.replace(/^refs\/heads\//, '') : ctx.sha ? ctx.sha.slice(0, 7) : 'pipeline';
  return `CI · ${ctx.provider === 'other' ? 'pipeline' : ctx.provider} · ${where}`.slice(0, 60);
}

/** Final state of a run or agent execution, in commit-status terms. */
export function stateOf(status: string): CiState {
  if (['queued', 'running'].includes(status)) return 'pending';
  if (status === 'passed' || status === 'flaky') return 'success';
  if (status === 'failed') return 'failure';
  return 'error';
}

function viewOf(job: CiJob) {
  const p = projects.list().find((x) => x.id === job.projectId);
  const base = config.publicUrl?.replace(/\/+$/, '');
  if (job.kind === 'agent') {
    let e: AgentExecution | undefined;
    try { e = agents.execution(job.execId!); } catch { /* pruned */ }
    const run = e?.runId ? runs.get(e.runId) : undefined;
    const state = e ? stateOf(e.status === 'running' ? 'running' : e.status) : 'error';
    return {
      id: job.id, kind: job.kind, project: p?.name ?? job.projectId, state, done: state !== 'pending', status: e?.status ?? 'unknown',
      summary: e?.verdict ?? (e ? 'Running' : 'Execution no longer available'), runId: e?.runId, executionId: job.execId,
      counts: run?.counts, steps: e?.steps.map((s) => ({ label: s.label, status: s.status, detail: s.detail })),
      url: base ? `${base}/#/agents?id=${job.agentId}` : undefined, ctx: job.ctx, createdAt: job.createdAt, finishedAt: job.finishedAt,
    };
  }
  const run = runs.get(job.runId!);
  const state = run ? stateOf(run.status) : 'error';
  return {
    id: job.id, kind: job.kind, project: p?.name ?? job.projectId, state, done: state !== 'pending', status: run?.status ?? 'unknown',
    summary: run ? summaryLine(run) : 'Run no longer available', runId: job.runId, counts: run?.counts,
    url: base ? `${base}/#/runs/${job.runId}` : undefined, ctx: job.ctx, createdAt: job.createdAt, finishedAt: job.finishedAt,
  };
}
const summaryLine = (r: RunRec) => `${r.status} · ${r.counts.passed} passed, ${r.counts.failed} failed, ${r.counts.flaky} flaky, ${r.counts.skipped} skipped`;

export const ci = {
  list(projectId: string, limit = 30) {
    return store.get().jobs.filter((j) => j.projectId === projectId).slice(0, limit).map(viewOf);
  },
  get(projectId: string, id: string) {
    const j = store.get().jobs.find((x) => x.id === id && x.projectId === projectId);
    if (!j) throw new Error('CI job not found');
    return { job: j, view: viewOf(j) };
  },
  record(job: Omit<CiJob, 'id' | 'createdAt'>) {
    const j: CiJob = { ...job, id: 'ci_' + randomBytes(5).toString('hex'), createdAt: Date.now() };
    store.update((d) => { d.jobs.unshift(j); d.jobs.length = Math.min(d.jobs.length, MAX_JOBS); });
    void report(j).catch((e) => console.warn('[ci] status:', (e as Error).message));
    return viewOf(j);
  },
};

// ── GitHub commit status + PR comment ───────────────────────────────
async function gh(method: string, route: string, body: unknown) {
  const token = githubSettings().token;
  if (!token) return;
  const res = await fetch(`${config.github.apiUrl}${route}`, {
    method, body: JSON.stringify(body),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'testforge-qa', 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${route} → ${res.status}`);
}

async function report(job: CiJob) {
  const c = job.ctx;
  if (c.provider !== 'github' || !c.repo || !c.sha || c.reportStatus === false) return;
  const v = viewOf(job);
  if (job.reported === v.state) return;
  const p = projects.list().find((x) => x.id === job.projectId);
  await gh('POST', `/repos/${c.repo}/statuses/${c.sha}`, {
    state: v.state, context: `TestForge / ${p?.name ?? job.projectId}`.slice(0, 100),
    description: (v.state === 'pending' ? 'Tests running…' : v.summary).slice(0, 140),
    ...(v.url ? { target_url: v.url } : {}),
  });
  store.update((d) => { const x = d.jobs.find((y) => y.id === job.id); if (x) { x.reported = v.state; if (v.done) x.finishedAt = Date.now(); } });
  if (v.done && c.pr && c.comment !== false) {
    const icon = v.state === 'success' ? '✅' : v.state === 'failure' ? '❌' : '⚠️';
    const lines = [`${icon} **TestForge · ${p?.name ?? job.projectId}**: ${v.summary}`];
    if ('steps' in v && v.steps) lines.push('', ...v.steps.map((s) => `- ${s.status === 'passed' ? '✓' : s.status === 'failed' ? '✗' : '·'} ${s.label}${s.detail ? `: ${s.detail}` : ''}`));
    if (v.url) lines.push('', `[Open in TestForge](${v.url})`);
    await gh('POST', `/repos/${c.repo}/issues/${c.pr}/comments`, { body: lines.join('\n') });
  }
}

const finished = (pick: (j: CiJob) => boolean) => {
  const j = store.get().jobs.find(pick);
  if (j) void report(j).catch((e) => console.warn('[ci] status:', (e as Error).message));
};
runs.onFinish((r) => finished((j) => j.kind === 'run' && j.runId === r.id));
agents.onFinish((e) => finished((j) => j.kind === 'agent' && j.execId === e.id));

// ── JUnit XML (Jenkins, GitLab, Azure DevOps test tabs) ─────────────
const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
export function junitXml(run: RunRec, p?: Project) {
  const suites = new Map<string, RunRec['tests'][string][]>();
  for (const t of Object.values(run.tests)) {
    const key = `${t.project} › ${t.titlePath.slice(0, -1).filter(Boolean).join(' › ') || t.file}`;
    (suites.get(key) ?? suites.set(key, []).get(key)!).push(t);
  }
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', `<testsuites name="${esc(`TestForge ${p?.name ?? runProject(run)} ${run.id}`)}" tests="${run.total}" failures="${run.counts.failed}" time="${((run.durationMs ?? 0) / 1000).toFixed(3)}">`];
  for (const [name, ts] of suites) {
    const failed = ts.filter((t) => t.status !== 'passed' && t.status !== 'skipped' && t.outcome !== 'flaky' && t.outcome !== 'skipped').length;
    const skipped = ts.filter((t) => t.status === 'skipped' || t.outcome === 'skipped').length;
    out.push(`  <testsuite name="${esc(name)}" tests="${ts.length}" failures="${failed}" skipped="${skipped}" time="${(ts.reduce((m, t) => m + (t.duration ?? 0), 0) / 1000).toFixed(3)}">`);
    for (const t of ts) {
      const last = t.attempts[t.attempts.length - 1];
      const tcId = t.tags.find((x) => /-TC-\d+$/i.test(x))?.replace(/^@/, '');
      out.push(`    <testcase classname="${esc(name)}" name="${esc((tcId ? `${tcId} ` : '') + t.title)}" file="${esc(t.file)}" time="${((t.duration ?? 0) / 1000).toFixed(3)}">`);
      if (t.status === 'skipped' || t.outcome === 'skipped') out.push('      <skipped/>');
      else if (t.status !== 'passed' && t.outcome !== 'flaky') {
        const err = last?.errors[0];
        out.push(`      <failure message="${esc((err?.message ?? t.status ?? 'failed').split('\n')[0].slice(0, 300))}">${esc([err?.message, err?.snippet].filter(Boolean).join('\n\n').slice(0, 8000))}</failure>`);
      }
      if (t.outcome === 'flaky') out.push('      <system-out>Flaky: passed on retry</system-out>');
      out.push('    </testcase>');
    }
    out.push('  </testsuite>');
  }
  out.push('</testsuites>');
  return out.join('\n') + '\n';
}
