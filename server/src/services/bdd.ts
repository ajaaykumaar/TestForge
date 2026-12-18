/**
 * Cucumber assets per project and the Test validator.
 *
 *   framework/projects/<id>/features/<group>/<name>.feature   (rendered from the TC repository)
 *   framework/projects/<id>/steps/<name>.steps.ts             (project-specific step definitions)
 *   framework/bdd/steps/{common,web,mobile}/                  (shared step library)
 *
 * Validator checks (fast = in-process; deep adds TypeScript, generation and discovery):
 *   syntax · structure & tags · content hygiene · step bindings · step code · generate & discover
 */
import fs from 'node:fs';
import path from 'node:path';
import { FRAMEWORK_DIR } from '../config';
import { compileDefs, extractStepDefs, lintFeature, parseFeature, snippetFor, type GFeature, type Issue, type StepDef } from '../lib/gherkin';
import { bddgenCli, playwrightCli, runNode, typescriptCli } from '../lib/proc';
import { isMobile, type Project } from './projects';

const SEG_RE = /^[a-z0-9][a-z0-9-]{0,60}$/;
export const projectRoot = (pid: string) => path.join(FRAMEWORK_DIR, 'projects', pid);
const rel = (abs: string) => path.relative(FRAMEWORK_DIR, abs).split(path.sep).join('/');
const BDD_DIR = path.join(FRAMEWORK_DIR, 'bdd');

/** projects/<id>/features/<group>/<name>.feature, path-checked. */
export function featurePath(pid: string, group: string, name: string) {
  const g = slug(group), n = slug(name.replace(/\.feature$/, ''));
  if (!SEG_RE.test(g) || !SEG_RE.test(n)) throw new Error('Feature group and name must be kebab-case');
  const base = path.join(projectRoot(pid), 'features');
  const abs = path.join(base, g, `${n}.feature`);
  if (!abs.startsWith(base + path.sep)) throw new Error('Invalid path');
  return { abs, rel: rel(abs), group: g, name: n };
}
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'general';

function walk(dir: string, ext: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name), ext) : d.name.endsWith(ext) ? [path.join(dir, d.name)] : []));
}

/** A project-relative path from the client, resolved inside the project's features/steps tree only. */
export function safeProjectFile(pid: string, relPath: string, kind: 'features' | 'steps') {
  const base = path.join(projectRoot(pid), kind);
  const abs = path.resolve(FRAMEWORK_DIR, relPath);
  if (!abs.startsWith(base + path.sep) || !(kind === 'features' ? abs.endsWith('.feature') : abs.endsWith('.ts'))) throw new Error('File is outside this project');
  return abs;
}

// ── Files ───────────────────────────────────────────────────────────
export const bdd = {
  ensureProject(p: Project) {
    for (const d of ['features', 'steps']) fs.mkdirSync(path.join(projectRoot(p.id), d), { recursive: true });
  },
  listFeatures(pid: string) {
    return walk(path.join(projectRoot(pid), 'features'), '.feature').map((abs) => {
      const st = fs.statSync(abs);
      const parsed = parseFeature(fs.readFileSync(abs, 'utf8'));
      return { file: rel(abs), name: parsed.feature?.name ?? path.basename(abs), scenarios: parsed.feature?.scenarios.length ?? 0, ok: parsed.ok, bytes: st.size, updatedAt: st.mtime.toISOString() };
    });
  },
  readFile(pid: string, relPath: string, kind: 'features' | 'steps') { return fs.readFileSync(safeProjectFile(pid, relPath, kind), 'utf8'); },
  writeFeature(pid: string, group: string, name: string, text: string) {
    if (text.length > 300_000) throw new Error('Feature file too large');
    const p = featurePath(pid, group, name);
    fs.mkdirSync(path.dirname(p.abs), { recursive: true });
    const body = text.replace(/\r\n/g, '\n');
    // Unchanged content keeps its mtime, so a sync does not invalidate the last validation.
    if (!fs.existsSync(p.abs) || fs.readFileSync(p.abs, 'utf8') !== body) fs.writeFileSync(p.abs, body);
    return p;
  },
  deleteFile(pid: string, relPath: string, kind: 'features' | 'steps') { fs.rmSync(safeProjectFile(pid, relPath, kind), { force: true }); },
  listSteps(pid: string) {
    return walk(path.join(projectRoot(pid), 'steps'), '.ts').map((abs) => ({ file: rel(abs), defs: extractStepDefs(fs.readFileSync(abs, 'utf8'), rel(abs)).length, updatedAt: fs.statSync(abs).mtime.toISOString() }));
  },
  writeSteps(pid: string, name: string, code: string) {
    const n = slug(name.replace(/\.steps\.ts$|\.ts$/, ''));
    const abs = path.join(projectRoot(pid), 'steps', `${n}.steps.ts`);
    const issues = stepCodeLint(code);
    if (issues.some((i) => i.level === 'error')) return { ok: false, file: rel(abs), issues };
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, code.replace(/\r\n/g, '\n'));
    invalidate(pid);
    return { ok: true, file: rel(abs), issues };
  },

  /** Every step definition visible to the project (shared library first). Cached by file mtimes. */
  catalogue(p: Project): StepDef[] {
    const files = [
      ...walk(path.join(BDD_DIR, 'steps', 'common'), '.ts'),
      ...walk(path.join(BDD_DIR, 'steps', isMobile(p) ? 'mobile' : 'web'), '.ts'),
      ...walk(path.join(projectRoot(p.id), 'steps'), '.ts'),
    ];
    const key = files.map((f) => `${f}:${fs.statSync(f).mtimeMs}`).join('|');
    const hit = cache.get(p.id);
    if (hit && hit.key === key) return hit.defs;
    const defs = files.flatMap((f) => extractStepDefs(fs.readFileSync(f, 'utf8'), rel(f)));
    cache.set(p.id, { key, defs });
    return defs;
  },
};
const cache = new Map<string, { key: string; defs: StepDef[] }>();
const invalidate = (pid: string) => cache.delete(pid);

