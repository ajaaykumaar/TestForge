/**
 * QA agents: saved bundles of preselected checks that run a full QA pass without anyone at the
 * keyboard. Each execution is a deterministic pipeline (no LLM):
 *
 *   preflight → fresh auth → suites → triage failures → quality gates → notify
 *
 * Agents run on demand (UI, API, MCP) or on their own cron schedule.
 */
import { randomBytes } from 'node:crypto';
import { Cron } from 'croner';
import { config } from '../config';
import { CHECK_ORDER, evaluateGates, normaliseAgent, PIPELINE_CHECKS, TEMPLATES, type AgentSpec, type PipelineCheck } from '../lib/agent-rules';
import { hub } from '../lib/hub';
import { JsonStore } from '../lib/json-store';
import { post, slackEscape, validWebhook } from './notify';
import { runs, type RunRec, type RunRequest } from './runs';
import { environments, secrets } from './settings';

export interface QaAgent extends AgentSpec {
  id: string;
  createdBy: string; createdAt: number;
  updatedBy: string; updatedAt: number;
}
export type StepStatus = 'pending' | 'running' | 'passed' | 'failed' | 'skipped';
export interface StepResult { check: PipelineCheck | 'suites'; label: string; status: StepStatus; detail?: string; runId?: string; startedAt?: number; finishedAt?: number }
export type ExecStatus = 'running' | 'passed' | 'failed' | 'error' | 'aborted';
export interface AgentExecution {
  id: string; agentId: string; agentName: string; trigger: string; actor: string;
  status: ExecStatus; startedAt: number; finishedAt?: number;
  steps: StepResult[]; runId?: string; verdict?: string;
}

const MAX_EXECUTIONS = 300;
const TRIAGE_CAP = 50;
const STEP_LABEL: Record<StepResult['check'], string> = {
  preflight: 'Preflight', freshAuth: 'Fresh auth', suites: 'Test suites', triage: 'Triage failures', gates: 'Quality gates', notify: 'Notify',
};

const agentStore = new JsonStore<{ agents: QaAgent[] }>('agents.json', () => ({ agents: [] }));
const execStore = new JsonStore<{ executions: AgentExecution[] }>('agent-executions.json', () => ({ executions: [] }));
// Executions cut short by a restart.
execStore.update((d) => {
  for (const e of d.executions) if (e.status === 'running') { e.status = 'error'; e.verdict = 'Interrupted by a control-plane restart'; e.finishedAt ??= Date.now(); }
});

const jobs = new Map<string, Cron>();
const active = new Map<string, { execId: string; runId?: string; aborted: boolean }>();

function waitForRun(runId: string): Promise<RunRec> {
  return new Promise((resolve) => {
    const r = runs.get(runId);
    if (r && !['queued', 'running'].includes(r.status)) return resolve(r);
    const off = runs.onFinish((run) => { if (run.id === runId) { off(); resolve(run); } });
  });
}

const normalisedFile = (f: string) => (f.startsWith('tests/') ? f : `tests/${f}`);

class AgentService {
  constructor() {
    this.syncSchedules();
  }

  list() {
    return agentStore.get().agents.map((a) => this.view(a));
  }

  get(id: string) {
    const a = agentStore.get().agents.find((x) => x.id === id);
    if (!a) throw new Error('Agent not found');
    return a;
  }

  view(a: QaAgent) {
    const last = execStore.get().executions.find((e) => e.agentId === a.id);
    const next = jobs.get(a.id)?.nextRun();
    return { ...a, running: active.has(a.id), nextRunAt: next ? next.getTime() : null, lastExecution: last ? summary(last) : null };
  }

  catalogue() {
    return {
      suites: ['smoke', 'sanity', 'e2e', 'regression', 'api', 'visual', 'a11y', 'perf', 'crossbrowser', 'security'],
      browsers: ['chromium', 'firefox', 'webkit', 'mobile-chrome', 'mobile-safari'],
      checks: CHECK_ORDER.map((id) => ({ id, label: STEP_LABEL[id], description: PIPELINE_CHECKS[id] })),
      templates: TEMPLATES,
    };
  }

