import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planRetention, retentionFromEnv, type RetainableRun } from '../src/lib/retention';

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 14);
const run = (id: string, ageDays: number, extra: Partial<RetainableRun> = {}): RetainableRun =>
  ({ id, status: 'passed', createdAt: now - ageDays * DAY, finishedAt: now - ageDays * DAY, ...extra });

describe('planRetention', () => {
  const policy = { artifactDays: 14, runDays: 90, maxRuns: 500, keepLatest: 2 };

  it('prunes artifacts after artifactDays and deletes runs after runDays', () => {
    const plan = planRetention([run('new1', 0), run('new2', 1), run('mid', 20), run('old', 100)], policy, now);
    assert.deepEqual(plan.pruneArtifacts, ['mid']);
    assert.deepEqual(plan.deleteRuns, ['old']);
  });

  it('never touches the newest keepLatest runs or active runs', () => {
    const plan = planRetention([run('a', 200), run('b', 200), run('c', 200, { status: 'running' })], { ...policy, keepLatest: 2 }, now);
    assert.deepEqual(plan.deleteRuns, []);
  });

  it('enforces maxRuns, oldest first', () => {
    const runs = Array.from({ length: 6 }, (_, i) => run(`r${i}`, i));
    const plan = planRetention(runs, { artifactDays: 0, runDays: 0, maxRuns: 4, keepLatest: 1 }, now);
    assert.deepEqual(plan.deleteRuns, ['r4', 'r5']);
  });

  it('does not re-prune runs whose artifacts are already gone', () => {
    const plan = planRetention([run('x', 0), run('y', 30, { artifactsPruned: true })], { ...policy, keepLatest: 1 }, now);
    assert.deepEqual(plan.pruneArtifacts, []);
  });

  it('reads the policy from env with safe defaults', () => {
    assert.deepEqual(retentionFromEnv({}), { artifactDays: 14, runDays: 90, maxRuns: 500, keepLatest: 20 });
    assert.equal(retentionFromEnv({ TF_ARTIFACT_RETENTION_DAYS: 'abc' }).artifactDays, 14);
    assert.equal(retentionFromEnv({ TF_RUN_RETENTION_DAYS: '0' }).runDays, 0);
  });
});
