/**
 * Releases and test cycles.
 *
 * A release (e.g. "2.4.0") groups test cycles. A cycle has a scope (test cases), an owner, per-case assignees,
 * an environment and exit criteria. Results come from runs started from the cycle (or a finished run of the
 * project the user attaches) and from manual entries; the latest result per case wins. Sign-off records the
 * decision with a snapshot of the evidence (counts, criteria, results, open defects, runs) that does not change
 * afterwards. Approving with unmet criteria needs an explicit waiver and a comment.
 */
import { randomBytes } from 'node:crypto';
import { JsonStore } from '../lib/json-store';
import { hub } from '../lib/hub';
import { CYCLE_RESULTS, DEFAULT_EXIT, evaluateCycle, normaliseExit, runOutcomeToResult, type CycleEvaluation, type CycleResult, type ExitCriteria } from '../lib/cycles';
import { tcResults } from '../api/project-runs';
import { defects } from './defects';
import { environments } from './settings';
import { notifications } from './notifications';
import { runs, type RunRec } from './runs';
import { testCases } from './testcases';
import { users } from './users';

export interface Release {
  id: string; projectId: string; name: string; description: string; targetDate?: string;
  status: 'active' | 'archived';
  createdBy: string; createdAt: string; updatedAt: string;
}
export interface SignOff {
  decision: 'approved' | 'rejected' | 'reopened'; by: string; at: string; comment: string; waived: boolean;
  /** Snapshot at the time of the decision (not on 'reopened'). */
  evidence?: CycleEvaluation & { results: Record<string, CycleResult>; runIds: string[]; defects: { id: string; key: string; title: string; severity: string; status: string }[] };
}
export interface Cycle {
  id: string; projectId: string; releaseId: string; name: string; description: string;
  envId?: string; startAt?: string; endAt?: string;
  tcIds: string[];
  /** Owner (user id) answers for the cycle; assignees (tc id → user id) execute cases. */
  owner?: string; assignees: Record<string, string>;
  exit: ExitCriteria;
  results: Record<string, CycleResult>;
  runIds: string[];
  status: 'open' | 'signed-off';
  signOffs: SignOff[];
  createdBy: string; createdAt: string; updatedAt: string;
}

interface Store { releases: Release[]; cycles: Cycle[] }
const stores = new Map<string, JsonStore<Store>>();
const storeOf = (pid: string) => {
  let s = stores.get(pid);
  if (!s) { s = new JsonStore<Store>(`releases-${pid}.json`, () => ({ releases: [], cycles: [] })); stores.set(pid, s); }
  return s;
};
const now = () => new Date().toISOString();
const str = (v: unknown, max: number) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const isoDate = (v: unknown) => {
  if (v === undefined || v === null || v === '') return undefined;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new Error('Invalid date');
  return d.toISOString();
};
const link = (pid: string, cycleId?: string) => `/#/releases?project=${encodeURIComponent(pid)}${cycleId ? `&cycle=${cycleId}` : ''}`;

function cleanScope(pid: string, ids: unknown): string[] {
  const known = new Set(testCases.list(pid).map((c) => c.id));
  const list = (Array.isArray(ids) ? ids : []).map((x) => String(x).toUpperCase());
  const unknown = list.filter((x) => !known.has(x));
  if (unknown.length) throw new Error(`Unknown test case(s): ${unknown.slice(0, 5).join(', ')}`);
  return [...new Set(list)].slice(0, 2000);
}
function cleanUser(pid: string, v: unknown, what: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const u = users.get(String(v));
  if (!u || u.disabled) throw new Error(`Unknown or disabled user for ${what}`);
  if (!users.canAccess({ id: u.id, name: u.name, role: u.role }, pid)) throw new Error(`${u.name} has no access to this project`);
  return u.id;
}

function emit(pid: string, c: Cycle) { hub.global({ type: 'cycle:updated', projectId: pid, cycleId: c.id }, pid); }