  create(input: Record<string, any>, actor: string) {
    const spec = normaliseAgent(input, { envExists: (id) => !!environments.raw(id), maxWorkers: config.maxWorkers });
    if (agentStore.get().agents.some((a) => a.name.toLowerCase() === spec.name.toLowerCase())) throw new Error(`An agent named "${spec.name}" already exists`);
    const now = Date.now();
    const agent: QaAgent = { ...spec, id: 'agt_' + randomBytes(4).toString('hex'), createdBy: actor, createdAt: now, updatedBy: actor, updatedAt: now };
    agentStore.update((d) => { d.agents.push(agent); });
    this.syncSchedules();
    this.broadcast();
    return this.view(agent);
  }

  update(id: string, input: Record<string, any>, actor: string) {
    const cur = this.get(id);
    const spec = normaliseAgent(input, { envExists: (e) => !!environments.raw(e), maxWorkers: config.maxWorkers, base: cur });
    if (agentStore.get().agents.some((a) => a.id !== id && a.name.toLowerCase() === spec.name.toLowerCase())) throw new Error(`An agent named "${spec.name}" already exists`);
    const next: QaAgent = { ...cur, ...spec, id, updatedBy: actor, updatedAt: Date.now() };
    agentStore.update((d) => { d.agents = d.agents.map((a) => (a.id === id ? next : a)); });
    this.syncSchedules();
    this.broadcast();
    return this.view(next);
  }

  remove(id: string) {
    this.get(id);
    if (active.has(id)) throw new Error('Agent is running; abort it first');
    agentStore.update((d) => { d.agents = d.agents.filter((a) => a.id !== id); });
    this.syncSchedules();
    this.broadcast();
  }

  executions(agentId?: string, limit = 50) {
    return execStore.get().executions.filter((e) => !agentId || e.agentId === agentId).slice(0, limit);
  }

  execution(id: string) {
    const e = execStore.get().executions.find((x) => x.id === id);
    if (!e) throw new Error('Execution not found');
    return e;
  }

  /** Starts the pipeline and returns the execution immediately; progress is pushed over WebSocket. */
  run(id: string, actor: string, trigger = 'Manual') {
    const agent = this.get(id);
    if (active.has(id)) throw new Error(`Agent "${agent.name}" is already running`);
    const steps: StepResult[] = [];
    const want = new Set(agent.checks);
    for (const c of CHECK_ORDER) {
      if (c === 'triage') steps.push({ check: 'suites', label: STEP_LABEL.suites, status: 'pending' });
      if (want.has(c)) steps.push({ check: c, label: STEP_LABEL[c], status: 'pending' });
    }
    if (!steps.some((s) => s.check === 'suites')) steps.push({ check: 'suites', label: STEP_LABEL.suites, status: 'pending' });
    const exec: AgentExecution = {
      id: 'agx_' + randomBytes(4).toString('hex'), agentId: id, agentName: agent.name, trigger, actor,
      status: 'running', startedAt: Date.now(), steps,
    };
    execStore.update((d) => { d.executions.unshift(exec); d.executions.length = Math.min(d.executions.length, MAX_EXECUTIONS); });
    active.set(id, { execId: exec.id, aborted: false });
    this.broadcast(exec);
    void this.pipeline(agent, exec).catch((e) => {
      exec.status = 'error';
      exec.verdict = (e as Error).message;
    }).finally(() => {
      const aborted = active.get(id)?.aborted || exec.verdict === 'Aborted';
      if (aborted && exec.status !== 'error') { exec.status = 'aborted'; exec.verdict ??= 'Aborted'; }
      else if (exec.status === 'running') { exec.status = 'error'; exec.verdict ??= 'Pipeline ended without a verdict'; }
      for (const s of exec.steps) if (s.status === 'pending' || s.status === 'running') s.status = 'skipped';
      exec.finishedAt = Date.now();
      active.delete(id);
      this.save(exec);
    });
    return exec;
  }

  abort(id: string) {
    const a = active.get(id);
    if (!a) throw new Error('Agent is not running');
    a.aborted = true;
    if (a.runId) { try { runs.abort(a.runId); } catch { /* already finished */ } }
    return this.execution(a.execId);
  }

