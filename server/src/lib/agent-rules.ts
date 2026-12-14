/**
 * Pure rules for QA agents: the check catalogue, templates, input validation and quality-gate
 * evaluation. No I/O here, so it is unit-testable without a data directory.
 */
import { Cron } from 'croner';

export const SUITES = ['smoke', 'sanity', 'e2e', 'regression', 'api', 'visual', 'a11y', 'perf', 'crossbrowser', 'security', 'integration', 'health'] as const;
export const BROWSERS = ['chromium', 'firefox', 'webkit', 'mobile-chrome', 'mobile-safari', 'chrome', 'edge'] as const;

/** Pipeline checks an agent can run around the test suites, in execution order. */
export const PIPELINE_CHECKS = {
  preflight: 'Probe the environment is reachable before testing',
  freshAuth: 'Re-create signed-in sessions (storageState) before the suites',
  triage: 'Re-run failed tests once in isolation to separate flaky from real failures',
  perf: 'Run the selected performance tests (k6 / JMeter); a crossed threshold fails the agent',
  gates: 'Evaluate quality gates (pass rate, failures, flaky, duration)',
  notify: 'Post the verdict to Slack (secret SLACK_WEBHOOK_URL)',
} as const;
export type PipelineCheck = keyof typeof PIPELINE_CHECKS;
export const CHECK_ORDER = Object.keys(PIPELINE_CHECKS) as PipelineCheck[];

export interface Gates {
  /** Minimum % of executed (non-skipped) tests that pass, flaky counted as passing. */
  minPassRate: number;
  /** Maximum failed tests (after triage, when triage ran). */
  maxFailures: number;
  maxFlaky: number;
  /** Maximum suite wall time in minutes; 0 = no limit. */
  maxDurationMin: number;
}
export interface AgentSchedule { enabled: boolean; cron: string; timezone: string }
export interface AgentScope { grep?: string; files?: string[] }

export interface AgentSpec {
  name: string;
  description: string;
  enabled: boolean;
  envId: string;
  suites: string[];
  browsers: string[];
  scope: AgentScope;
  checks: PipelineCheck[];
  gates: Gates;
  workers: number;
  retries: number;
  schedule: AgentSchedule;
  template?: string;
  /** Performance tests the `perf` step runs (project agents). */
  perfTests?: string[];
}

export const DEFAULT_GATES: Gates = { minPassRate: 100, maxFailures: 0, maxFlaky: 3, maxDurationMin: 0 };
/** Schedules may not fire more often than this. */
export const MIN_SCHEDULE_GAP_MS = 5 * 60_000;

export interface AgentTemplate extends Omit<AgentSpec, 'enabled' | 'envId' | 'scope' | 'workers' | 'retries'> { id: string }

