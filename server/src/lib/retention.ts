/**
 * Run retention. Every run keeps screenshots, videos, traces and an HTML report, which add up
 * quickly. Two tiers:
 *   - artifacts (heavy files) are deleted after `artifactDays`; run.json stays, so history,
 *     trends and flakiness scores keep working;
 *   - the whole run is deleted after `runDays` or when more than `maxRuns` exist.
 * The newest `keepLatest` runs and anything queued/running are never touched.
 */
export interface RetentionPolicy {
  artifactDays: number;
  runDays: number;
  maxRuns: number;
  keepLatest: number;
}

export interface RetainableRun {
  id: string;
  status: string;
  createdAt: number;
  finishedAt?: number;
  artifactsPruned?: boolean;
}

export function retentionFromEnv(env: NodeJS.ProcessEnv = process.env): RetentionPolicy {
  const n = (k: string, d: number) => {
    const v = Number(env[k]);
    return env[k] !== undefined && env[k] !== '' && Number.isFinite(v) && v >= 0 ? v : d;
  };
  return {
    artifactDays: n('TF_ARTIFACT_RETENTION_DAYS', 14),
    runDays: n('TF_RUN_RETENTION_DAYS', 90),
    maxRuns: n('TF_RUN_RETENTION_MAX', 500),
    keepLatest: n('TF_RUN_RETENTION_KEEP', 20),
  };
}

const DAY = 86_400_000;

/** Decides what to prune. 0 for a day/size limit means "no limit". */
export function planRetention(runs: RetainableRun[], policy: RetentionPolicy, now = Date.now()) {
  const sorted = [...runs].sort((a, b) => b.createdAt - a.createdAt);
  const deleteRuns: string[] = [];
  const pruneArtifacts: string[] = [];
  sorted.forEach((r, index) => {
    if (index < policy.keepLatest || r.status === 'queued' || r.status === 'running') return;
    const age = now - (r.finishedAt ?? r.createdAt);
    const tooOld = policy.runDays > 0 && age > policy.runDays * DAY;
    const tooMany = policy.maxRuns > 0 && index >= policy.maxRuns;
    if (tooOld || tooMany) deleteRuns.push(r.id);
    else if (!r.artifactsPruned && policy.artifactDays > 0 && age > policy.artifactDays * DAY) pruneArtifacts.push(r.id);
  });
  return { deleteRuns, pruneArtifacts };
}
