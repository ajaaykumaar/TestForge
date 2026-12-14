/**
 * Flaky-test classifier.
 *
 * Distinguishes a *flaky pass* (failed, then passed on retry) from a *true failure*, and splits
 * true failures into:
 *  - failed-deterministic : every attempt failed with the same normalised error → real regression.
 *  - failed-inconsistent  : every attempt failed but with different errors → environment/infra noise.
 *  - timed-out            : the final attempt hit the test timeout.
 * The cross-run `flakinessScore` turns per-run outcomes into a long-term signal for quarantine.
 */

export type AttemptStatus = 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';

export type Classification =
  | 'passed'
  | 'flaky'
  | 'failed-deterministic'
  | 'failed-inconsistent'
  | 'timed-out'
  | 'skipped'
  | 'interrupted'
  | 'expected-failure';

export interface Attempt {
  status: AttemptStatus;
  errorMessage?: string;
}

const ANSI = /\u001b\[[0-9;]*m/g;

/** Strips volatile parts (numbers, ids, durations, URLs' query strings) so equal failures compare equal. */
export function errorSignature(message = ''): string {
  return message
    .replace(ANSI, '')
    .split('\n').find((l) => l.trim().length > 0)?.trim()
    .replace(/https?:\/\/[^\s'"]+/g, (u) => u.split('?')[0])
    .replace(/\b[0-9a-f]{8,}\b/gi, '<id>')
    .replace(/\d+(\.\d+)?\s?(ms|s)\b/g, '<t>')
    .replace(/\d+/g, '<n>')
    .slice(0, 300) ?? '';
}

export function classifyAttempts(attempts: Attempt[], expectedStatus: AttemptStatus = 'passed'): Classification {
  if (attempts.length === 0) return 'skipped';
  const last = attempts[attempts.length - 1];
  if (last.status === 'skipped') return 'skipped';
  if (last.status === 'interrupted') return 'interrupted';
  if (expectedStatus === 'failed') return last.status === 'failed' ? 'expected-failure' : 'failed-deterministic';
  if (last.status === 'passed') return attempts.some((a) => a.status !== 'passed') ? 'flaky' : 'passed';
  if (last.status === 'timedOut') return 'timed-out';
  const sigs = new Set(attempts.filter((a) => a.status !== 'passed').map((a) => errorSignature(a.errorMessage)));
  return sigs.size <= 1 ? 'failed-deterministic' : 'failed-inconsistent';
}

export const isBlocking = (c: Classification) => c === 'failed-deterministic' || c === 'failed-inconsistent' || c === 'timed-out';

/**
 * Score in [0,1] over a rolling history of classifications (most recent last). A test that
 * flips between pass and fail, or keeps passing only on retry, scores high.
 */
export function flakinessScore(history: Classification[]): number {
  const relevant = history.filter((c) => c !== 'skipped' && c !== 'interrupted');
  if (relevant.length < 3) return 0;
  const flakyRuns = relevant.filter((c) => c === 'flaky').length;
  let flips = 0;
  for (let i = 1; i < relevant.length; i++) {
    if ((relevant[i] === 'passed') !== (relevant[i - 1] === 'passed')) flips++;
  }
  return Math.min(1, Number(((flakyRuns + flips * 0.5) / relevant.length).toFixed(2)));
}

export const FLAKY_QUARANTINE_THRESHOLD = 0.3;
