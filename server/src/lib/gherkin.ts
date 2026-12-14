/**
 * Gherkin + step-binding helpers (pure, unit-tested). Used by the Test validator, the AI generator
 * (step catalogue in the prompt) and the exporters.
 */
import { AstBuilder, GherkinClassicTokenMatcher, Parser } from '@cucumber/gherkin';
import { IdGenerator } from '@cucumber/messages';
import { CucumberExpression, ParameterTypeRegistry, RegularExpression } from '@cucumber/cucumber-expressions';

export interface GStep { keyword: string; kind: 'context' | 'action' | 'outcome' | 'conjunction' | 'unknown'; text: string; line: number; docString?: string; table?: string[][] }
export interface GScenario { name: string; line: number; tags: string[]; steps: GStep[]; outline: boolean; examples: number }
export interface GFeature { name: string; description: string; line: number; tags: string[]; background: GStep[]; scenarios: GScenario[] }
export interface ParseResult { ok: boolean; errors: { line?: number; message: string }[]; feature?: GFeature }

const KIND: Record<string, GStep['kind']> = { Context: 'context', Action: 'action', Outcome: 'outcome', Conjunction: 'conjunction', Unknown: 'unknown' };

export function parseFeature(text: string): ParseResult {
  const parser = new Parser(new AstBuilder(IdGenerator.incrementing()), new GherkinClassicTokenMatcher());
  try {
    const doc = parser.parse(text);
    if (!doc.feature) return { ok: false, errors: [{ message: 'No "Feature:" found' }] };
    const f = doc.feature;
    const steps = (list: readonly any[]): GStep[] => list.map((s) => ({
      keyword: s.keyword.trim(), kind: KIND[s.keywordType] ?? 'unknown', text: s.text, line: s.location.line,
      docString: s.docString?.content, table: s.dataTable?.rows.map((r: any) => r.cells.map((c: any) => c.value)),
    }));
    const scenarios: GScenario[] = [];
    let background: GStep[] = [];
    const collect = (children: readonly any[], inherited: string[]) => {
      for (const c of children) {
        if (c.background) background = [...background, ...steps(c.background.steps)];
        if (c.rule) collect(c.rule.children, [...inherited, ...c.rule.tags.map((t: any) => t.name)]);
        if (c.scenario) {
          const s = c.scenario;
          scenarios.push({
            name: s.name, line: s.location.line, tags: [...inherited, ...s.tags.map((t: any) => t.name)], steps: steps(s.steps),
            outline: s.examples.length > 0, examples: s.examples.reduce((n: number, e: any) => n + e.tableBody.length, 0),
          });
        }
      }
    };
    collect(f.children, []);
    return { ok: true, errors: [], feature: { name: f.name, description: (f.description || '').trim(), line: f.location.line, tags: f.tags.map((t) => t.name), background, scenarios } };
  } catch (e) {
    const errs = (e as { errors?: { message: string; location?: { line: number } }[] }).errors;
    const list = errs?.length ? errs : [e as { message: string; location?: { line: number } }];
    return { ok: false, errors: list.map((x) => ({ line: x.location?.line, message: x.message.replace(/^\(\d+:\d+\):\s*/, '') })) };
  }
}

// ── Step definitions ──────────────────────────────────────────
export interface StepDef { keyword: string; pattern: string; regex: boolean; file: string; line: number }