  // ── pipeline ──────────────────────────────────────────────────────
  private async pipeline(agent: QaAgent, exec: AgentExecution) {
    const ctl = active.get(agent.id)!;
    const env = environments.get(agent.envId);
    if (!env) throw new Error(`Environment "${agent.envId}" no longer exists`);
    const step = (c: StepResult['check']) => exec.steps.find((s) => s.check === c);
    const begin = (s: StepResult | undefined) => { if (s) { s.status = 'running'; s.startedAt = Date.now(); this.save(exec); } return s; };
    const end = (s: StepResult | undefined, status: StepStatus, detail?: string) => { if (s) { s.status = status; s.detail = detail; s.finishedAt = Date.now(); this.save(exec); } };
    const startRun = async (s: StepResult, req: RunRequest) => {
      const run = runs.start({ ...req, envId: agent.envId, actor: exec.actor, agentId: agent.id, trigger: `Agent · ${exec.trigger}` });
      s.runId = run.id;
      ctl.runId = run.id;
      this.save(exec);
      const done = await waitForRun(run.id);
      ctl.runId = undefined;
      return done;
    };
    let ok = true;

    // 1. Preflight
    const pre = begin(step('preflight'));
    if (pre) {
      const t0 = Date.now();
      try {
        const r = await fetch(env.baseURL, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
        if (r.status >= 500) { end(pre, 'failed', `${env.baseURL} answered ${r.status}`); ok = false; }
        else end(pre, 'passed', `${env.baseURL} answered ${r.status} in ${Date.now() - t0} ms`);
      } catch (e) {
        end(pre, 'failed', `${env.baseURL} unreachable: ${(e as Error).message}`);
        ok = false;
      }
      if (!ok) { exec.verdict = 'Environment unreachable; suites not started'; return this.finishWithNotify(agent, exec, false); }
    }

    // 2. Fresh auth (setup project only)
    const auth = begin(step('freshAuth'));
    if (auth && !ctl.aborted) {
      const r = await startRun(auth, { projects: ['setup'], forceAuth: true, workers: 2, retries: 0, label: `${agent.name} · auth` });
      if (r.status === 'passed' || r.status === 'flaky') end(auth, 'passed', 'Signed-in sessions re-created');
      else { end(auth, 'failed', `Auth setup ${r.status}`); exec.verdict = 'Could not sign in; suites not started'; return this.finishWithNotify(agent, exec, false); }
    }

    // 3. Suites
    const suites = begin(step('suites'))!;
    if (ctl.aborted) return;
    const run = await startRun(suites, {
      types: agent.suites, browsers: agent.browsers, workers: agent.workers, retries: agent.retries,
      grep: agent.scope.grep, files: agent.scope.files?.map(normalisedFile), label: `Agent · ${agent.name}`,
    });
    exec.runId = run.id;
    const c = run.counts;
    const counts = `${c.passed} passed · ${c.failed} failed · ${c.flaky} flaky · ${c.skipped} skipped`;
    if (run.status === 'aborted' || ctl.aborted) { end(suites, 'failed', `Aborted · ${counts}`); exec.verdict = 'Aborted'; return; }
    if (run.status === 'error') { end(suites, 'failed', run.error || 'Playwright could not start (see run log)'); exec.verdict = 'Suite run errored'; return this.finishWithNotify(agent, exec, false, run); }
    if (run.total === 0) { end(suites, 'failed', 'No tests matched the selected suites and scope'); exec.verdict = 'Nothing to test'; return this.finishWithNotify(agent, exec, false, run); }
    end(suites, run.status === 'passed' || run.status === 'flaky' ? 'passed' : 'failed', counts);

    // 4. Triage: re-run failures once, isolated, without retries
    let triage: { confirmedFailures: number; recovered: number } | undefined;
    const tri = begin(step('triage'));
    if (tri) {
      const failed = Object.values(run.tests).filter((t) => t.state === 'done' && t.outcome !== 'flaky' && t.outcome !== 'skipped' && t.status !== 'skipped' && t.status !== 'passed');
      if (!failed.length) end(tri, 'skipped', 'No failures to triage');
      else if (ctl.aborted) end(tri, 'skipped', 'Aborted');
      else {
        const pickd = failed.slice(0, TRIAGE_CAP);
        const r = await startRun(tri, {
          files: [...new Set(pickd.map((t) => `${normalisedFile(t.file)}:${t.line}`))],
          projects: [...new Set(pickd.map((t) => t.project))], workers: Math.min(agent.workers, 4), retries: 0,
          label: `${agent.name} · triage`,
        });
        const key = (t: { file: string; line: number; project: string; title: string }) => `${normalisedFile(t.file)}:${t.line}|${t.project}|${t.title}`;
        const passedNow = new Set(Object.values(r.tests).filter((t) => t.status === 'passed').map(key));
        const recovered = pickd.filter((t) => passedNow.has(key(t))).length;
        const confirmed = failed.length - recovered;
        triage = { confirmedFailures: confirmed, recovered };
        end(tri, confirmed ? 'failed' : 'passed', `${confirmed} confirmed failure(s), ${recovered} passed on re-run (flaky)${failed.length > TRIAGE_CAP ? `; first ${TRIAGE_CAP} re-run` : ''}`);
      }
    }

    // 5. Quality gates
    const gate = begin(step('gates'));
    if (gate) {
      const results = evaluateGates({ counts: run.counts, durationMs: run.durationMs ?? 0 }, agent.gates, triage);
      ok = results.every((g) => g.ok);
      end(gate, ok ? 'passed' : 'failed', results.map((g) => `${g.ok ? '✓' : '✗'} ${g.text}`).join(' · '));
    } else {
      ok = triage ? triage.confirmedFailures === 0 : run.status === 'passed' || run.status === 'flaky';
    }
    exec.verdict = ok ? `Passed · ${counts}` : `Failed · ${counts}`;
    return this.finishWithNotify(agent, exec, ok, run);
  }

  private async finishWithNotify(agent: QaAgent, exec: AgentExecution, ok: boolean, run?: RunRec) {
    exec.status = ok ? 'passed' : 'failed';
    const n = exec.steps.find((s) => s.check === 'notify');
    if (!n) return;
    n.status = 'running';
    n.startedAt = Date.now();
    const url = secrets.value('SLACK_WEBHOOK_URL');
    if (!url) { n.status = 'skipped'; n.detail = 'No SLACK_WEBHOOK_URL secret'; }
    else if (!validWebhook(url)) { n.status = 'failed'; n.detail = 'SLACK_WEBHOOK_URL must be an https://hooks.slack.com/… URL'; }
    else {
      const link = config.publicUrl && run ? ` · <${config.publicUrl.replace(/\/+$/, '')}/test-results-analysis/TestResultsAnalysis.html?run=${run.id}|report>` : '';
      const lines = exec.steps.filter((s) => s.check !== 'notify').map((s) => `${s.status === 'passed' ? '✅' : s.status === 'failed' ? '❌' : '⏭️'} *${s.label}* ${slackEscape(s.detail ?? '')}`);
      const text = `${ok ? '✅' : '❌'} QA agent *${slackEscape(agent.name)}* ${ok ? 'passed' : 'failed'} on ${slackEscape(environments.get(agent.envId)?.name ?? agent.envId)}${link}\n${lines.join('\n')}`;
      const r = await post(url, { text, unfurl_links: false });
      n.status = r.sent ? 'passed' : 'failed';
      n.detail = r.sent ? 'Verdict posted to Slack' : r.error;
    }
    n.finishedAt = Date.now();
    this.save(exec);
  }

  // ── schedules ─────────────────────────────────────────────────────
  syncSchedules() {
    for (const j of jobs.values()) j.stop();
    jobs.clear();
    for (const a of agentStore.get().agents) {
      if (!a.enabled || !a.schedule.enabled || !a.schedule.cron) continue;
      try {
        jobs.set(a.id, new Cron(a.schedule.cron, { timezone: a.schedule.timezone || 'UTC', protect: true }, () => {
          if (active.has(a.id)) { console.warn(`[agents] ${a.name}: previous execution still running; skipped this tick`); return; }
          try { this.run(a.id, 'scheduler', `Schedule ${a.schedule.cron} ${a.schedule.timezone}`); }
          catch (e) { console.error(`[agents] ${a.name} failed to start:`, (e as Error).message); }
        }));
      } catch (e) {
        console.error(`[agents] ${a.name}: bad schedule ${a.schedule.cron}: ${(e as Error).message}`);
      }
    }
  }

  private save(exec: AgentExecution) {
    execStore.update(() => { /* exec is the stored object; flush */ });
    this.broadcast(exec);
  }

  private broadcast(exec?: AgentExecution) {
    hub.global({ type: 'agent:update', ...(exec ? { execution: exec } : {}) });
  }
}

function summary(e: AgentExecution) {
  return { id: e.id, status: e.status, startedAt: e.startedAt, finishedAt: e.finishedAt, trigger: e.trigger, actor: e.actor, runId: e.runId, verdict: e.verdict };
}

export const agents = new AgentService();
