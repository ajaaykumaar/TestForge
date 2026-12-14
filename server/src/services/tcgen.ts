/**
 * AI test case generation: story-wise, from requirement documents, or by type of testing (smoke,
 * sanity, regression, …) for an area of the app. Every case comes back with both a manual view and
 * Gherkin steps written against the project's step catalogue; scenarios that do not bind get one
 * repair round (the model may also propose project step definitions, which are linted before saving).
 */
import { completeWith } from './ai';
import { parseAiJson } from './testplans';
import { bdd, validateFeatureText } from './bdd';
import { renderFeature } from '../lib/gherkin';
import { testCases, scenarioTags, type TestCase } from './testcases';
import { workItems } from './workitems';
import { testPlans } from './testplans';
import { isMobile, type Project } from './projects';

export const GEN_TYPES: Record<string, string> = {
  story: 'Acceptance tests for the story: every acceptance criterion gets at least one positive and one negative/edge case.',
  smoke: 'Smoke: 3–8 critical happy paths that prove the build is usable. No edge cases.',
  sanity: 'Sanity: narrow checks of the changed area after a fix or small release.',
  regression: 'Regression: broad coverage including negative, boundary, validation and error-handling cases.',
  e2e: 'End-to-end: complete user journeys across several pages/screens.',
  api: 'API: request/response checks (status codes, payload fields, error responses, auth).',
  a11y: 'Accessibility: keyboard paths, labels, focus order, WCAG 2.1 AA checks.',
  security: 'Security: authorisation (role/ownership), input validation, session handling, sensitive data exposure.',
  perf: 'Performance: page/screen load budgets and heavy flows.',
  visual: 'Visual: key layouts and states that must not change unexpectedly.',
  crossbrowser: 'Cross-browser: behaviour that differs between engines (forms, dates, uploads, layout).',
  integration: 'Integration: UI and backend/services agree (data created in one is visible in the other).',
};

export interface GenerateRequest {
  mode: 'story' | 'document' | 'area';
  storyKeys?: string[];
  testPlanId?: string;
  text?: string;           // area description or pasted requirements
  types: string[];
  feature?: string;
  maxCases?: number;
  provider?: string;
  platforms?: string[];
}

const SYSTEM = `You are a principal QA engineer with decades of experience in test design (equivalence partitioning,
boundary values, decision tables, state transitions, error guessing) and BDD. You write precise, independent,
deterministic test cases. You never invent UI that the context does not imply; when unsure, prefer behaviour
visible to a user. Reply with JSON only, no prose, no markdown fences.`;

function contextFor(p: Project, req: GenerateRequest) {
  const parts: string[] = [];
  if (req.mode === 'story') {
    for (const key of req.storyKeys ?? []) {
      const s = workItems.get(key);
      if (!s) throw new Error(`Story ${key} is not imported. Import it from the Backlog first.`);
      parts.push(`STORY ${s.key}${s.epic ? ` (epic ${s.epic})` : ''}: ${s.title}\n${s.description ?? ''}\nAcceptance criteria:\n${s.criteria || '(none given; derive from the description)'}`);
    }
    if (!parts.length) throw new Error('Choose at least one story.');
  } else if (req.mode === 'document') {
    if (req.testPlanId) {
      const tp = testPlans.get(req.testPlanId);
      const reqs = tp.analysis.requirements.slice(0, 80).map((r) => `${r.id} [${r.priority}] ${r.text}`).join('\n');
      parts.push(`REQUIREMENTS DOCUMENT "${tp.doc.name}" (${tp.analysis.docType}):\n${reqs}`);
    } else if (req.text) parts.push(`REQUIREMENTS:\n${req.text.slice(0, 24_000)}`);
    else throw new Error('Upload a document or paste requirements.');
  } else {
    if (!req.text?.trim()) throw new Error('Describe the area / feature to test.');
    parts.push(`AREA UNDER TEST:\n${req.text.slice(0, 8000)}`);
  }
  return parts.join('\n\n---\n\n');
}

function prompt(p: Project, req: GenerateRequest, catalogue: string[]) {
  const mobile = isMobile(p);
  const types = req.types.length ? req.types : ['regression'];
  return `PROJECT: ${p.name} — ${p.description || 'no description'}
APP TYPE: ${mobile ? `mobile app (${p.platforms.join(' + ')}), automated with Appium` : `web app at ${p.baseUrl}, automated with Playwright`}
TYPES OF TESTING REQUESTED:
${types.map((t) => `- ${t}: ${GEN_TYPES[t] ?? t}`).join('\n')}
MAXIMUM TEST CASES: ${Math.min(60, req.maxCases ?? 20)}

${contextFor(p, req)}

STEP CATALOGUE — Gherkin steps MUST match one of these Cucumber expressions exactly ({string} = "quoted text", {int} = number, {word} = one word such as button/link/heading):
${catalogue.join('\n')}
Use "\${SECRET_NAME}" for credentials (never literal passwords) and relative paths ("/checkout"), never full URLs.
${mobile ? 'Mobile: refer to elements by accessibility id or visible text.' : 'Web: refer to elements by visible text, label or role name.'}

Return JSON:
{"feature":"<short feature/module name>","testCases":[{"title":"<imperative, specific>","type":"<one of the requested types>","priority":"Critical|High|Medium|Low",
"storyKey":"<story key or empty>","requirementIds":["REQ-1"],"preconditions":"<state/data needed>",
"steps":[{"action":"<what the tester does>","expected":"<observable result>"}],
"gherkin":["Given …","When …","Then …","And …"],"tags":["negative","boundary"]}],
"stepDefinitions":"<optional TypeScript for steps you need that are NOT in the catalogue, importing { Given, When, Then, expect } from '../../../bdd/fixtures'; otherwise empty>"}`;
}