export const releases = {
  // ── Releases ─────────────────────────────────────────────────────
  list(pid: string) {
    const d = storeOf(pid).get();
    return d.releases.map((r) => {
      const cs = d.cycles.filter((c) => c.releaseId === r.id);
      return { ...r, cycles: cs.length, signedOff: cs.filter((c) => c.status === 'signed-off').length };
    });
  },
  getRelease(pid: string, id: string) {
    const r = storeOf(pid).get().releases.find((x) => x.id === id);
    if (!r) throw new Error('Release not found');
    return r;
  },
  createRelease(pid: string, input: Record<string, unknown>, actor: string): Release {
    const name = str(input.name, 80);
    if (!name) throw new Error('Name the release');
    const r: Release = { id: 'rel_' + randomBytes(4).toString('hex'), projectId: pid, name, description: str(input.description, 4000), targetDate: isoDate(input.targetDate), status: 'active', createdBy: actor, createdAt: now(), updatedAt: now() };
    storeOf(pid).update((d) => {
      if (d.releases.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new Error(`A release named "${name}" already exists`);
      d.releases.unshift(r);
    });
    return r;
  },
  updateRelease(pid: string, id: string, input: Record<string, unknown>) {
    let out!: Release;
    storeOf(pid).update((d) => {
      const r = d.releases.find((x) => x.id === id);
      if (!r) throw new Error('Release not found');
      if (input.name !== undefined) { const n = str(input.name, 80); if (!n) throw new Error('Name the release'); r.name = n; }
      if (input.description !== undefined) r.description = str(input.description, 4000);
      if (input.targetDate !== undefined) r.targetDate = isoDate(input.targetDate);
      if (input.status === 'active' || input.status === 'archived') r.status = input.status;
      r.updatedAt = now(); out = r;
    });
    return out;
  },
  removeRelease(pid: string, id: string) {
    storeOf(pid).update((d) => {
      if (d.cycles.some((c) => c.releaseId === id && c.status === 'signed-off')) throw new Error('This release has signed-off cycles; archive it instead');
      d.releases = d.releases.filter((r) => r.id !== id);
      d.cycles = d.cycles.filter((c) => c.releaseId !== id);
    });
  },

  // ── Cycles ───────────────────────────────────────────────────────
  cycles(pid: string, releaseId?: string) {
    const ds = defects.list(pid);
    return storeOf(pid).get().cycles.filter((c) => !releaseId || c.releaseId === releaseId).map((c) => ({ ...c, evaluation: evaluateCycle(c, ds) }));
  },
  cycle(pid: string, id: string) {
    const c = storeOf(pid).get().cycles.find((x) => x.id === id);
    if (!c) throw new Error('Cycle not found');
    return { ...c, evaluation: evaluateCycle(c, defects.list(pid)) };
  },
  createCycle(pid: string, input: Record<string, unknown>, actor: string) {
    const rel = releases.getRelease(pid, String(input.releaseId ?? ''));
    const name = str(input.name, 80);
    if (!name) throw new Error('Name the cycle');
    const envId = input.envId ? String(input.envId) : undefined;
    if (envId && !environments.raw(envId)) throw new Error('Unknown environment');
    const tcIds = cleanScope(pid, input.tcIds);
    const c: Cycle = {
      id: 'cyc_' + randomBytes(4).toString('hex'), projectId: pid, releaseId: rel.id, name, description: str(input.description, 4000),
      envId, startAt: isoDate(input.startAt), endAt: isoDate(input.endAt), tcIds,
      owner: cleanUser(pid, input.owner, 'owner'), assignees: releases.cleanAssignees(pid, input.assignees, tcIds),
      exit: normaliseExit(input.exit, DEFAULT_EXIT), results: {}, runIds: [], status: 'open', signOffs: [],
      createdBy: actor, createdAt: now(), updatedAt: now(),
    };
    storeOf(pid).update((d) => { d.cycles.unshift(c); });
    releases.notifyAssigned(c, {}, undefined, actor);
    emit(pid, c);
    return releases.cycle(pid, c.id);
  },
  cleanAssignees(pid: string, v: unknown, tcIds: string[]) {
    const out: Record<string, string> = {};
    const scope = new Set(tcIds);
    for (const [tc, uid] of Object.entries((v ?? {}) as Record<string, unknown>)) {
      const id = tc.toUpperCase();
      if (!scope.has(id) || !uid) continue;
      out[id] = cleanUser(pid, uid, id)!;
    }
    return out;
  },
  updateCycle(pid: string, id: string, input: Record<string, unknown>, actor: string) {
    let before!: Cycle; let after!: Cycle;
    storeOf(pid).update((d) => {
      const c = d.cycles.find((x) => x.id === id);
      if (!c) throw new Error('Cycle not found');
      if (c.status === 'signed-off') throw new Error('This cycle is signed off; reopen it to change it');
      before = structuredClone(c);
      if (input.name !== undefined) { const n = str(input.name, 80); if (!n) throw new Error('Name the cycle'); c.name = n; }
      if (input.description !== undefined) c.description = str(input.description, 4000);
      if (input.envId !== undefined) { const e = input.envId ? String(input.envId) : undefined; if (e && !environments.raw(e)) throw new Error('Unknown environment'); c.envId = e; }
      if (input.startAt !== undefined) c.startAt = isoDate(input.startAt);
      if (input.endAt !== undefined) c.endAt = isoDate(input.endAt);
      if (input.tcIds !== undefined) {
        c.tcIds = cleanScope(pid, input.tcIds);
        const scope = new Set(c.tcIds);
        for (const k of Object.keys(c.results)) if (!scope.has(k)) delete c.results[k];
        for (const k of Object.keys(c.assignees)) if (!scope.has(k)) delete c.assignees[k];
      }
      if (input.owner !== undefined) c.owner = cleanUser(pid, input.owner, 'owner');
      if (input.assignees !== undefined) c.assignees = { ...c.assignees, ...releases.cleanAssignees(pid, input.assignees, c.tcIds) };
      if (input.unassign !== undefined && Array.isArray(input.unassign)) for (const t of input.unassign) delete c.assignees[String(t).toUpperCase()];
      if (input.exit !== undefined) c.exit = normaliseExit(input.exit, c.exit);
      c.updatedAt = now(); after = c;
    });
    releases.notifyAssigned(after, before.assignees, before.owner, actor);
    emit(pid, after);
    return releases.cycle(pid, id);
  },
  removeCycle(pid: string, id: string) {
    storeOf(pid).update((d) => {
      const c = d.cycles.find((x) => x.id === id);
      if (c?.status === 'signed-off') throw new Error('Signed-off cycles are kept as evidence');
      d.cycles = d.cycles.filter((x) => x.id !== id);
    });
  },

  /** Tell new owner / assignees (not the person who made the change). */
  notifyAssigned(c: Cycle, prevAssignees: Record<string, string>, prevOwner: string | undefined, actor: string) {
    const fresh = new Map<string, string[]>();
    for (const [tc, uid] of Object.entries(c.assignees)) if (prevAssignees[tc] !== uid) fresh.set(uid, [...(fresh.get(uid) ?? []), tc]);
    const rel = (() => { try { return releases.getRelease(c.projectId, c.releaseId).name; } catch { return ''; } })();
    for (const [uid, tcs] of fresh) {
      notifications.send({
        kind: 'cycle', projectId: c.projectId, to: [uid], except: actor,
        title: `${tcs.length} test case${tcs.length > 1 ? 's' : ''} assigned to you in ${c.name}`,
        body: `${rel ? `Release ${rel} · ` : ''}cycle ${c.name}${c.endAt ? ` · due ${c.endAt.slice(0, 10)}` : ''}\n${tcs.slice(0, 20).join(', ')}${tcs.length > 20 ? ' …' : ''}\nAssigned by ${actor}`,
        link: link(c.projectId, c.id),
      });
    }
    if (c.owner && c.owner !== prevOwner) {
      notifications.send({
        kind: 'cycle', projectId: c.projectId, to: [c.owner], except: actor,
        title: `You own the test cycle ${c.name}`, body: `${rel ? `Release ${rel} · ` : ''}${c.tcIds.length} case(s) in scope. Assigned by ${actor}`, link: link(c.projectId, c.id),
      });
    }
  },

  /** Manual result (or clear it with status null). */
  setResult(pid: string, id: string, tcId: string, input: Record<string, unknown>, actor: string) {
    const tc = tcId.toUpperCase();
    storeOf(pid).update((d) => {
      const c = d.cycles.find((x) => x.id === id);
      if (!c) throw new Error('Cycle not found');
      if (c.status === 'signed-off') throw new Error('This cycle is signed off; reopen it to change results');
      if (!c.tcIds.includes(tc)) throw new Error(`${tc} is not in this cycle`);
      if (input.status === null || input.status === '') { delete c.results[tc]; }
      else {
        const st = String(input.status);
        if (!(CYCLE_RESULTS as readonly string[]).includes(st)) throw new Error(`status must be one of ${CYCLE_RESULTS.join(', ')}`);
        c.results[tc] = { status: st as CycleResult['status'], source: 'manual', by: actor, at: now(), ...(input.note ? { note: str(input.note, 2000) } : {}), ...(input.defect ? { defect: str(input.defect, 40) } : {}) };
      }
      c.updatedAt = now();
    });
    const c = releases.cycle(pid, id);
    emit(pid, c);
    return c;
  },

  /** Starts a run of the cycle's automated cases; its results land in the cycle when it finishes. */
  startRunRequest(pid: string, id: string) {
    const c = releases.cycle(pid, id);
    if (c.status === 'signed-off') throw new Error('This cycle is signed off; reopen it to run it again');
    const automated = new Set(testCases.list(pid).filter((t) => t.automation === 'automated').map((t) => t.id));
    const tcIds = c.tcIds.filter((t) => automated.has(t));
    if (!tcIds.length) throw new Error('No automated test cases in this cycle');
    return { tcIds, envId: c.envId, label: `${c.name} (cycle)`, trigger: 'Test cycle' };
  },
  linkRun(pid: string, id: string, runId: string) {
    storeOf(pid).update((d) => {
      const c = d.cycles.find((x) => x.id === id);
      if (c && !c.runIds.includes(runId)) c.runIds.push(runId);
    });
  },

  /** Takes a finished run's per-case results (attach a run the cycle did not start, e.g. from CI). */
  applyRun(pid: string, id: string, run: Pick<RunRec, 'id' | 'tests' | 'status' | 'request'> & { finishedAt?: number }, actor: string) {
    if ((run.request.projectId ?? 'default') !== pid) throw new Error('Run not found in this project');
    if (['queued', 'running'].includes(run.status)) throw new Error('The run has not finished yet');
    let applied = 0;
    storeOf(pid).update((d) => {
      const c = d.cycles.find((x) => x.id === id);
      if (!c) throw new Error('Cycle not found');
      if (c.status === 'signed-off') throw new Error('This cycle is signed off; reopen it to change results');
      const scope = new Set(c.tcIds);
      const at = new Date(run.finishedAt ?? Date.now()).toISOString();
      for (const { tcId, status } of tcResults(run)) {
        if (!scope.has(tcId)) continue;
        const prev = c.results[tcId];
        if (prev && prev.at > at) continue; // a newer result already recorded
        c.results[tcId] = { status: runOutcomeToResult(status), source: 'run', runId: run.id, by: actor, at };
        applied++;
      }
      if (!c.runIds.includes(run.id)) c.runIds.push(run.id);
      c.updatedAt = now();
    });
    const c = releases.cycle(pid, id);
    emit(pid, c);
    return { applied, cycle: c };
  },

  signOff(pid: string, id: string, input: Record<string, unknown>, actor: string) {
    const decision = input.decision === 'rejected' ? 'rejected' : input.decision === 'approved' ? 'approved' : null;
    if (!decision) throw new Error('decision must be approved or rejected');
    const comment = str(input.comment, 4000);
    const cur = releases.cycle(pid, id);
    if (cur.status === 'signed-off') throw new Error('Already signed off');
    const waived = decision === 'approved' && !cur.evaluation.ready;
    if (waived && input.waive !== true) throw new Error('Exit criteria are not met. Approving anyway needs a waiver.');
    if ((waived || decision === 'rejected') && !comment) throw new Error(waived ? 'Say why the unmet criteria are waived' : 'Say why the cycle is rejected');
    const scope = new Set(cur.tcIds);
    const ds = defects.list(pid).filter((x) => x.tcIds.some((t) => scope.has(t)));
    const s: SignOff = {
      decision, by: actor, at: now(), comment, waived,
      evidence: { ...cur.evaluation, results: structuredClone(cur.results), runIds: [...cur.runIds], defects: ds.map((x) => ({ id: x.id, key: x.tracker?.key ?? x.id, title: x.title, severity: x.severity, status: x.status })) },
    };
    storeOf(pid).update((d) => {
      const c = d.cycles.find((x) => x.id === id)!;
      c.signOffs.push(s);
      if (decision === 'approved') c.status = 'signed-off';
      c.updatedAt = now();
    });
    const c = releases.cycle(pid, id);
    const rel = (() => { try { return releases.getRelease(pid, c.releaseId); } catch { return undefined; } })();
    notifications.send({
      kind: 'signoff', projectId: pid, to: [c.owner, c.createdBy, rel?.createdBy, ...Object.values(c.assignees)], except: actor,
      title: `${c.name} ${decision === 'approved' ? (waived ? 'signed off with a waiver' : 'signed off') : 'rejected'}${rel ? ` (${rel.name})` : ''}`,
      body: `${decision === 'approved' ? 'Approved' : 'Rejected'} by ${actor}. Pass rate ${cur.evaluation.passRate ?? '–'}% · ${cur.evaluation.counts.failed} failed · ${cur.evaluation.counts.untested} untested.${comment ? `\n${comment}` : ''}`,
      link: link(pid, c.id),
    });
    emit(pid, c);
    return c;
  },
  reopen(pid: string, id: string, actor: string, reason?: unknown) {
    storeOf(pid).update((d) => {
      const c = d.cycles.find((x) => x.id === id);
      if (!c) throw new Error('Cycle not found');
      if (c.status !== 'signed-off') throw new Error('The cycle is open');
      c.status = 'open'; c.updatedAt = now();
      c.signOffs.push({ decision: 'reopened', by: actor, at: now(), comment: str(reason, 4000), waived: false });
    });
    const c = releases.cycle(pid, id);
    emit(pid, c);
    return c;
  },
};

// Runs started from a cycle feed it when they finish.
runs.onFinish((run) => {
  const r = run.request;
  if (!r.cycleId || !r.projectId) return;
  try { releases.applyRun(r.projectId, r.cycleId, run, run.request.actor ?? 'run'); }
  catch (e) { console.warn(`[cycles] ${(e as Error).message}`); }
});
