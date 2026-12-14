/**
 * Test cycles: pure parts (normalising exit criteria, evaluating a cycle against them). No I/O.
 */
export const CYCLE_RESULTS = ['passed', 'failed', 'blocked', 'skipped'] as const;
export type CycleResultStatus = (typeof CYCLE_RESULTS)[number];

export interface CycleResult {
  status: CycleResultStatus;
  source: 'run' | 'manual';
  runId?: string; note?: string; defect?: string;
  by: string; at: string;
}

export interface ExitCriteria {
  /** Passed ÷ executed (passed + failed + blocked), in percent. */
  minPassRate: number;
  /** Every case in scope has a result. */
  allExecuted: boolean;
  /** Open defects linked to cases in scope, by severity. -1 = no limit. */
  maxOpenCritical: number;
  maxOpenMajor: number;
  /** No case in scope may be blocked. */
  noBlocked: boolean;
}

export const DEFAULT_EXIT: ExitCriteria = { minPassRate: 95, allExecuted: true, maxOpenCritical: 0, maxOpenMajor: 2, noBlocked: true };

const intIn = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};

export function normaliseExit(input: unknown, base: ExitCriteria = DEFAULT_EXIT): ExitCriteria {
  const i = (input ?? {}) as Record<string, unknown>;
  return {
    minPassRate: i.minPassRate === undefined ? base.minPassRate : intIn(i.minPassRate, 0, 100, base.minPassRate),
    allExecuted: i.allExecuted === undefined ? base.allExecuted : !!i.allExecuted,
    maxOpenCritical: i.maxOpenCritical === undefined ? base.maxOpenCritical : intIn(i.maxOpenCritical, -1, 10_000, base.maxOpenCritical),
    maxOpenMajor: i.maxOpenMajor === undefined ? base.maxOpenMajor : intIn(i.maxOpenMajor, -1, 10_000, base.maxOpenMajor),
    noBlocked: i.noBlocked === undefined ? base.noBlocked : !!i.noBlocked,
  };
}

export interface CycleCounts { total: number; passed: number; failed: number; blocked: number; skipped: number; untested: number }
export interface ExitCheck { id: keyof ExitCriteria; label: string; ok: boolean; actual: string; expected: string }
export interface CycleEvaluation {
  counts: CycleCounts;
  /** null while nothing has been executed. */
  passRate: number | null;
  openDefects: { critical: number; major: number; minor: number; trivial: number };
  checks: ExitCheck[];
  ready: boolean;
}

export interface DefectLike { severity: string; status: string; tcIds: string[] }

export function countResults(tcIds: string[], results: Record<string, CycleResult | undefined>): CycleCounts {
  const c: CycleCounts = { total: tcIds.length, passed: 0, failed: 0, blocked: 0, skipped: 0, untested: 0 };
  for (const id of tcIds) {
    const r = results[id];
    if (!r) c.untested++; else c[r.status]++;
  }
  return c;
}

export function evaluateCycle(
  cycle: { tcIds: string[]; results: Record<string, CycleResult | undefined>; exit: ExitCriteria },
  defects: DefectLike[],
): CycleEvaluation {
  const counts = countResults(cycle.tcIds, cycle.results);
  const executed = counts.passed + counts.failed + counts.blocked;
  const passRate = executed ? Math.round((counts.passed / executed) * 1000) / 10 : null;
  const scope = new Set(cycle.tcIds);
  const open = defects.filter((d) => !['closed', 'resolved'].includes(d.status) && d.tcIds.some((t) => scope.has(t)));
  const openDefects = { critical: 0, major: 0, minor: 0, trivial: 0 };
  for (const d of open) if (d.severity in openDefects) openDefects[d.severity as keyof typeof openDefects]++;
  const e = cycle.exit;
  const checks: ExitCheck[] = [
    { id: 'minPassRate', label: 'Pass rate', ok: passRate !== null && passRate >= e.minPassRate, actual: passRate === null ? 'nothing executed' : `${passRate}%`, expected: `≥ ${e.minPassRate}%` },
  ];
  if (e.allExecuted) checks.push({ id: 'allExecuted', label: 'All cases executed', ok: counts.untested === 0 && counts.total > 0, actual: `${counts.total - counts.untested}/${counts.total}`, expected: 'all' });
  if (e.noBlocked) checks.push({ id: 'noBlocked', label: 'No blocked cases', ok: counts.blocked === 0, actual: String(counts.blocked), expected: '0' });
  if (e.maxOpenCritical >= 0) checks.push({ id: 'maxOpenCritical', label: 'Open critical defects', ok: openDefects.critical <= e.maxOpenCritical, actual: String(openDefects.critical), expected: `≤ ${e.maxOpenCritical}` });
  if (e.maxOpenMajor >= 0) checks.push({ id: 'maxOpenMajor', label: 'Open major defects', ok: openDefects.major <= e.maxOpenMajor, actual: String(openDefects.major), expected: `≤ ${e.maxOpenMajor}` });
  return { counts, passRate, openDefects, checks, ready: checks.every((c) => c.ok) };
}

/** Maps a run outcome (passed / failed / flaky / skipped) to a cycle result. Flaky counts as passed. */
export function runOutcomeToResult(s: string): CycleResultStatus {
  if (s === 'passed' || s === 'flaky') return 'passed';
  if (s === 'skipped') return 'skipped';
  return 'failed';
}
