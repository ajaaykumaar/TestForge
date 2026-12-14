/**
 * Test case repository — the source of truth for a project's tests.
 *
 * A test case carries both views of the same test: the manual one (preconditions, steps with expected
 * results) and the automated one (Gherkin step lines). `sync()` renders every active case into
 * framework/projects/<id>/features/<feature>/<feature>.feature (grouped by `feature`), which the
 * validator checks, the runner executes and the PR delivers. Drafts are tagged @draft so a run can
 * exclude them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { JsonStore } from '../lib/json-store';
import { parseFeature, renderFeature } from '../lib/gherkin';
import { bdd, projectRoot, slug } from './bdd';
import { projects, isMobile, type Project } from './projects';

export const TC_STATUSES = ['draft', 'reviewed', 'approved', 'rejected', 'obsolete'] as const;
export const PRIORITIES = ['Critical', 'High', 'Medium', 'Low'] as const;
export type TcStatus = (typeof TC_STATUSES)[number];
export interface TcStep { action: string; expected: string }
export interface TestCase {
  id: string;
  projectId: string;
  title: string;
  description: string;
  type: string;                 // story | smoke | sanity | regression | e2e | api | a11y | perf | security | visual | …
  priority: (typeof PRIORITIES)[number];
  platforms: string[];          // web | android | ios
  feature: string;              // grouping → one .feature file
  storyKey?: string;
  epic?: string;
  requirementIds: string[];
  source: { kind: 'story' | 'document' | 'manual' | 'ai' | 'import'; ref?: string; label?: string };
  preconditions: string;
  steps: TcStep[];
  gherkin: string[];            // "Given …" lines (+ doc strings / tables / Examples)
  tags: string[];
  status: TcStatus;
  automation: 'automated' | 'manual' | 'not-automatable';
  assignee?: string;
  lastRun?: { runId: string; status: string; at: string };
  lastManual?: { result: 'pass' | 'fail' | 'blocked' | 'skipped'; at: string; by: string; defect?: string };
  createdBy: string; createdAt: string; updatedAt: string; version: number;
}

interface Store { seq: number; cases: TestCase[] }
const stores = new Map<string, JsonStore<Store>>();
const storeOf = (pid: string) => {
  let s = stores.get(pid);
  if (!s) { s = new JsonStore<Store>(`testcases-${pid}.json`, () => ({ seq: 0, cases: [] })); stores.set(pid, s); }
  return s;
};

const str = (v: unknown, max = 2000) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const GHERKIN_LINE = /^\s*(Given|When|Then|And|But|\*|Examples:|\||""")/;

/** Validates + normalises a TC patch (pure-ish; `p` gives defaults). */
export function normaliseCase(input: Record<string, any>, p: Project, prev?: TestCase): Omit<TestCase, 'id' | 'projectId' | 'createdBy' | 'createdAt' | 'updatedAt' | 'version'> {
  const pick = (k: string, d: any) => (input[k] !== undefined ? input[k] : d);
  const title = str(pick('title', prev?.title), 200);
  if (title.length < 4) throw new Error('Test case title is required.');
  const steps: TcStep[] = (Array.isArray(pick('steps', prev?.steps ?? [])) ? pick('steps', prev?.steps ?? []) : [])
    .map((s: any) => (typeof s === 'string' ? { action: str(s, 500), expected: '' } : { action: str(s?.action, 500), expected: str(s?.expected, 500) }))
    .filter((s: TcStep) => s.action).slice(0, 40);
  const gherkinIn = pick('gherkin', prev?.gherkin ?? []);
  const gherkin: string[] = (Array.isArray(gherkinIn) ? gherkinIn : String(gherkinIn).split('\n')).map((l: unknown) => String(l).replace(/\r/g, '').replace(/\s+$/, '')).filter((l: string) => l.trim()).slice(0, 80);
  let inDoc = false;
  const bad = gherkin.find((l) => { if (/^\s*"""/.test(l)) { inDoc = !inDoc; return false; } return !inDoc && !GHERKIN_LINE.test(l); });
  if (inDoc) throw new Error('Unclosed """ doc string in Gherkin');
  if (bad) throw new Error(`Gherkin line must start with Given/When/Then/And/But: "${bad.trim().slice(0, 60)}"`);
  const platforms = (pick('platforms', prev?.platforms ?? p.platforms) as string[]).filter((x) => (p.platforms as string[]).includes(x));
  const status = pick('status', prev?.status ?? 'draft');
  if (!TC_STATUSES.includes(status)) throw new Error('Unknown status');
  const priority = pick('priority', prev?.priority ?? 'Medium');
  if (!PRIORITIES.includes(priority)) throw new Error('Priority must be Critical, High, Medium or Low');
  const type = str(pick('type', prev?.type ?? 'regression'), 30).toLowerCase();
  const storyKey = str(pick('storyKey', prev?.storyKey ?? ''), 20).toUpperCase() || undefined;
  if (storyKey && !/^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/.test(storyKey)) throw new Error('Story key must look like SHOP-123');
  const automation = pick('automation', prev?.automation ?? (gherkin.length ? 'automated' : 'manual'));
  return {
    title, description: str(pick('description', prev?.description ?? ''), 4000), type, priority, platforms: platforms.length ? platforms : p.platforms,
    feature: str(pick('feature', prev?.feature ?? (storyKey || 'General')), 80) || 'General',
    storyKey, epic: str(pick('epic', prev?.epic ?? ''), 20).toUpperCase() || undefined,
    requirementIds: (pick('requirementIds', prev?.requirementIds ?? []) as unknown[]).map((x) => str(x, 40)).filter(Boolean).slice(0, 20),
    source: pick('source', prev?.source ?? { kind: 'manual' }),
    preconditions: str(pick('preconditions', prev?.preconditions ?? ''), 2000), steps, gherkin,
    tags: [...new Set((pick('tags', prev?.tags ?? []) as unknown[]).map((t) => str(t, 40).replace(/^@/, '').replace(/\s+/g, '-')).filter(Boolean))].slice(0, 20),
    status, automation: ['automated', 'manual', 'not-automatable'].includes(automation) ? automation : 'manual',
    assignee: str(pick('assignee', prev?.assignee ?? ''), 60) || undefined,
    lastRun: prev?.lastRun, lastManual: prev?.lastManual,
  };
}

/** Scenario tags for a case: type, TC id, story, priority, platforms, status. */
export function scenarioTags(tc: TestCase): string[] {
  return [
    `@${tc.id}`, `@${tc.type}`, ...(tc.storyKey ? [`@story-${tc.storyKey}`] : []), ...(tc.epic ? [`@epic-${tc.epic}`] : []),
    `@priority-${tc.priority.toLowerCase()}`, ...(tc.platforms.length === 1 && tc.platforms[0] !== 'web' ? [`@${tc.platforms[0]}`] : []),
    ...(tc.status === 'draft' ? ['@draft'] : []), ...tc.tags.map((t) => `@${t}`),
  ];
}

export const testCases = {
  list(pid: string) { return storeOf(pid).get().cases; },
  get(pid: string, id: string) { const c = this.list(pid).find((x) => x.id === id); if (!c) throw new Error('Test case not found'); return c; },

  create(p: Project, input: Record<string, any>, actor: string): TestCase {
    const n = normaliseCase(input, p);
    const now = new Date().toISOString();
    let tc!: TestCase;
    storeOf(p.id).update((d) => {
      d.seq++;
      tc = { ...n, id: `${p.key}-TC-${String(d.seq).padStart(4, '0')}`, projectId: p.id, createdBy: actor, createdAt: now, updatedAt: now, version: 1 };
      d.cases.push(tc);
    });
    return tc;
  },
  createMany(p: Project, inputs: Record<string, any>[], actor: string) {
    const out: TestCase[] = []; const errors: string[] = [];
    for (const i of inputs) { try { out.push(this.create(p, i, actor)); } catch (e) { errors.push(`${String(i.title ?? '?').slice(0, 60)}: ${(e as Error).message}`); } }
    return { created: out, errors };
  },
  update(p: Project, id: string, input: Record<string, any>): TestCase {
    const prev = this.get(p.id, id);
    const n = normaliseCase(input, p, prev);
    const next: TestCase = { ...prev, ...n, updatedAt: new Date().toISOString(), version: prev.version + 1 };
    storeOf(p.id).update((d) => { d.cases = d.cases.map((c) => (c.id === id ? next : c)); });
    return next;
  },
  /** Status/assignee/automation for many cases at once (review workflow). */
  bulk(p: Project, ids: string[], patch: { status?: TcStatus; assignee?: string; automation?: string; feature?: string }) {
    if (patch.status && !TC_STATUSES.includes(patch.status)) throw new Error('Unknown status');
    let n = 0;
    storeOf(p.id).update((d) => {
      for (const c of d.cases) if (ids.includes(c.id)) {
        if (patch.status) c.status = patch.status;
        if (patch.assignee !== undefined) c.assignee = patch.assignee || undefined;
        if (patch.automation) c.automation = patch.automation as TestCase['automation'];
        if (patch.feature) c.feature = str(patch.feature, 80);
        c.updatedAt = new Date().toISOString(); c.version++; n++;
      }
    });
    return { updated: n };
  },
  remove(pid: string, ids: string[]) {
    let n = 0;
    storeOf(pid).update((d) => { const before = d.cases.length; d.cases = d.cases.filter((c) => !ids.includes(c.id)); n = before - d.cases.length; });
    return { removed: n };
  },
  recordRun(pid: string, results: { tcId: string; status: string }[], runId: string) {
    const map = new Map(results.map((r) => [r.tcId, r.status]));
    storeOf(pid).update((d) => { for (const c of d.cases) if (map.has(c.id)) c.lastRun = { runId, status: map.get(c.id)!, at: new Date().toISOString() }; });
  },
  recordManual(pid: string, id: string, m: NonNullable<TestCase['lastManual']>) {
    storeOf(pid).update((d) => { const c = d.cases.find((x) => x.id === id); if (c) c.lastManual = m; });
  },

  /** Renders active, automated cases into feature files; removes files no case produces any more. */
  sync(p: Project) {
    bdd.ensureProject(p);
    const active = this.list(p.id).filter((c) => c.automation === 'automated' && c.gherkin.length && !['rejected', 'obsolete'].includes(c.status));
    const groups = new Map<string, TestCase[]>();
    for (const c of active) groups.set(c.feature, [...(groups.get(c.feature) ?? []), c]);
    const written = new Set<string>();
    for (const [feature, cases] of groups) {
      const text = `# Generated by TestForge from the test repository. Edit test cases in TestForge, not this file.\n` + renderFeature({
        name: feature, tags: [],
        scenarios: cases.sort((a, b) => a.id.localeCompare(b.id)).map((c) => ({ name: `${c.title}`, tags: scenarioTags(c), steps: c.gherkin })),
      });
      const f = bdd.writeFeature(p.id, slug(feature), slug(feature), text);
      written.add(path.normalize(f.abs));
    }
    const dir = path.join(projectRoot(p.id), 'features');
    const stale: string[] = [];
    const walk = (d: string) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const abs = path.join(d, e.name); if (e.isDirectory()) walk(abs); else if (e.name.endsWith('.feature') && !written.has(path.normalize(abs))) stale.push(abs); } };
    walk(dir);
    for (const s of stale) fs.rmSync(s, { force: true });
    return { features: groups.size, scenarios: active.length, removed: stale.length };
  },

  /** Imports scenarios from an existing .feature file (one TC per scenario). */
  importFeature(p: Project, text: string, actor: string, featureName?: string) {
    const parsed = parseFeature(text);
    if (!parsed.ok || !parsed.feature) throw new Error(`Feature does not parse: ${parsed.errors[0]?.message}`);
    const f = parsed.feature;
    const raw = text.split(/\r?\n/);
    const inputs = f.scenarios.map((s) => {
      const tags = [...f.tags, ...s.tags].map((t) => t.slice(1));
      const type = tags.find((t) => ['smoke', 'sanity', 'regression', 'e2e', 'api', 'a11y', 'perf', 'security', 'visual', 'story'].includes(t)) ?? 'regression';
      const story = tags.find((t) => t.startsWith('story-'))?.slice(6);
      const prio = tags.find((t) => t.startsWith('priority-'))?.slice(9);
      // Keep original lines (incl. doc strings / tables) from the scenario's first step to the next scenario/tag line.
      const start = s.steps[0]?.line ?? s.line + 1;
      const lines: string[] = [];
      for (let i = start - 1; i < raw.length; i++) {
        const l = raw[i];
        if (/^\s*(@|Scenario|Rule:|Feature:)/.test(l)) break;
        if (l.trim() && !/^\s*#/.test(l)) lines.push(l.trim());
      }
      return {
        title: s.name, type, storyKey: story?.toUpperCase(), feature: featureName || f.name, gherkin: lines, status: 'reviewed',
        priority: prio ? prio[0].toUpperCase() + prio.slice(1) : 'Medium', platforms: p.platforms,
        steps: s.steps.map((st) => ({ action: `${st.keyword} ${st.text}`, expected: '' })),
        tags: tags.filter((t) => !/^([a-z][a-z0-9]*-tc-\d+|tc-|story-|epic-|priority-|draft$|android$|ios$)/i.test(t) && t !== type), source: { kind: 'import', label: f.name },
      };
    });
    return this.createMany(p, inputs, actor);
  },

  summary(pid: string) {
    const cs = this.list(pid);
    const by = (k: keyof TestCase) => cs.reduce<Record<string, number>>((m, c) => { const v = String(c[k] ?? '—'); m[v] = (m[v] ?? 0) + 1; return m; }, {});
    return {
      total: cs.length, automated: cs.filter((c) => c.automation === 'automated').length, approved: cs.filter((c) => c.status === 'approved').length,
      byStatus: by('status'), byType: by('type'), byPriority: by('priority'),
      lastRun: cs.reduce<Record<string, number>>((m, c) => { const v = c.lastRun?.status ?? 'not run'; m[v] = (m[v] ?? 0) + 1; return m; }, {}),
    };
  },
};

/** One-time: existing hand-written features of the default project become repository cases. */
export function migrateSeedFeatures() {
  const p = projects.find('default');
  if (!p || testCases.list(p.id).length) return;
  for (const f of bdd.listFeatures(p.id)) {
    try { testCases.importFeature(p, bdd.readFile(p.id, f.file, 'features'), 'migration'); } catch (e) { console.warn('[testcases] could not import', f.file, (e as Error).message); }
  }
  testCases.sync(p);
}
export { isMobile };
