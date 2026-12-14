/**
 * Project defects: bugs found by automation runs, manual execution or exploratory testing, optionally filed to
 * Jira / GitHub Issues and kept in sync. One local record per bug; the tracker issue is linked, never duplicated.
 */
import { config } from '../config';
import { JsonStore } from '../lib/json-store';
import type { TrackerId } from '../lib/trackers';
import type { RunRec, TestRec } from './runs';
import { testCases } from './testcases';
import { createIssue, issueStatus, transitionIssue } from './trackers';
import type { Project } from './projects';

export const SEVERITIES = ['critical', 'major', 'minor', 'trivial'] as const;
export const DEFECT_STATUSES = ['open', 'in-progress', 'resolved', 'closed', 'reopened'] as const;
export type Severity = (typeof SEVERITIES)[number];
export type DefectStatus = (typeof DEFECT_STATUSES)[number];

export interface Defect {
  id: string;                      // <KEY>-BUG-0001
  projectId: string;
  title: string;
  description: string;             // markdown
  severity: Severity;
  status: DefectStatus;
  /** security: an OWASP ZAP alert (scanId + alertRef); api: a failed Newman request (collectionRunId + testId). */
  source: { kind: 'automation' | 'manual' | 'exploratory' | 'security' | 'api' | 'entry'; runId?: string; testId?: string; manualRunId?: string; scanId?: string; alertRef?: string; collectionRunId?: string };
  tcIds: string[];
  storyKey?: string;
  environment?: string;
  assignee?: string;
  tracker?: { id: TrackerId; key: string; url: string; status?: string; category?: string; syncedAt?: string };
  createdBy: string; createdAt: string; updatedAt: string;
}

const stores = new Map<string, JsonStore<{ seq: number; defects: Defect[] }>>();
const storeOf = (pid: string) => {
  let s = stores.get(pid);
  if (!s) { s = new JsonStore(`defects-${pid}.json`, () => ({ seq: 0, defects: [] })); stores.set(pid, s); }
  return s;
};

const severityFromPriority = (p?: string): Severity => (p === 'Critical' ? 'critical' : p === 'High' ? 'major' : p === 'Low' ? 'trivial' : 'minor');
const abs = (u?: string) => (u && config.publicUrl ? config.publicUrl + u : u);
const tcOf = (t: TestRec) => t.tags.map((g) => /^@?([A-Z][A-Z0-9]*-TC-\d+)$/i.exec(g)?.[1]?.toUpperCase()).find(Boolean);

