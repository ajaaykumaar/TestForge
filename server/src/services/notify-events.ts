/**
 * Which events become notifications, and for whom. Imported once at startup (index.ts).
 *  - a run someone started finishes → that person (runs started by QA agents are covered by the agent notice)
 *  - a QA agent execution fails or errors → whoever started it and the agent's owner
 *  - a performance test, security scan or API collection run fails or errors → whoever started it
 *  - a defect is assigned (defectAssigned) → the assignee; a story is assigned (storyAssigned) → the new owner
 * Test cycles notify from services/releases.ts.
 */
import { agents } from './agents';
import { collections } from './collections';
import { notifications } from './notifications';
import { perf } from './perf';
import { runs } from './runs';
import { security } from './security';

const link = (page: string, projectId?: string) => `/#/${page}${projectId ? `${page.includes('?') ? '&' : '?'}project=${encodeURIComponent(projectId)}` : ''}`;
const BAD = new Set(['failed', 'error', 'interrupted']);

runs.onFinish((run) => {
  const actor = run.request.actor;
  if (!actor || run.request.agentId || ['local', 'scheduler', 'ci-webhook'].includes(actor)) return;
  const c = run.counts;
  const ok = !BAD.has(run.status);
  notifications.send({
    kind: 'run', projectId: run.request.projectId, to: [actor],
    title: `Run ${ok ? 'finished' : run.status}: ${run.label}`,
    body: `${run.status.toUpperCase()} · ${c.passed} passed · ${c.failed} failed · ${c.flaky} flaky · ${c.skipped} skipped on ${run.env.name}${run.error ? `\n${run.error}` : ''}`,
    link: link(`runs/${run.id}`, run.request.projectId),
  });
});

agents.onFinish((e) => {
  if (e.status !== 'failed' && e.status !== 'error') return;
  let owner: string | undefined; let projectId: string | undefined;
  try { const a = agents.get(e.agentId) as { createdBy?: string; projectId?: string }; owner = a.createdBy; projectId = a.projectId; } catch { /* deleted */ }
  notifications.send({
    kind: 'agent', projectId, to: [e.actor, owner],
    title: `QA agent ${e.status}: ${e.agentName}`,
    body: `${e.verdict ?? e.status}\nTrigger: ${e.trigger}${e.runId ? `\nRun: ${e.runId}` : ''}`,
    link: link('agents', projectId),
  });
});

perf.onFinish((r) => {
  if (!BAD.has(r.status)) return;
  notifications.send({
    kind: 'perf', projectId: r.projectId, to: [r.actor],
    title: `Performance test ${r.status}: ${r.testName}`, body: r.verdict ?? r.error ?? r.status, link: link('performance', r.projectId),
  });
});

security.onFinish((s) => {
  if (!BAD.has(s.status)) return;
  notifications.send({
    kind: 'security', projectId: s.projectId, to: [s.actor],
    title: `Security scan ${s.status}: ${s.target}`, body: s.verdict ?? s.error ?? s.status, link: link('security', s.projectId),
  });
});

collections.onFinish((r) => {
  if (!BAD.has(r.status)) return;
  notifications.send({
    kind: 'api', projectId: r.projectId, to: [r.actor],
    title: `API collection ${r.status}: ${r.name}`, body: r.verdict ?? r.error ?? r.status, link: link('collections', r.projectId),
  });
});

export function defectAssigned(d: { id: string; title: string; severity: string; projectId: string; assignee?: string; tracker?: { key: string } }, by: string) {
  if (!d.assignee) return;
  notifications.send({
    kind: 'defect', projectId: d.projectId, to: [d.assignee], except: by,
    title: `Defect assigned to you: ${d.tracker?.key ?? d.id}`, body: `${d.title}\nSeverity: ${d.severity} · assigned by ${by}`, link: link('defects', d.projectId),
  });
}

export function storyAssigned(s: { key: string; title: string; project?: string; dueAt?: string }, ownerId: string, by: string) {
  notifications.send({
    kind: 'story', projectId: s.project, to: [ownerId], except: by,
    title: `Story assigned to you: ${s.key}`, body: `${s.title}\nAssigned by ${by}${s.dueAt ? ` · due ${s.dueAt.slice(0, 10)}` : ''}`, link: link('my-tasks', s.project),
  });
}
