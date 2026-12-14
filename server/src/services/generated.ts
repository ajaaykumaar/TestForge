/**
 * AI-generated specs: save → static guardrails → TypeScript type-check → `playwright --list`.
 * Files live in framework/tests/generated/<STORY-KEY>/<name>.spec.ts and are never written
 * anywhere else. Validation results are returned to the UI / MCP so the AI can self-correct.
 */
import fs from 'node:fs';
import path from 'node:path';
import { FRAMEWORK_DIR, GENERATED_DIR } from '../config';
import { runNode, typescriptCli } from '../lib/proc';
import { invalidateCatalog, listFiles } from './catalog';

export const STORY_KEY_RE = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/;
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,60}$/;

export interface Issue { level: 'error' | 'warning'; rule: string; message: string; line?: number }
export interface ValidationResult {
  ok: boolean;
  file: string;
  issues: Issue[];
  tests: { title: string; line: number; tags: string[]; projects: string[] }[];
}

const FRAMEWORK_MODULES = ['fixtures', 'utils', 'api', 'config', 'pages', 'components'];

export function generatedPath(storyKey: string, name: string) {
  if (!STORY_KEY_RE.test(storyKey)) throw new Error('storyKey must look like CHK-101');
  const clean = name.toLowerCase().replace(/\.spec\.ts$/, '').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!NAME_RE.test(clean)) throw new Error('name must be kebab-case, e.g. promo-codes');
  const abs = path.join(GENERATED_DIR, storyKey, `${clean}.spec.ts`);
  if (!abs.startsWith(GENERATED_DIR + path.sep)) throw new Error('Invalid path');
  return { abs, rel: path.relative(FRAMEWORK_DIR, abs).split(path.sep).join('/') };
}

/** Strips markdown fences AIs often wrap code in and fixes import depth for the story folder. */
export function normaliseSource(source: string) {
  let code = source.replace(/\r\n/g, '\n').trim();
  const fence = code.match(/^```(?:ts|typescript)?\n([\s\S]*?)\n```$/);
  if (fence) code = fence[1];
  const modules = FRAMEWORK_MODULES.join('|');
  code = code.replace(new RegExp(`(from\\s+['"])(?:\\.\\./)+(${modules})(/[^'"]*)?(['"])`, 'g'), (_m, a, mod, rest = '', q) => `${a}../../../${mod}${rest}${q}`);
  return code + '\n';
}