/** A ready-to-review bug report for a failed automated test: steps, failing step, error, evidence. */
export function draftFromRun(p: Project, run: RunRec, testId: string) {
  const t = run.tests[testId];
  if (!t) throw new Error('Test not found in that run');
  const at = t.attempts[t.attempts.length - 1];
  const tcId = tcOf(t);
  const tc = tcId ? testCases.list(p.id).find((c) => c.id === tcId) : undefined;
  const failing = at?.steps.find((s) => s.error && s.category === 'test.step');
  const executed = (at?.steps ?? []).filter((s) => s.category === 'test.step' && /^(Given|When|Then|And|But)\s/.test(s.title)).map((s) => s.title);
  const err = at?.errors[0]?.message ?? 'No error captured';
  const ev = (at?.attachments ?? []).filter((a) => a.url && ['screenshot', 'video', 'trace'].includes(a.name));
  const md = [
    `**Summary:** ${tc?.title ?? t.title} fails${failing ? ` at "${failing.title}"` : ''}.`,
    '',
    `**Environment:** ${run.env.name} (${run.env.baseURL}) · ${t.project}`,
    `**Test case:** ${tcId ?? 'n/a'}${tc?.storyKey ? ` · Story ${tc.storyKey}` : ''}`,
    `**Run:** ${run.id}${config.publicUrl ? ` (${config.publicUrl}/#/runs/${run.id}?test=${encodeURIComponent(testId)})` : ''}`,
    '',
    '**Steps to reproduce**',
    // The steps as executed in the failing run (the case may have changed since).
    ...(executed.length ? executed.map((x, i) => `${i + 1}. ${x}`) : (tc?.gherkin ?? []).map((l, i) => `${i + 1}. ${l.trim()}`)),
    '',
    `**Expected:** ${failing ? `"${failing.title}" succeeds` : 'The scenario passes'}`,
    `**Actual:** ${err.split('\n')[0].slice(0, 300)}`,
    '',
    '```',
    err.slice(0, 1500),
    '```',
    ...(ev.length ? ['', '**Evidence**', ...ev.map((a) => `- ${a.name}: ${abs(a.url)}`)] : []),
  ].join('\n');
  return {
    title: `${tc?.title ?? t.title}: ${(failing?.title ?? err.split('\n')[0]).slice(0, 90)}`.slice(0, 150),
    description: md, severity: severityFromPriority(tc?.priority), tcIds: tcId ? [tcId] : [], storyKey: tc?.storyKey,
    environment: `${run.env.name} · ${t.project}`, source: { kind: 'automation' as const, runId: run.id, testId },
  };
}

/** A bug report for a failed manual execution. */
export function draftFromManual(p: Project, tcId: string, notes: string, manualRunId?: string, environment?: string) {
  const tc = testCases.get(p.id, tcId);
  const steps = tc.steps.length ? tc.steps.map((s, i) => `${i + 1}. ${s.action}${s.expected ? ` (expected: ${s.expected})` : ''}`) : tc.gherkin.map((l, i) => `${i + 1}. ${l.trim()}`);
  return {
    title: `${tc.title}: fails in manual execution`.slice(0, 150),
    description: [`**Test case:** ${tc.id}${tc.storyKey ? ` · Story ${tc.storyKey}` : ''}`, ...(tc.preconditions ? ['', `**Preconditions:** ${tc.preconditions}`] : []), '', '**Steps to reproduce**', ...steps, '', `**Actual:** ${notes || '(describe what happened)'}`].join('\n'),
    severity: severityFromPriority(tc.priority), tcIds: [tc.id], storyKey: tc.storyKey, environment,
    source: { kind: 'manual' as const, manualRunId },
  };
}

function clean(input: Record<string, any>) {
  const title = String(input.title ?? '').trim();
  if (title.length < 5 || title.length > 200) throw new Error('Title: 5-200 characters');
  const severity = SEVERITIES.includes(input.severity) ? input.severity as Severity : 'minor';
  return {
    title, severity,
    description: String(input.description ?? '').slice(0, 20000),
    tcIds: (Array.isArray(input.tcIds) ? input.tcIds : []).map(String).filter((x: string) => /^[A-Z][A-Z0-9]*-TC-\d+$/.test(x)).slice(0, 50),
    storyKey: input.storyKey ? String(input.storyKey).slice(0, 40) : undefined,
    environment: input.environment ? String(input.environment).slice(0, 120) : undefined,
    assignee: input.assignee ? String(input.assignee).slice(0, 80) : undefined,
  };
}

export const defects = {
  list: (pid: string) => storeOf(pid).get().defects,
  get(pid: string, id: string) { const d = this.list(pid).find((x) => x.id === id); if (!d) throw new Error('Defect not found'); return d; },

  async create(p: Project, input: Record<string, any>, actor: string): Promise<Defect> {
    const c = clean(input);
    const src = input.source && typeof input.source === 'object' ? input.source : { kind: 'entry' };
    const now = new Date().toISOString();
    let rec!: Defect;
    storeOf(p.id).update((d) => {
      d.seq++;
      rec = {
        id: `${p.key}-BUG-${String(d.seq).padStart(4, '0')}`, projectId: p.id, ...c, status: 'open',
        source: {
          kind: ['automation', 'manual', 'exploratory', 'security', 'api', 'entry'].includes(src.kind) ? src.kind : 'entry',
          runId: src.runId, testId: src.testId, manualRunId: src.manualRunId, scanId: src.scanId, alertRef: src.alertRef, collectionRunId: src.collectionRunId,
        },
        createdBy: actor, createdAt: now, updatedAt: now,
      };
      d.defects.unshift(rec);
    });
    if (input.fileTo) return this.file(p, rec.id, String(input.fileTo));
    return rec;
  },

  update(p: Project, id: string, patch: Record<string, any>) {
    let out!: Defect;
    storeOf(p.id).update((d) => {
      const x = d.defects.find((y) => y.id === id);
      if (!x) throw new Error('Defect not found');
      if (patch.title !== undefined || patch.description !== undefined) Object.assign(x, { title: clean({ ...x, ...patch }).title, description: String(patch.description ?? x.description).slice(0, 20000) });
      if (patch.severity && SEVERITIES.includes(patch.severity)) x.severity = patch.severity;
      if (patch.status && DEFECT_STATUSES.includes(patch.status)) x.status = patch.status;
      if (patch.assignee !== undefined) x.assignee = patch.assignee ? String(patch.assignee).slice(0, 80) : undefined;
      if (Array.isArray(patch.tcIds)) x.tcIds = clean({ title: x.title, tcIds: patch.tcIds }).tcIds;
      x.updatedAt = new Date().toISOString();
      out = x;
    });
    return out;
  },

  remove(pid: string, id: string) { storeOf(pid).update((d) => { d.defects = d.defects.filter((x) => x.id !== id); }); },

  /** Files the defect to Jira / GitHub Issues once; later calls return the existing link. */
  async file(p: Project, id: string, trackerId: string) {
    const x = this.get(p.id, id);
    if (x.tracker) return x;
    const labels = ['testforge', `severity-${x.severity}`, x.source.kind === 'manual' ? 'manual-testing' : x.source.kind === 'exploratory' ? 'exploratory' : x.source.kind === 'security' ? 'security' : x.source.kind === 'api' ? 'api-testing' : 'automation'];
    const md = `${x.description}\n\n---\nTestForge ${x.id} · ${p.name} (${p.key}) · reported by ${x.createdBy}`;
    const issue = await createIssue(trackerId, { title: `[${x.severity.toUpperCase()}] ${x.title}`, markdown: md, labels });
    storeOf(p.id).update((d) => { const y = d.defects.find((z) => z.id === id)!; y.tracker = { id: trackerId as TrackerId, key: issue.key, url: issue.url, status: 'open', category: 'todo', syncedAt: new Date().toISOString() }; y.updatedAt = new Date().toISOString(); });
    return this.get(p.id, id);
  },

  /** Pulls the tracker status; done in the tracker → resolved locally (QA then verifies and closes). */
  async sync(p: Project, id: string) {
    const x = this.get(p.id, id);
    if (!x.tracker) return x;
    const st = await issueStatus(x.tracker.id, x.tracker.key);
    storeOf(p.id).update((d) => {
      const y = d.defects.find((z) => z.id === id)!;
      y.tracker = { ...y.tracker!, status: st.status, category: st.category, syncedAt: new Date().toISOString() };
      if (st.category === 'done' && ['open', 'in-progress', 'reopened'].includes(y.status)) y.status = 'resolved';
      if (st.category === 'in-progress' && ['open', 'reopened'].includes(y.status)) y.status = 'in-progress';
      if (st.assignee) y.assignee = st.assignee;
    });
    return this.get(p.id, id);
  },

  /** QA verdict after a retest: close (fixed) or reopen (still failing), mirrored to the tracker with a comment. */
  async verify(p: Project, id: string, verdict: 'close' | 'reopen', note: string, actor: string) {
    const x = this.get(p.id, id);
    const status: DefectStatus = verdict === 'close' ? 'closed' : 'reopened';
    let trackerResult: unknown = null;
    if (x.tracker) {
      const comment = `${verdict === 'close' ? 'Verified fixed' : 'Still reproducible'} by ${actor} in TestForge.${note ? `\n\n${note}` : ''}`;
      trackerResult = await transitionIssue(x.tracker.id, x.tracker.key, verdict === 'close' ? 'done' : 'todo', comment);
    }
    this.update(p, id, { status });
    return { defect: this.get(p.id, id), tracker: trackerResult };
  },

  summary(pid: string) {
    const ds = this.list(pid);
    const open = ds.filter((d) => !['closed', 'resolved'].includes(d.status));
    const bySev = Object.fromEntries(SEVERITIES.map((s) => [s, open.filter((d) => d.severity === s).length]));
    return { total: ds.length, open: open.length, critical: bySev.critical, bySeverity: bySev, byStatus: Object.fromEntries(DEFECT_STATUSES.map((s) => [s, ds.filter((d) => d.status === s).length])) };
  },
};

