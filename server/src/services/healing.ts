/**
 * Self-healing for Cucumber scenarios.
 *
 *   1. Classify the failure (locator, text change, timing, assertion, environment).
 *   2. Propose a fix to the failing Gherkin step: rules first (closest accessible name in the failure's page snapshot),
 *      then AI when a provider is connected. Assertion mismatches are flagged as probable product bugs, never healed.
 *   3. A person approves; the test case is updated (new version), features re-sync and the case re-runs.
 *   4. The rerun verifies the fix; the change reaches the repository through the normal Raise PR gate.
 */
import fs from 'node:fs';
import { JsonStore } from '../lib/json-store';
import { compileDefs } from '../lib/gherkin';
import { completeWith, listProviders } from './ai';
import { bdd } from './bdd';
import { runs, type RunRec, type TestRec } from './runs';
import { testCases } from './testcases';
import type { Project } from './projects';
import path from 'node:path';
import { RUNS_DIR } from '../config';

export type FailureCategory = 'locator' | 'timing' | 'assertion' | 'environment' | 'unknown';
export interface HealProposal {
  id: string; projectId: string; runId: string; testId: string; tcId: string; title: string;
  status: 'proposed' | 'not-healable' | 'applied' | 'verified' | 'failed' | 'rejected' | 'reverted';
  category: FailureCategory; verdict: 'heal' | 'product-bug' | 'environment' | 'unknown';
  lineIndex: number; before: string; after?: string;
  rationale: string; confidence: number; engine: string; error: string;
  rerunId?: string; createdBy: string; createdAt: string; updatedAt: string;
}

const stores = new Map<string, JsonStore<{ seq: number; items: HealProposal[] }>>();
const storeOf = (pid: string) => {
  let s = stores.get(pid);
  if (!s) { s = new JsonStore(`healing-${pid}.json`, () => ({ seq: 0, items: [] })); stores.set(pid, s); }
  return s;
};

const tcOf = (t: TestRec) => t.tags.map((g) => /^@?([A-Z][A-Z0-9]*-TC-\d+)$/i.exec(g)?.[1]?.toUpperCase()).find(Boolean);
const failed = (t: TestRec) => t.state === 'done' && t.outcome !== 'flaky' && t.status !== 'passed' && t.status !== 'skipped' && t.outcome !== 'skipped';

export function categorize(error: string): FailureCategory {
  if (/net::ERR_|ECONNREFUSED|ENOTFOUND|socket hang up|5\d\d (Internal|Bad Gateway|Service Unavailable)|Target page, context or browser has been closed/i.test(error)) return 'environment';
  if (/waiting for (getBy|locator|\$)|strict mode violation|resolved to \d+ elements|element is not (visible|attached|enabled)|no element found|NoSuchElement|could not be located/i.test(error)) return 'locator';
  if (/expect\(.*\)\.(not\.)?to(HaveText|ContainText|HaveURL|HaveTitle|Equal|Be|HaveValue|HaveCount)|Expected( string| value)?:|Received( string| value)?:/i.test(error)) return 'assertion';
  if (/Timeout \d+ms exceeded/i.test(error)) return 'timing';
  return 'unknown';
}

/** Accessible names from Playwright's aria page snapshot (error-context.md). */
export function snapshotNames(md: string) {
  const yaml = /```yaml\n([\s\S]*?)```/.exec(md)?.[1] ?? md;
  const out: { role: string; name: string }[] = [];
  for (const line of yaml.split('\n')) {
    const m = /^\s*- (\w+)(?: "((?:[^"\\]|\\.)*)")?(?: \[[^\]]*\])*:?\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, role, name, rest] = m;
    if (name) out.push({ role, name: name.replace(/\\"/g, '"') });
    else if (role === 'text' || role === 'paragraph' || role === 'cell') { const t = rest.replace(/^"|"$/g, '').trim(); if (t) out.push({ role: 'text', name: t }); }
    else if (rest && !rest.startsWith('/url')) { const t = rest.replace(/^"|"$/g, '').trim(); if (t && !/^\[/.test(t)) out.push({ role, name: t }); }
  }
  return out;
}

function similarity(a: string, b: string) {
  a = a.toLowerCase().trim(); b = b.toLowerCase().trim();
  if (!a || !b) return 0;
  if (a === b) return 1;
  const d: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const tmp = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = tmp; }
  }
  const lev = 1 - d[b.length] / Math.max(a.length, b.length);
  const contains = b.includes(a) || a.includes(b) ? 0.8 : 0;
  return Math.max(lev, contains);
}