export function staticChecks(code: string, storyKey: string): Issue[] {
  const issues: Issue[] = [];
  const lineOf = (re: RegExp) => { const i = code.split('\n').findIndex((l) => re.test(l)); return i >= 0 ? i + 1 : undefined; };
  const err = (rule: string, message: string, re?: RegExp) => issues.push({ level: 'error', rule, message, line: re ? lineOf(re) : undefined });
  const warn = (rule: string, message: string, re?: RegExp) => issues.push({ level: 'warning', rule, message, line: re ? lineOf(re) : undefined });

  if (!/from\s+['"](\.\.\/)+fixtures['"]/.test(code)) err('framework-import', "Import { test, expect } from '../../fixtures' (not '@playwright/test')");
  if (/from\s+['"]@playwright\/test['"]/.test(code) && /\bimport\s*\{[^}]*\btest\b/.test(code)) err('framework-import', "Do not import `test` from '@playwright/test'; use the framework fixtures", /@playwright\/test/);
  if (/waitForTimeout\s*\(/.test(code)) err('no-hard-wait', 'page.waitForTimeout() is forbidden; use web-first assertions', /waitForTimeout/);
  if (/\bsetTimeout\s*\(|\bsleep\s*\(/.test(code)) err('no-hard-wait', 'setTimeout/sleep is forbidden in specs', /setTimeout|sleep\(/);
  if (/\btest\.only\s*\(|\bdescribe\.only\s*\(/.test(code)) err('no-only', 'test.only / describe.only would block CI (forbidOnly)', /\.only\(/);
  if (/https?:\/\/(?!localhost)[^'"\s]+/.test(code)) warn('no-hardcoded-url', 'Use relative paths; baseURL comes from the selected environment', /https?:\/\//);
  if (/password\s*[:=]\s*['"][^'"]{4,}['"]/i.test(code)) err('no-secrets', 'Hard-coded password; use env.credentials or factories', /password\s*[:=]/i);
  if (/\.\$\(|\.\$\$\(|locator\(\s*['"](\/\/|xpath=)/.test(code)) warn('locator-strategy', 'Prefer pm page objects or getByRole/getByTestId over raw CSS/XPath', /\.\$\(|xpath/);
  if (!/\btest\s*\(/.test(code)) err('no-tests', 'No test() declarations found');
  if (!/@(smoke|sanity|e2e|regression|api|visual|a11y|perf|security|crossbrowser|integration|health)\b/.test(code)) err('type-tag', 'Add at least one type tag (@smoke, @e2e, @regression, ...)');
  if (!new RegExp(`@story-${storyKey}\\b`).test(code)) warn('traceability', `Add the @story-${storyKey} tag (plus @sprint-*/@epic-*) so the spec is traceable and runnable per story`);
  if (!/annotation\s*:\s*\{\s*type:\s*['"]TC['"]/.test(code)) warn('test-case-id', "Add annotation: { type: 'TC', description: 'TC-####' } to each test");
  return issues;
}

async function typeCheck(rel: string): Promise<Issue[]> {
  const res = await runNode(typescriptCli(), ['-p', 'tsconfig.json', '--pretty', 'false'], { cwd: FRAMEWORK_DIR, timeoutMs: 120_000 });
  if (res.code === 0) return [];
  const mine = rel.replace(/\//g, '[\\\\/]');
  return res.stdout.split(/\r?\n/)
    .filter((l) => new RegExp('^' + mine + '\\(').test(l))
    .map((l) => {
      const m = l.match(/\((\d+),\d+\): error (TS\d+): (.*)$/);
      return { level: 'error' as const, rule: m?.[2] ?? 'typescript', message: m?.[3] ?? l, line: m ? Number(m[1]) : undefined };
    });
}

export async function validate(rel: string, storyKey: string): Promise<ValidationResult> {
  const abs = path.join(FRAMEWORK_DIR, rel);
  const code = fs.readFileSync(abs, 'utf8');
  const issues = [...staticChecks(code, storyKey), ...(await typeCheck(rel))];
  const listed = await listFiles([rel]);
  for (const e of listed.errors) issues.push({ level: 'error', rule: 'playwright-list', message: e.split('\n').slice(0, 6).join('\n') });
  if (!listed.errors.length && listed.tests.length === 0) issues.push({ level: 'error', rule: 'playwright-list', message: 'Playwright discovered 0 tests in this file' });
  invalidateCatalog();
  return {
    ok: !issues.some((i) => i.level === 'error'),
    file: rel,
    issues,
    tests: listed.tests.map((t) => ({ title: t.titlePath.join(' › '), line: t.line, tags: t.tags, projects: t.projects })),
  };
}

export async function saveSpec(input: { storyKey: string; name: string; source: string; overwrite?: boolean }) {
  const { abs, rel } = generatedPath(input.storyKey, input.name);
  if (fs.existsSync(abs) && !input.overwrite) throw new Error(`${rel} already exists (pass overwrite: true to replace it)`);
  if (input.source.length > 200_000) throw new Error('Spec is too large (200 KB max)');
  const code = normaliseSource(input.source);
  // Cheap guardrails first: a rejected spec never touches the test tree.
  const pre = staticChecks(code, input.storyKey);
  if (pre.some((i) => i.level === 'error')) return { ok: false, file: rel, issues: pre, tests: [], saved: false };

  const previous = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : undefined;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, code);
  const result = await validate(rel, input.storyKey);
  if (!result.ok) {
    // Roll back so a broken file can't break discovery for the whole suite or slip into a PR.
    if (previous !== undefined) fs.writeFileSync(abs, previous); else fs.rmSync(abs, { force: true });
    invalidateCatalog();
  }
  return { ...result, saved: result.ok };
}

/** Re-validates every generated spec of a story; used as a gate before raising a PR. */
export async function validateStory(storyKey: string) {
  const files = storyFiles(storyKey);
  const results: ValidationResult[] = [];
  for (const f of files) results.push(await validate(f.rel, storyKey));
  return results;
}

export function listGenerated() {
  if (!fs.existsSync(GENERATED_DIR)) return [];
  return fs.readdirSync(GENERATED_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && STORY_KEY_RE.test(d.name))
    .map((d) => ({
      storyKey: d.name,
      files: fs.readdirSync(path.join(GENERATED_DIR, d.name)).filter((f) => f.endsWith('.spec.ts')).map((f) => {
        const abs = path.join(GENERATED_DIR, d.name, f);
        return { file: path.relative(FRAMEWORK_DIR, abs).split(path.sep).join('/'), bytes: fs.statSync(abs).size, updatedAt: fs.statSync(abs).mtime.toISOString() };
      }),
    }));
}

export function readGenerated(rel: string) {
  const abs = path.join(FRAMEWORK_DIR, rel);
  if (!abs.startsWith(GENERATED_DIR + path.sep)) throw new Error('Only generated specs can be read here');
  return fs.readFileSync(abs, 'utf8');
}

export function deleteGenerated(rel: string) {
  const abs = path.join(FRAMEWORK_DIR, rel);
  if (!abs.startsWith(GENERATED_DIR + path.sep) || !abs.endsWith('.spec.ts')) throw new Error('Only generated specs can be deleted');
  fs.rmSync(abs, { force: true });
  invalidateCatalog();
}

export function storyFiles(storyKey: string) {
  const dir = path.join(GENERATED_DIR, storyKey);
  if (!STORY_KEY_RE.test(storyKey) || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.spec.ts')).map((f) => ({
    rel: `tests/generated/${storyKey}/${f}`,
    content: fs.readFileSync(path.join(dir, f), 'utf8'),
  }));
}