/** Finds Given/When/Then/Step('…') and (/…/) definitions in TypeScript source. */
export function extractStepDefs(source: string, file: string): StepDef[] {
  const out: StepDef[] = [];
  const lineAt = (i: number) => source.slice(0, i).split('\n').length;
  const str = /\b(Given|When|Then|Step)\(\s*(['"`])((?:\\.|(?!\2)[^\\])*)\2/g;
  const rx = /\b(Given|When|Then|Step)\(\s*\/((?:\\.|[^/\\\n])+)\/[a-z]*\s*,/g;
  for (const m of source.matchAll(str)) out.push({ keyword: m[1], pattern: m[3].replace(/\\(['"`])/g, '$1'), regex: false, file, line: lineAt(m.index!) });
  for (const m of source.matchAll(rx)) out.push({ keyword: m[1], pattern: m[2], regex: true, file, line: lineAt(m.index!) });
  return out.sort((a, b) => a.line - b.line);
}

export interface Binding { step: GStep; matches: StepDef[] }
/** Compiles definitions once; returns a matcher for step text. Invalid expressions are reported, not thrown. */
export function compileDefs(defs: StepDef[]) {
  const registry = new ParameterTypeRegistry();
  const compiled: { def: StepDef; expr: CucumberExpression | RegularExpression }[] = [];
  const invalid: { def: StepDef; error: string }[] = [];
  for (const def of defs) {
    try { compiled.push({ def, expr: def.regex ? new RegularExpression(new RegExp(def.pattern), registry) : new CucumberExpression(def.pattern, registry) }); }
    catch (e) { invalid.push({ def, error: (e as Error).message.split('\n')[0] }); }
  }
  return {
    invalid,
    match: (text: string) => compiled.filter((c) => c.expr.match(text) !== null).map((c) => c.def),
  };
}

// ── Lint ──────────────────────────────────────────────────────
export interface Issue { level: 'error' | 'warning'; rule: string; message: string; line?: number }
export const TYPE_TAGS = ['smoke', 'sanity', 'regression', 'e2e', 'api', 'a11y', 'perf', 'security', 'visual', 'crossbrowser', 'integration', 'story', 'mobile'];

/** Structural + content rules a QA lead would enforce on every feature. */
export function lintFeature(f: GFeature, opts: { projectKey?: string } = {}): Issue[] {
  const issues: Issue[] = [];
  const err = (rule: string, message: string, line?: number) => issues.push({ level: 'error', rule, message, line });
  const warn = (rule: string, message: string, line?: number) => issues.push({ level: 'warning', rule, message, line });
  if (!f.name.trim()) err('feature-name', 'Feature needs a name', f.line);
  if (!f.scenarios.length) err('no-scenarios', 'Feature has no scenarios', f.line);
  const names = new Map<string, number>();
  const tcIds = new Map<string, number>();
  for (const s of f.scenarios) {
    const tags = [...f.tags, ...s.tags].map((t) => t.slice(1).toLowerCase());
    if (!s.name.trim()) err('scenario-name', 'Scenario needs a name', s.line);
    if (names.has(s.name)) err('duplicate-scenario', `Duplicate scenario name "${s.name}" (also line ${names.get(s.name)})`, s.line);
    names.set(s.name, s.line);
    const all = [...f.background, ...s.steps];
    if (!s.steps.length) err('empty-scenario', `"${s.name}" has no steps`, s.line);
    const effective = effectiveKinds(all);
    if (!effective.includes('outcome')) err('no-then', `"${s.name}" has no Then step: a test case must verify an outcome`, s.line);
    if (!effective.includes('action') && !tags.includes('api') && s.steps.length) warn('no-when', `"${s.name}" has no When step`, s.line);
    const firstOutcome = effective.indexOf('outcome');
    if (firstOutcome >= 0 && effective.slice(firstOutcome).includes('context')) warn('step-order', `"${s.name}": Given after Then; split into separate scenarios`, s.line);
    if (s.steps.length > 15) warn('scenario-length', `"${s.name}" has ${s.steps.length} steps; keep scenarios under 15 steps`, s.line);
    if (!tags.some((t) => TYPE_TAGS.includes(t))) err('type-tag', `"${s.name}" needs a test-type tag (@smoke, @regression, @e2e, …)`, s.line);
    const tc = tags.find((t) => /^[a-z][a-z0-9]*-tc-\d+$/.test(t));
    if (!tc) warn('tc-id', `"${s.name}" has no test case id tag (e.g. @${opts.projectKey ?? 'KEY'}-TC-0001); it cannot be traced`, s.line);
    else if (tcIds.has(tc)) err('duplicate-tc', `Test case id @${tc.toUpperCase()} is used twice`, s.line);
    else tcIds.set(tc, s.line);
    if (opts.projectKey && tc && !tc.startsWith(`${opts.projectKey.toLowerCase()}-tc-`)) warn('tc-prefix', `@${tc.toUpperCase()} does not use the project key ${opts.projectKey}`, s.line);
    if (s.outline && s.examples === 0) err('empty-examples', `Scenario Outline "${s.name}" has no example rows`, s.line);
    for (const st of s.steps) {
      if (/https?:\/\/(?!localhost)/.test(st.text)) warn('hardcoded-url', 'Use a path ("/checkout"); the base URL comes from the environment', st.line);
      if (/(password|passwd|secret|api[_ -]?key|token)\s*["']?\s*(with|is|=|:)\s*"[^"$<]{4,}"/i.test(st.text)) err('hardcoded-secret', 'Do not put credentials in features; use "${SECRET_NAME}" from the secrets vault', st.line);
      if (/\b(wait|sleep)\s+\d+\s*(s|sec|seconds|ms)?\b/i.test(st.text)) err('hard-wait', 'Fixed waits are forbidden; assert on what you are waiting for', st.line);
      if (/\b(xpath|css=|\/\/div|#[\w-]+\s*>)/i.test(st.text)) warn('technical-step', 'Steps should describe behaviour, not selectors', st.line);
    }
  }
  return issues;
}
/** Resolves And/But to the kind of the step before it. */
export function effectiveKinds(steps: GStep[]): GStep['kind'][] {
  let last: GStep['kind'] = 'context';
  return steps.map((s) => (s.kind === 'conjunction' || s.kind === 'unknown' ? last : (last = s.kind)));
}

// ── Render ───────────────────────────────────────────────────
export interface ScenarioInput { name: string; tags: string[]; steps: string[] /* "Given …" lines, may include doc strings/tables already indented */; description?: string }
/** Builds a feature file from scenarios (the TC repository is the source of truth; files are derived). */
export function renderFeature(input: { name: string; description?: string; tags?: string[]; background?: string[]; scenarios: ScenarioInput[] }): string {
  const tag = (t: string) => (t.startsWith('@') ? t : `@${t}`).replace(/\s+/g, '-');
  const lines: string[] = [];
  if (input.tags?.length) lines.push(input.tags.map(tag).join(' '));
  lines.push(`Feature: ${input.name}`);
  if (input.description) lines.push(...input.description.split('\n').map((l) => `  ${l.trim()}`));
  if (input.background?.length) { lines.push('', '  Background:', ...input.background.map((s) => `    ${s.trim()}`)); }
  for (const s of input.scenarios) {
    lines.push('');
    if (s.tags.length) lines.push(`  ${[...new Set(s.tags.map(tag))].join(' ')}`);
    const outline = s.steps.some((l) => /^\s*Examples:/i.test(l));
    lines.push(`  Scenario${outline ? ' Outline' : ''}: ${s.name}`);
    let inDoc = false;
    for (const st of s.steps) {
      const t = st.replace(/\s+$/, '');
      if (/^\s*"""/.test(t)) { inDoc = !inDoc; lines.push(`      ${t.trim()}`); continue; }
      if (inDoc) { lines.push(`      ${t.trimStart()}`); continue; }
      if (/^\s*Examples:/i.test(t)) lines.push('', `    ${t.trim()}`);
      else if (/^\s*\|/.test(t)) lines.push(`      ${t.trim()}`);
      else if (/^\s*"""/.test(t)) lines.push(`      ${t.trim()}`);
      else lines.push(`    ${t.trim()}`);
    }
  }
  return lines.join('\n') + '\n';
}

/** Cucumber-expression snippet for an undefined step (shown in the validator). */
export function snippetFor(step: GStep): string {
  let i = 0;
  const expr = step.text.replace(/"[^"]*"/g, () => { i++; return '{string}'; }).replace(/\b\d+\b/g, () => { i++; return '{int}'; });
  const args = Array.from({ length: i }, (_, n) => `arg${n + 1}`).join(', ');
  const kw = step.kind === 'outcome' ? 'Then' : step.kind === 'action' ? 'When' : 'Given';
  return `${kw}('${expr.replace(/'/g, "\\'")}', async ({ page }${args ? ', ' + args : ''}) => {\n  // TODO: implement\n});`;
}