// Templates leave out `perf`: it needs performance tests picked per project.
const ALL_CHECKS: PipelineCheck[] = CHECK_ORDER.filter((c) => c !== 'perf');
export const TEMPLATES: AgentTemplate[] = [
  {
    id: 'release-readiness', name: 'Release Readiness', description: 'Every suite on every browser with strict gates. Run before a release.',
    suites: [...SUITES], browsers: [...BROWSERS], checks: ALL_CHECKS,
    gates: { minPassRate: 100, maxFailures: 0, maxFlaky: 2, maxDurationMin: 0 }, schedule: { enabled: false, cron: '0 1 * * 1-5', timezone: 'UTC' },
  },
  {
    id: 'cross-browser', name: 'Cross-Browser Matrix', description: 'Smoke, cross-browser and E2E journeys on all 7 browsers: Chromium, Firefox, WebKit (Safari), Chrome, Edge, mobile Chrome and mobile Safari.',
    suites: ['smoke', 'crossbrowser', 'e2e'], browsers: [...BROWSERS], checks: ['preflight', 'freshAuth', 'triage', 'gates', 'notify'],
    gates: { minPassRate: 100, maxFailures: 0, maxFlaky: 2, maxDurationMin: 45 }, schedule: { enabled: false, cron: '0 4 * * 1-5', timezone: 'UTC' },
  },
  {
    id: 'pr-gate', name: 'PR Fast Gate', description: 'Smoke, sanity and API on Chromium. Fast feedback for every change.',
    suites: ['smoke', 'sanity', 'api'], browsers: ['chromium'], checks: ['preflight', 'triage', 'gates'],
    gates: { minPassRate: 100, maxFailures: 0, maxFlaky: 2, maxDurationMin: 15 }, schedule: { enabled: false, cron: '0 * * * *', timezone: 'UTC' },
  },
  {
    id: 'nightly-regression', name: 'Nightly Regression', description: 'Regression, E2E, API, security and cross-browser on three engines, every night.',
    suites: ['regression', 'e2e', 'api', 'security', 'crossbrowser'], browsers: ['chromium', 'firefox', 'webkit'], checks: ALL_CHECKS,
    gates: { minPassRate: 98, maxFailures: 0, maxFlaky: 5, maxDurationMin: 60 }, schedule: { enabled: true, cron: '0 2 * * *', timezone: 'UTC' },
  },
  {
    id: 'a11y-visual', name: 'Accessibility & Visual Guard', description: 'WCAG audits and visual regression on desktop and mobile.',
    suites: ['a11y', 'visual'], browsers: ['chromium', 'webkit', 'mobile-safari'], checks: ['preflight', 'triage', 'gates'],
    gates: { minPassRate: 100, maxFailures: 0, maxFlaky: 0, maxDurationMin: 30 }, schedule: { enabled: false, cron: '0 3 * * *', timezone: 'UTC' },
  },
  {
    id: 'security-sweep', name: 'Security Sweep', description: 'Cookie flags, CSP, XSS probes and API contract checks.',
    suites: ['security', 'api'], browsers: ['chromium'], checks: ['preflight', 'gates', 'notify'],
    gates: { minPassRate: 100, maxFailures: 0, maxFlaky: 0, maxDurationMin: 20 }, schedule: { enabled: false, cron: '0 6 * * 1', timezone: 'UTC' },
  },
  {
    id: 'prod-daily-health', name: 'Prod Daily Health', description: 'Read-only health checks on production every morning: uptime, latency budgets, sign-in, key pages without errors, TLS expiry. Point it at a read-only environment.',
    suites: ['health'], browsers: ['chromium', 'mobile-chrome'], checks: ['preflight', 'triage', 'gates', 'notify'],
    gates: { minPassRate: 100, maxFailures: 0, maxFlaky: 1, maxDurationMin: 10 }, schedule: { enabled: true, cron: '0 6 * * *', timezone: 'UTC' },
  },
  {
    id: 'smoke-monitor', name: 'Smoke Monitor', description: 'Smoke checks every 30 minutes; alerts on Slack when the app breaks.',
    suites: ['smoke'], browsers: ['chromium'], checks: ['preflight', 'triage', 'gates', 'notify'],
    gates: { minPassRate: 100, maxFailures: 0, maxFlaky: 1, maxDurationMin: 10 }, schedule: { enabled: true, cron: '*/30 * * * *', timezone: 'UTC' },
  },
];

/** A spec file (optionally :line) or a folder under tests/. */
const FILE_RE = /^tests\/(?:[\w.@-]+\/)*(?:[\w.@-]+\.(?:spec|setup)\.ts(?::\d+)?|[\w@-]+\/?)$/;
const int = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
};
const pick = <T extends string>(v: unknown, allowed: readonly T[], what: string): T[] => {
  if (v == null) return [];
  if (!Array.isArray(v)) throw new Error(`${what} must be a list`);
  const bad = v.filter((x) => !allowed.includes(x));
  if (bad.length) throw new Error(`Unknown ${what}: ${bad.join(', ')}`);
  return allowed.filter((x) => v.includes(x));
};