/** Step-definition code rules (static). */
export function stepCodeLint(code: string): Issue[] {
  const issues: Issue[] = [];
  const lineOf = (re: RegExp) => { const i = code.split('\n').findIndex((l) => re.test(l)); return i >= 0 ? i + 1 : undefined; };
  const add = (level: Issue['level'], rule: string, message: string, re?: RegExp) => issues.push({ level, rule, message, line: re ? lineOf(re) : undefined });
  if (!/from\s+['"](\.\.\/)+bdd\/fixtures['"]/.test(code)) add('error', 'bdd-import', "Import { Given, When, Then } from '../../../bdd/fixtures'");
  if (/waitForTimeout\s*\(|\bsetTimeout\s*\(|\bsleep\s*\(/.test(code)) add('error', 'no-hard-wait', 'Fixed waits are forbidden; use web-first assertions', /waitForTimeout|setTimeout|sleep\(/);
  if (/\.only\s*\(/.test(code)) add('error', 'no-only', '.only() is forbidden', /\.only\(/);
  if (/password\s*[:=]\s*['"][^'"]{4,}['"]/i.test(code)) add('error', 'no-secrets', 'Hard-coded password; read it from process.env (secrets vault)', /password\s*[:=]/i);
  if (/locator\(\s*['"](\/\/|xpath=)/.test(code)) add('warning', 'locator-strategy', 'Prefer getByRole/getByLabel/getByTestId over XPath', /xpath|locator\(\s*['"]\/\//);
  if (!/\b(Given|When|Then|Step)\(/.test(code)) add('error', 'no-steps', 'No step definitions found');
  return issues;
}

// ── Validator ──────────────────────────────────────────────────────
export type CheckStatus = 'pass' | 'fail' | 'warn' | 'skip';
export interface Check { id: string; label: string; status: CheckStatus; issues: Issue[]; detail?: string }
export interface StepReport { keyword: string; text: string; line: number; bound: 'ok' | 'undefined' | 'ambiguous'; defs: { file: string; line: number; pattern: string }[]; snippet?: string }
export interface FeatureValidation {
  file?: string; ok: boolean; errors: number; warnings: number; durationMs: number; checks: Check[];
  feature?: { name: string; tags: string[]; scenarios: { name: string; line: number; tags: string[]; steps: StepReport[] }[] };
}

const CONTENT_RULES = new Set(['hardcoded-url', 'hardcoded-secret', 'hard-wait', 'technical-step']);
const status = (issues: Issue[]): CheckStatus => (issues.some((i) => i.level === 'error') ? 'fail' : issues.length ? 'warn' : 'pass');

/** Fast checks on feature text (no processes): syntax, structure/tags, content, bindings. */
export function validateFeatureText(p: Project, text: string, file?: string): FeatureValidation {
  const t0 = Date.now();
  const parsed = parseFeature(text);
  const checks: Check[] = [];
  const syntaxIssues: Issue[] = parsed.errors.map((e) => ({ level: 'error', rule: 'gherkin', message: e.message, line: e.line }));
  checks.push({ id: 'syntax', label: 'Gherkin syntax', status: status(syntaxIssues), issues: syntaxIssues });
  if (!parsed.ok || !parsed.feature) {
    for (const [id, label] of [['structure', 'Structure & tags'], ['content', 'Content hygiene'], ['binding', 'Step bindings']]) checks.push({ id, label, status: 'skip', issues: [], detail: 'Fix syntax first' });
    return finish(checks, t0, file);
  }
  const f = parsed.feature;
  const lint = lintFeature(f, { projectKey: p.key });
  checks.push({ id: 'structure', label: 'Structure & tags', status: status(lint.filter((i) => !CONTENT_RULES.has(i.rule))), issues: lint.filter((i) => !CONTENT_RULES.has(i.rule)) });
  checks.push({ id: 'content', label: 'Content hygiene', status: status(lint.filter((i) => CONTENT_RULES.has(i.rule))), issues: lint.filter((i) => CONTENT_RULES.has(i.rule)) });
  const { scenarios, issues: bindIssues } = bindSteps(p, f);
  checks.push({ id: 'binding', label: 'Step bindings', status: status(bindIssues), issues: bindIssues, detail: `${scenarios.reduce((n, s) => n + s.steps.length, 0)} steps checked against ${bdd.catalogue(p).length} definitions` });
  return finish(checks, t0, file, { name: f.name, tags: f.tags, scenarios });
}

/** Rewrites bare <placeholder>s to "placeholder" so they match {string}; quoted text is kept as written. */
export function placeholdersAsStrings(text: string): string {
  return text.split(/("[^"]*"|'[^']*')/).map((part, i) => (i % 2 ? part : part.replace(/<([\w-]+)>/g, '"$1"'))).join('');
}
/** Rewrites bare <placeholder>s to 0, so an outline value used as a number ("status should be <status>") matches {int}/{float}. */
export function placeholdersAsNumbers(text: string): string {
  return text.split(/("[^"]*"|'[^']*')/).map((part, i) => (i % 2 ? part : part.replace(/<([\w-]+)>/g, '0'))).join('');
}

function bindSteps(p: Project, f: GFeature) {
  const m = compileDefs(bdd.catalogue(p));
  const issues: Issue[] = m.invalid.map((x) => ({ level: 'error' as const, rule: 'invalid-expression', message: `${x.def.file}:${x.def.line} ${x.error}` }));
  const report = (st: GFeature['background'][number]): StepReport => {
    // Outline / runtime placeholders behave like strings, whether or not the author already quoted them.
    // Inside a quoted string ("/api/products/<pid>") the placeholder is already part of a string, so leave it.
    // A bare placeholder can also stand for a number; that reading is tried when the string reading binds nothing.
    let defs = m.match(placeholdersAsStrings(st.text));
    if (!defs.length && /<[\w-]+>/.test(st.text)) defs = m.match(placeholdersAsNumbers(st.text));
    const bound = defs.length === 1 ? 'ok' : defs.length ? 'ambiguous' : 'undefined';
    if (bound === 'undefined') issues.push({ level: 'error', rule: 'undefined-step', message: `No step definition matches "${st.keyword} ${st.text}"`, line: st.line });
    if (bound === 'ambiguous') issues.push({ level: 'error', rule: 'ambiguous-step', message: `"${st.text}" matches ${defs.length} definitions: ${defs.map((d) => `${d.file}:${d.line}`).join(', ')}`, line: st.line });
    return { keyword: st.keyword, text: st.text, line: st.line, bound, defs: defs.map((d) => ({ file: d.file, line: d.line, pattern: d.pattern })), snippet: bound === 'undefined' ? snippetFor(st) : undefined };
  };
  const bg = f.background.map(report);
  const scenarios = f.scenarios.map((s) => ({ name: s.name, line: s.line, tags: s.tags, steps: [...bg, ...s.steps.map(report)] }));
  return { scenarios, issues };
}

function finish(checks: Check[], t0: number, file?: string, feature?: FeatureValidation['feature']): FeatureValidation {
  const errors = checks.reduce((n, c) => n + c.issues.filter((i) => i.level === 'error').length, 0);
  const warnings = checks.reduce((n, c) => n + c.issues.filter((i) => i.level === 'warning').length, 0);
  return { file, ok: !checks.some((c) => c.status === 'fail'), errors, warnings, durationMs: Date.now() - t0, checks, feature };
}

// Deep checks spawn tsc / bddgen / playwright: one at a time per project.
const locks = new Map<string, Promise<unknown>>();
function serial<T>(pid: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(pid) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(pid, next);
  return next;
}
/** Placeholder target so generation and discovery have a project for mobile suites (nothing connects to it). */
const LIST_TARGET = (platform: string) => JSON.stringify([{ project: 'app-validate', name: 'Validator', platform, provider: 'local', server: 'http://127.0.0.1:4723', capabilities: {} }]);
export const bddEnv = (p: Project) => ({
  ...process.env, TF_BDD_PROJECT: p.id, TF_BDD_PLATFORM: isMobile(p) ? 'mobile' : 'web', BASE_URL: p.baseUrl || process.env.BASE_URL || '',
  ...(isMobile(p) ? { TF_APP_TARGETS: LIST_TARGET(p.platforms[0]) } : {}),
});
export { bddgenCli };

/** Project-wide deep checks: step code (lint + TypeScript), generation (bddgen) and discovery (playwright --list). */
export function deepValidate(p: Project): Promise<{ checks: Check[]; tests: { title: string; file: string; tags: string[] }[]; durationMs: number }> {
  return serial(p.id, async () => {
    const t0 = Date.now();
    const checks: Check[] = [];
    // Step code: static rules per project step file, then the TypeScript compiler over the framework.
    const stepIssues: Issue[] = [];
    for (const s of bdd.listSteps(p.id)) for (const i of stepCodeLint(fs.readFileSync(path.join(FRAMEWORK_DIR, s.file), 'utf8'))) stepIssues.push({ ...i, message: `${s.file}${i.line ? `:${i.line}` : ''} ${i.message}` });
    const tsc = await runNode(typescriptCli(), ['-p', 'tsconfig.json', '--noEmit', '--pretty', 'false'], { cwd: FRAMEWORK_DIR, timeoutMs: 180_000 });
    if (tsc.code !== 0) {
      const mine = new RegExp(`^(projects[\\\\/]${p.id}[\\\\/]|bdd[\\\\/])`);
      for (const l of tsc.stdout.split(/\r?\n/).filter((x) => mine.test(x))) stepIssues.push({ level: 'error', rule: 'typescript', message: l.trim() });
    }
    checks.push({ id: 'steps-code', label: 'Step-definition code', status: status(stepIssues), issues: stepIssues, detail: `${bdd.listSteps(p.id).length} project step file(s) + shared library, TypeScript strict` });
    // Generation: bddgen fails on undefined steps / bad syntax across all features.
    const gen = await runNode(bddgenCli(), ['test', '-c', 'playwright.bdd.config.ts'], { cwd: FRAMEWORK_DIR, env: bddEnv(p), timeoutMs: 180_000 });
    const genOut = (gen.stderr + gen.stdout).trim();
    const genIssues: Issue[] = gen.code === 0 ? [] : [{ level: 'error', rule: 'bddgen', message: genOut.split('\n').slice(0, 30).join('\n') || 'bddgen failed' }];
    checks.push({ id: 'generate', label: 'Generate test code (bddgen)', status: status(genIssues), issues: genIssues });
    let tests: { title: string; file: string; tags: string[] }[] = [];
    if (gen.code === 0) {
      const list = await runNode(playwrightCli(), ['test', '-c', 'playwright.bdd.config.ts', '--list', '--reporter=json'], { cwd: FRAMEWORK_DIR, env: bddEnv(p), timeoutMs: 180_000 });
      const listIssues: Issue[] = [];
      try {
        const json = JSON.parse(list.stdout);
        const walkSuites = (s: any, file = ''): void => {
          for (const spec of s.specs ?? []) tests.push({ title: spec.title, file: spec.file ?? file, tags: spec.tags ?? [] });
          for (const c of s.suites ?? []) walkSuites(c, s.file ?? file);
        };
        for (const s of json.suites ?? []) walkSuites(s);
        for (const e of json.errors ?? []) listIssues.push({ level: 'error', rule: 'discovery', message: String(e.message ?? e).split('\n').slice(0, 8).join('\n') });
      } catch { listIssues.push({ level: 'error', rule: 'discovery', message: (list.stderr || list.stdout).split('\n').slice(0, 12).join('\n') }); }
      if (!listIssues.length && !tests.length && bdd.listFeatures(p.id).length) listIssues.push({ level: 'error', rule: 'discovery', message: 'Playwright discovered 0 tests' });
      // De-duplicate across browser projects: --list reports each spec once per project in JSON.
      tests = [...new Map(tests.map((t) => [`${t.file}:${t.title}`, t])).values()];
      checks.push({ id: 'discover', label: 'Discover tests (playwright --list)', status: status(listIssues), issues: listIssues, detail: `${tests.length} runnable test(s)` });
    } else checks.push({ id: 'discover', label: 'Discover tests (playwright --list)', status: 'skip', issues: [], detail: 'Generation failed' });
    return { checks, tests, durationMs: Date.now() - t0 };
  });
}