const ROLES_FOR: [RegExp, string[]][] = [
  [/\b(click|tap|press|open the menu|select the tab)\b/i, ['link', 'button', 'menuitem', 'tab', 'checkbox', 'radio', 'option']],
  [/\b(fill|type|enter|clear|select|choose|check|uncheck)\b/i, ['textbox', 'searchbox', 'combobox', 'spinbutton', 'checkbox', 'radio', 'listbox']],
  [/\bheading\b/i, ['heading']],
  [/\bsee|should\b/i, ['heading', 'text', 'link', 'button', 'cell', 'listitem', 'img', 'alert', 'status', 'dialog', 'paragraph']],
];

/** Rules healer: a quoted value in the failing step that is not on the page → the closest accessible name that is. */
export function ruleHeal(stepLine: string, names: { role: string; name: string }[]) {
  const roles = ROLES_FOR.find(([re]) => re.test(stepLine))?.[1];
  const pool = names.filter((n) => !roles || roles.includes(n.role));
  const quoted = [...stepLine.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((v) => !v.startsWith('/') && !/^<.*>$/.test(v));
  for (const v of quoted) {
    if (names.some((n) => n.name.toLowerCase() === v.toLowerCase())) continue;
    let best: { name: string; score: number } | null = null;
    for (const n of pool) { const s = similarity(v, n.name); if (!best || s > best.score) best = { name: n.name, score: s }; }
    if (best && best.score >= 0.6 && best.name.length <= 80) {
      return { after: stepLine.replace(`"${v}"`, `"${best.name}"`), rationale: `"${v}" is not on the page. The closest ${roles ? 'matching control' : 'text'} in the failure snapshot is "${best.name}" (similarity ${best.score.toFixed(2)}).`, confidence: Math.min(0.95, best.score) };
    }
  }
  return null;
}

function contextOf(run: RunRec, t: TestRec) {
  const at = t.attempts[t.attempts.length - 1];
  const error = at?.errors.map((e) => e.message).join('\n').slice(0, 4000) ?? '';
  const failingStep = at?.steps.find((s) => s.error && s.category === 'test.step')?.title ?? '';
  const ctxAtt = at?.attachments.find((a) => a.name === 'error-context' && a.path);
  let snapshot = '';
  if (ctxAtt?.path) {
    const p = path.resolve(ctxAtt.path);
    if (p.startsWith(path.resolve(RUNS_DIR)) && fs.existsSync(p)) snapshot = fs.readFileSync(p, 'utf8');
  }
  return { error, failingStep, snapshot };
}

const stripKeyword = (s: string) => s.replace(/^\s*(Given|When|Then|And|But|\*)\s+/, '');

export const healing = {
  list(pid: string) {
    // Reconcile verifications whose rerun finished while nobody was looking (or before a restart).
    const items = storeOf(pid).get().items;
    for (const h of items.filter((x) => x.status === 'applied' && x.rerunId)) {
      const r = runs.get(h.rerunId!);
      if (r && !['queued', 'running'].includes(r.status)) this.onRerun(pid, r);
    }
    return storeOf(pid).get().items;
  },

  /** Failed BDD tests in recent project runs whose case has not passed since. */
  candidates(pid: string) {
    const seen = new Set<string>();
    const out: { runId: string; testId: string; tcId: string; title: string; project: string; error: string; category: FailureCategory; at: number }[] = [];
    for (const r of runs.list(60, pid).filter((x) => x.request.bdd && !['queued', 'running'].includes(x.status))) {
      for (const t of Object.values(r.tests)) {
        const tc = tcOf(t);
        if (!tc || seen.has(tc)) continue;
        seen.add(tc);
        if (!failed(t)) continue;
        const err = t.attempts[t.attempts.length - 1]?.errors[0]?.message ?? '';
        out.push({ runId: r.id, testId: t.id, tcId: tc, title: t.title, project: t.project, error: err.split('\n')[0].slice(0, 200), category: categorize(err), at: r.finishedAt ?? r.createdAt });
      }
    }
    return out;
  },

  async analyse(p: Project, runId: string, testId: string, actor: string, provider?: string): Promise<HealProposal> {
    const run = runs.get(runId);
    if (!run || run.request.projectId !== p.id) throw new Error('Run not found in this project');
    const t = run.tests[testId];
    if (!t) throw new Error('Test not found in that run');
    const tcId = tcOf(t);
    if (!tcId) throw new Error('This scenario has no test-case id tag, so it cannot be healed in the repository');
    const tc = testCases.get(p.id, tcId);
    const { error, failingStep, snapshot } = contextOf(run, t);
    const category = categorize(error);
    let lineIndex = tc.gherkin.findIndex((l) => stripKeyword(l).trim() === stripKeyword(failingStep).trim());
    if (lineIndex < 0) lineIndex = tc.gherkin.findIndex((l) => failingStep && failingStep.includes(stripKeyword(l).trim()));
    const before = lineIndex >= 0 ? tc.gherkin[lineIndex] : '';
    const base = { projectId: p.id, runId, testId, tcId, title: tc.title, category, lineIndex, before, error: error.split('\n').slice(0, 6).join('\n'), createdBy: actor };

    let proposal: Omit<HealProposal, 'id' | 'createdAt' | 'updatedAt'>;
    if (category === 'environment') {
      proposal = { ...base, status: 'not-healable', verdict: 'environment', rationale: 'The application or network was unavailable. Check the environment and rerun; the test itself looks fine.', confidence: 0.8, engine: 'rules' };
    } else if (category === 'assertion' && !providerReady(provider)) {
      proposal = { ...base, status: 'not-healable', verdict: 'product-bug', rationale: 'An assertion failed: the app showed a different value than the scenario expects. This is usually a product bug. Log a defect rather than changing the expectation.', confidence: 0.7, engine: 'rules' };
    } else {
      const rule = before && snapshot ? ruleHeal(before, snapshotNames(snapshot)) : null;
      if (rule && (rule.confidence >= 0.75 || !providerReady(provider))) {
        proposal = { ...base, status: 'proposed', verdict: 'heal', after: rule.after, rationale: rule.rationale, confidence: rule.confidence, engine: 'rules' };
      } else if (providerReady(provider)) {
        proposal = await aiHeal(p, tc.gherkin, lineIndex, error, snapshot, base, provider);
      } else {
        proposal = { ...base, status: 'not-healable', verdict: 'unknown', rationale: snapshot ? 'No close match for the failing value on the page. Connect an AI account for deeper analysis, or fix the case by hand.' : 'No page snapshot was captured for this failure. Rerun with tracing, or fix the case by hand.', confidence: 0, engine: 'rules' };
      }
    }
    const now = new Date().toISOString();
    let rec!: HealProposal;
    storeOf(p.id).update((d) => { d.seq++; rec = { ...proposal, id: `heal-${d.seq}`, createdAt: now, updatedAt: now }; d.items.unshift(rec); d.items = d.items.slice(0, 500); });
    return rec;
  },

  /** Applies the proposed step, re-syncs features and re-runs the case to verify. */
  apply(p: Project, id: string, actor: string, after?: string) {
    const h = this.get(p.id, id);
    if (!['proposed', 'failed'].includes(h.status)) throw new Error(`Cannot apply a ${h.status} proposal`);
    const line = (after ?? h.after ?? '').trim();
    if (!line || h.lineIndex < 0) throw new Error('Nothing to apply');
    const m = compileDefs(bdd.catalogue(p));
    if (m.match(stripKeyword(line).replace(/(["'])<([\w-]+)>\1/g, '"$2"')).length !== 1) throw new Error('The new step does not match exactly one step definition');
    const tc = testCases.get(p.id, h.tcId);
    if (tc.gherkin[h.lineIndex]?.trim() !== h.before.trim()) throw new Error('The test case changed since this proposal was made. Analyse again.');
    const indent = /^\s*/.exec(tc.gherkin[h.lineIndex])?.[0] ?? '';
    const gherkin = tc.gherkin.map((l, i) => (i === h.lineIndex ? indent + line : l));
    testCases.update(p, tc.id, { ...tc, gherkin });
    testCases.sync(p);
    const src = runs.get(h.runId);
    const req = src ? { ...src.request, tcIds: [h.tcId], types: [], grep: undefined, retries: 0, label: `Heal verify · ${h.tcId}`, trigger: 'Self-healing', actor, projects: [src.tests[h.testId]?.project].filter(Boolean) as string[] } : null;
    const rerun = req ? runs.start(req) : null;
    this.patch(p.id, id, { status: 'applied', after: line, rerunId: rerun?.id });
    return { proposal: this.get(p.id, id), rerunId: rerun?.id };
  },

  reject(p: Project, id: string) { this.patch(p.id, id, { status: 'rejected' }); return this.get(p.id, id); },

  /** Puts the original step back (e.g. the verification failed and the old step was right after all). */
  revert(p: Project, id: string) {
    const h = this.get(p.id, id);
    if (!['applied', 'failed', 'verified'].includes(h.status) || !h.after) throw new Error('Only applied proposals can be reverted');
    const tc = testCases.get(p.id, h.tcId);
    if (tc.gherkin[h.lineIndex]?.trim() === h.after.trim()) {
      testCases.update(p, tc.id, { ...tc, gherkin: tc.gherkin.map((l, i) => (i === h.lineIndex ? l.replace(h.after!.trim(), h.before.trim()) : l)) });
      testCases.sync(p);
    }
    this.patch(p.id, id, { status: 'reverted' });
    return this.get(p.id, id);
  },

  onRerun(pid: string, run: RunRec) {
    const h = storeOf(pid).get().items.find((x) => x.rerunId === run.id && x.status === 'applied');
    if (!h) return;
    const ts = Object.values(run.tests).filter((t) => tcOf(t) === h.tcId);
    const ok = ts.length > 0 && ts.every((t) => t.status === 'passed' || t.outcome === 'flaky');
    this.patch(pid, h.id, { status: ok ? 'verified' : 'failed' });
  },

  get(pid: string, id: string) { const h = storeOf(pid).get().items.find((x) => x.id === id); if (!h) throw new Error('Proposal not found'); return h; },
  patch(pid: string, id: string, patch: Partial<HealProposal>) {
    storeOf(pid).update((d) => { const h = d.items.find((x) => x.id === id); if (h) Object.assign(h, patch, { updatedAt: new Date().toISOString() }); });
  },
  summary(pid: string) {
    const items = storeOf(pid).get().items;
    return { proposed: items.filter((h) => h.status === 'proposed').length, verified: items.filter((h) => h.status === 'verified').length, failed: items.filter((h) => h.status === 'failed').length };
  },
};

runs.onFinish((run) => { if (run.request.projectId && run.trigger === 'Self-healing') healing.onRerun(run.request.projectId, run); });

function providerReady(id?: string) {
  const list = listProviders();
  return id ? list.some((p) => p.id === id && p.ready) : list.some((p) => p.ready);
}

async function aiHeal(p: Project, gherkin: string[], lineIndex: number, error: string, snapshot: string, base: Omit<HealProposal, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'verdict' | 'rationale' | 'confidence' | 'engine'>, provider?: string): Promise<Omit<HealProposal, 'id' | 'createdAt' | 'updatedAt'>> {
  const patterns = [...new Set(bdd.catalogue(p).map((d) => d.pattern))].slice(0, 200);
  const system = 'You are a senior QA automation engineer who repairs failing Cucumber scenarios. You never hide product bugs: if the app behaves differently from the requirement, you say so instead of changing the expectation. Reply with JSON only.';
  const prompt = [
    'A Cucumber scenario failed. Decide whether the failing step should be updated (the UI changed: renamed label, moved control, new wording) or whether this is a product bug or an environment problem.',
    '', 'Scenario (failing line marked >>):', ...gherkin.map((l, i) => `${i === lineIndex ? '>> ' : '   '}${l}`),
    '', 'Error:', error.slice(0, 2500),
    '', 'Page accessibility snapshot at failure:', (/```yaml\n([\s\S]*?)```/.exec(snapshot)?.[1] ?? snapshot).slice(0, 12000) || '(none)',
    '', 'Available step patterns (the new line MUST match exactly one):', ...patterns.map((x) => `- ${x}`),
    '', 'Answer as JSON: {"verdict":"heal"|"product-bug"|"environment"|"unknown","lineIndex":number,"newLine":"Gherkin line with keyword","rationale":"one or two sentences","confidence":0..1}',
  ].join('\n');
  const { text } = await completeWith(provider, system, prompt);
  const json = /\{[\s\S]*\}/.exec(text ?? '')?.[0];
  let a: { verdict?: string; lineIndex?: number; newLine?: string; rationale?: string; confidence?: number } = {};
  try { a = JSON.parse(json ?? '{}'); } catch { /* fall through */ }
  const verdict = (['heal', 'product-bug', 'environment', 'unknown'].includes(a.verdict ?? '') ? a.verdict : 'unknown') as HealProposal['verdict'];
  const idx = Number.isInteger(a.lineIndex) && a.lineIndex! >= 0 && a.lineIndex! < gherkin.length ? a.lineIndex! : lineIndex;
  const newLine = String(a.newLine ?? '').trim();
  const m = compileDefs(bdd.catalogue(p));
  const binds = newLine && m.match(stripKeyword(newLine).replace(/(["'])<([\w-]+)>\1/g, '"$2"')).length === 1;
  const healable = verdict === 'heal' && binds && newLine !== gherkin[idx]?.trim();
  return {
    ...base, lineIndex: idx, before: gherkin[idx] ?? base.before,
    status: healable ? 'proposed' : 'not-healable', verdict: verdict === 'heal' && !binds ? 'unknown' : verdict,
    after: healable ? newLine : undefined,
    rationale: (a.rationale ?? 'No explanation returned.').slice(0, 600) + (verdict === 'heal' && !binds ? ' (The suggested step does not match the step library, so it was not proposed.)' : ''),
    confidence: Math.max(0, Math.min(1, Number(a.confidence) || 0)), engine: `ai:${provider ?? 'default'}`,
  };
}