const asInputs = (data: any, req: GenerateRequest, p: Project) => (Array.isArray(data?.testCases) ? data.testCases : []).slice(0, 60).map((c: any) => ({
  title: c?.title, type: req.types.includes(c?.type) ? c.type : req.types[0] ?? 'regression', priority: c?.priority,
  storyKey: c?.storyKey || (req.storyKeys?.length === 1 ? req.storyKeys[0] : undefined), epic: req.storyKeys?.length ? workItems.get(c?.storyKey || req.storyKeys[0])?.epic : undefined,
  requirementIds: Array.isArray(c?.requirementIds) ? c.requirementIds : [], preconditions: c?.preconditions, steps: c?.steps, gherkin: c?.gherkin, tags: c?.tags,
  feature: req.feature || data?.feature || 'General', platforms: req.platforms?.length ? req.platforms : p.platforms, status: 'draft', automation: 'automated',
  source: { kind: req.mode === 'story' ? 'story' : req.mode === 'document' ? 'document' : 'ai', ref: req.testPlanId ?? req.storyKeys?.join(','), label: req.mode },
}));

/** Bind-checks drafts (as unsaved TCs) and returns undefined/ambiguous steps per title. */
function bindProblems(p: Project, drafts: any[]) {
  const problems: string[] = [];
  drafts.forEach((d, i) => {
    if (!Array.isArray(d.gherkin) || !d.gherkin.length) return;
    const fake = { id: `${p.key}-TC-${9000 + i}`, type: d.type, priority: 'Medium', platforms: p.platforms, status: 'draft', tags: [] } as unknown as TestCase;
    const text = renderFeature({ name: 'Check', scenarios: [{ name: String(d.title ?? `case ${i}`), tags: scenarioTags(fake), steps: d.gherkin }] });
    const v = validateFeatureText(p, text);
    for (const c of v.checks) for (const iss of c.issues) if (iss.level === 'error' && c.id !== 'structure') problems.push(`"${d.title}": ${iss.message}`);
  });
  return problems;
}

export async function generateCases(p: Project, req: GenerateRequest, actor: string) {
  const catalogue = bdd.catalogue(p).map((d) => `${d.keyword}: ${d.regex ? `/${d.pattern}/` : d.pattern}`);
  const notes: string[] = [];
  const first = await completeWith(req.provider, SYSTEM, prompt(p, req, catalogue));
  let data = parseAiJson(first.text);
  let drafts = asInputs(data, req, p);
  if (!drafts.length) throw new Error(`${first.providerName} returned no usable test cases. Try again or add more context.`);

  // Custom steps proposed by the model: lint + save before binding, so they count.
  const saveSteps = (code: unknown) => {
    const c = String(code ?? '').trim();
    if (c.length < 20) return;
    const r = bdd.writeSteps(p.id, `ai-${(data?.feature || 'general').toLowerCase()}`, c);
    notes.push(r.ok ? `Saved AI step definitions to ${r.file}; review them in the Validate page.` : `Rejected AI step definitions: ${r.issues.map((i) => i.message).join('; ')}`);
  };
  saveSteps(data?.stepDefinitions);

  let problems = bindProblems(p, drafts);
  if (problems.length) {
    const repair = await completeWith(req.provider, SYSTEM, `${prompt(p, req, catalogue)}

Your previous answer had these problems:
${problems.slice(0, 40).join('\n')}

Return the full corrected JSON (same shape). Use only catalogue steps, or add the missing ones to "stepDefinitions".`).catch((e) => { notes.push(`Repair round failed: ${e.message}`); return null; });
    if (repair) {
      const d2 = parseAiJson(repair.text);
      const drafts2 = asInputs(d2, req, p);
      if (drafts2.length) { data = d2; drafts = drafts2; saveSteps(d2?.stepDefinitions); }
      problems = bindProblems(p, drafts);
    }
  }
  if (problems.length) notes.push(`${problems.length} step(s) still need attention; they are flagged in the validator.`);
  const { created, errors } = testCases.createMany(p, drafts, actor);
  if (errors.length) notes.push(...errors.map((e) => `Skipped: ${e}`));
  testCases.sync(p);
  return { provider: first.providerName, feature: data?.feature, created, notes, unresolved: problems.length };
}

/** No AI configured: turns a rules-based test plan into manual draft cases (no Gherkin). */
export function casesFromTestPlan(p: Project, testPlanId: string, actor: string, feature?: string, platforms?: string[]) {
  const tp = testPlans.get(testPlanId);
  const inputs = tp.analysis.cases.slice(0, 200).map((c) => ({
    title: c.title, type: 'regression', priority: c.priority, requirementIds: [c.requirementId], preconditions: c.preconditions === '—' ? '' : c.preconditions,
    steps: c.steps.map((s, i, all) => ({ action: s, expected: i === all.length - 1 ? c.expected : '' })), gherkin: [], automation: 'manual', status: 'draft',
    tags: c.tags.map((t) => t.replace(/^@/, '')).filter((t) => t !== 'regression'), feature: feature || tp.analysis.title || tp.doc.name,
    platforms: platforms?.length ? platforms : p.platforms, source: { kind: 'document', ref: tp.id, label: tp.doc.name },
  }));
  return testCases.createMany(p, inputs, actor);
}