/** Throws with a readable message when the schedule is invalid or fires more often than every 5 minutes. */
export function checkSchedule(cron: string, timezone = 'UTC') {
  let next: number[];
  try {
    const job = new Cron(cron, { timezone, paused: true });
    next = job.nextRuns(3).map((d) => d.getTime());
    job.stop();
  } catch (e) {
    throw new Error(`Invalid schedule "${cron}" (${timezone}): ${(e as Error).message}`);
  }
  if (next.length < 2) throw new Error(`Schedule "${cron}" never repeats; use a recurring cron expression`);
  for (let i = 1; i < next.length; i++) {
    if (next[i] - next[i - 1] < MIN_SCHEDULE_GAP_MS) throw new Error('Schedules may run at most every 5 minutes');
  }
  return next[0];
}

/**
 * Validates and normalises agent input. `base` supplies values for fields the input omits (edits).
 * `envExists` guards against unknown environments; `maxWorkers` caps parallelism.
 */
export function normaliseAgent(input: Record<string, any>, opts: { envExists: (id: string) => boolean; maxWorkers: number; base?: AgentSpec; project?: { types: string[]; mobile: boolean }; perfExists?: (id: string) => boolean }): AgentSpec {
  const proj = opts.project;
  const b = opts.base;
  const v = { ...(b ?? {}), ...(input ?? {}) } as Record<string, any>;

  const name = String(v.name ?? '').trim();
  if (!name || name.length > 80) throw new Error('Name is required (max 80 characters)');
  const description = String(v.description ?? '').trim().slice(0, 300);

  const envId = String(v.envId ?? '').trim();
  // Project agents test the project's own base URL unless an environment is picked.
  if ((!proj && !envId) || (envId && !opts.envExists(envId))) throw new Error(`Unknown environment "${envId}"`);

  const suites = proj ? pick(v.suites, proj.types, 'type of testing') : pick(v.suites, SUITES, 'suite');
  const browsers = proj?.mobile ? [] : pick(v.browsers, BROWSERS, 'browser');
  const checks = pick(v.checks, CHECK_ORDER, 'check');

  const scopeIn = (v.scope ?? {}) as AgentScope;
  const grep = String(scopeIn.grep ?? '').trim();
  if (grep.length > 200) throw new Error('Scope tag filter is too long (max 200 characters)');
  if (grep) { try { new RegExp(grep); } catch { throw new Error(`Scope tag filter is not a valid pattern: ${grep}`); } }
  const filesIn = Array.isArray(scopeIn.files) ? scopeIn.files : String(scopeIn.files ?? '').split(/[\n,]+/);
  const files = [...new Set(filesIn.map((f) => String(f).trim().replace(/\\/g, '/').replace(/^framework\//, '')).filter(Boolean))];
  if (files.length > 50) throw new Error('At most 50 test files per agent');
  const badFile = files.find((f) => !FILE_RE.test(f) || f.includes('..'));
  if (badFile) throw new Error(`Test scope must be a folder or spec under tests/, e.g. tests/smoke or tests/e2e/cart.spec.ts:12: ${badFile}`);

  if (proj && files.length) throw new Error('Project agents select test cases by type or tag, not by file');
  if (!suites.length && !files.length && !grep) throw new Error('Pick at least one suite, or scope the agent to test cases');
  const apiOnly = (suites.length === 1 && suites[0] === 'api') || (!suites.length && files.length > 0 && files.every((f) => f.includes('.api.spec.')));
  if (!browsers.length && !apiOnly && !proj?.mobile) throw new Error('Pick at least one browser or viewport');

  const g = { ...DEFAULT_GATES, ...(b?.gates ?? {}), ...(v.gates ?? {}) };
  const gates: Gates = {
    minPassRate: int(g.minPassRate, 0, 100, DEFAULT_GATES.minPassRate),
    maxFailures: int(g.maxFailures, 0, 100_000, DEFAULT_GATES.maxFailures),
    maxFlaky: int(g.maxFlaky, 0, 100_000, DEFAULT_GATES.maxFlaky),
    maxDurationMin: int(g.maxDurationMin, 0, 24 * 60, DEFAULT_GATES.maxDurationMin),
  };

  const s = { enabled: false, cron: '', timezone: 'UTC', ...(b?.schedule ?? {}), ...(v.schedule ?? {}) };
  const schedule: AgentSchedule = { enabled: s.enabled === true || s.enabled === 'true', cron: String(s.cron ?? '').trim(), timezone: String(s.timezone || 'UTC').trim() };
  if (schedule.enabled && !schedule.cron) throw new Error('Enter a cron expression to schedule the agent');
  if (schedule.cron) checkSchedule(schedule.cron, schedule.timezone);

  const perfIn = Array.isArray(v.perfTests) ? v.perfTests : String(v.perfTests ?? '').split(/[\s,]+/);
  const perfTests = [...new Set(perfIn.map((x: unknown) => String(x).trim()).filter(Boolean))] as string[];
  if (perfTests.length > 10) throw new Error('At most 10 performance tests per agent');
  const unknownPerf = perfTests.find((x) => !/^perf_[a-f0-9]{8}$/.test(x) || (opts.perfExists && !opts.perfExists(x)));
  if (unknownPerf) throw new Error(`Unknown performance test "${unknownPerf}"`);
  if (checks.includes('perf') && !proj) throw new Error('The performance step is for project agents');
  if (checks.includes('perf') && !perfTests.length) throw new Error('Pick at least one performance test for the Performance step');

  return {
    name, description, enabled: v.enabled !== false && v.enabled !== 'false', envId, suites, browsers,
    scope: { ...(grep ? { grep } : {}), ...(files.length ? { files } : {}) },
    checks, gates,
    workers: int(v.workers, 1, opts.maxWorkers, Math.min(4, opts.maxWorkers)),
    retries: int(v.retries, 0, 5, 1),
    schedule,
    ...(v.template ? { template: String(v.template).slice(0, 40) } : {}),
    ...(checks.includes('perf') ? { perfTests } : {}),
  };
}

export interface RunOutcome { counts: { passed: number; failed: number; flaky: number; skipped: number }; durationMs: number }
export interface GateResult { gate: keyof Gates; ok: boolean; actual: number; limit: number; text: string }

/** Pure quality-gate evaluation. `confirmedFailures` replaces counts.failed when triage ran. */
export function evaluateGates(o: RunOutcome, gates: Gates, triage?: { confirmedFailures: number; recovered: number }): GateResult[] {
  const failed = triage ? triage.confirmedFailures : o.counts.failed;
  const flaky = o.counts.flaky + (triage?.recovered ?? 0);
  const executed = o.counts.passed + o.counts.flaky + o.counts.failed;
  const passRate = executed ? Math.floor(((executed - failed) / executed) * 1000) / 10 : 0;
  const mins = Math.round((o.durationMs / 60_000) * 10) / 10;
  const out: GateResult[] = [
    { gate: 'minPassRate', ok: executed > 0 && passRate >= gates.minPassRate, actual: passRate, limit: gates.minPassRate, text: executed ? `pass rate ${passRate}% (min ${gates.minPassRate}%)` : 'no tests executed' },
    { gate: 'maxFailures', ok: failed <= gates.maxFailures, actual: failed, limit: gates.maxFailures, text: `${failed} failure(s) (max ${gates.maxFailures})` },
    { gate: 'maxFlaky', ok: flaky <= gates.maxFlaky, actual: flaky, limit: gates.maxFlaky, text: `${flaky} flaky (max ${gates.maxFlaky})` },
  ];
  if (gates.maxDurationMin > 0) out.push({ gate: 'maxDurationMin', ok: mins <= gates.maxDurationMin, actual: mins, limit: gates.maxDurationMin, text: `${mins} min (max ${gates.maxDurationMin})` });
  return out;
}
