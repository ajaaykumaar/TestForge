/** One line of a connection check ("Test connection" in Settings and Admin › Connection checks). */
export type CheckLevel = 'ok' | 'warn' | 'fail';
export interface CheckStep { label: string; level: CheckLevel; detail?: string }
/** What a step function returns: `level` defaults to ok. */
export interface StepResult { level?: CheckLevel; detail?: string }

/** Runs `fn` as one step: a thrown error becomes a failed step. Returns whether the step did not fail. */
export async function runStep(steps: CheckStep[], label: string, fn: () => Promise<StepResult | void>): Promise<boolean> {
  try {
    const r = await fn();
    steps.push({ label, level: r?.level ?? 'ok', ...(r?.detail !== undefined ? { detail: r.detail } : {}) });
    return (r?.level ?? 'ok') !== 'fail';
  } catch (e) {
    steps.push({ label, level: 'fail', detail: (e as Error).message });
    return false;
  }
}

/** The worst level among the steps (an empty list is a failure: nothing was checked). */
export function worst(steps: CheckStep[]): CheckLevel {
  if (!steps.length || steps.some((s) => s.level === 'fail')) return 'fail';
  return steps.some((s) => s.level === 'warn') ? 'warn' : 'ok';
}
