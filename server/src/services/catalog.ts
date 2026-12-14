/**
 * Test catalog: `playwright test --list --reporter=json` turned into a flat list of specs with
 * tags, test-case ids and projects, plus sprint/epic/story traceability and per-type counts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { FRAMEWORK_DIR, TYPE_TAGS } from '../config';
import { runNode, playwrightCli } from '../lib/proc';

export interface CatalogTest {
  id: string;
  title: string;
  titlePath: string[];
  file: string;
  line: number;
  tags: string[];
  tc?: string;
  projects: string[];
  sprint?: string;
  epic?: string;
  story?: string;
  generated: boolean;
}

export interface Catalog {
  generatedAt: string;
  tests: CatalogTest[];
  files: { file: string; folder: string; name: string; count: number; generated: boolean }[];
  typeCounts: Record<string, number>;
  workItems: { sprints: Record<string, number>; epics: Record<string, number>; stories: Record<string, number> };
  errors: string[];
}

let cache: Catalog | undefined;
let inflight: Promise<Catalog> | undefined;

export function invalidateCatalog() {
  cache = undefined;
}

export async function getCatalog(force = false): Promise<Catalog> {
  if (cache && !force) return cache;
  inflight ??= build().finally(() => { inflight = undefined; });
  cache = await inflight;
  return cache;
}

/** Lists tests for specific files only (used to validate a generated spec). */
export async function listFiles(files: string[]) {
  const { json, errors } = await listJson(files);
  return { tests: json ? flatten(json) : [], errors };
}

async function listJson(files: string[] = []) {
  const res = await runNode(playwrightCli(), ['test', '--list', '--reporter=json', ...files], {
    cwd: FRAMEWORK_DIR,
    env: { ...process.env, TF_STREAM: '0', FORCE_COLOR: '0' },
    timeoutMs: 120_000,
  });
  const start = res.stdout.indexOf('{');
  try {
    const json = JSON.parse(res.stdout.slice(start));
    const errors: string[] = (json.errors ?? []).map((e: { message?: string }) => (e.message ?? '').replace(/\u001b\[[0-9;]*m/g, ''));
    return { json, errors };
  } catch {
    return { json: undefined, errors: [res.stderr || res.stdout || 'playwright --list failed'] };
  }
}

interface JsonSuite { title: string; file?: string; specs?: JsonSpec[]; suites?: JsonSuite[] }
interface JsonSpec { id: string; title: string; file: string; line: number; tags?: string[]; tests: { projectName: string; annotations?: { type: string; description?: string }[] }[] }

function flatten(json: { suites?: JsonSuite[]; config?: { rootDir?: string } }): CatalogTest[] {
  const out = new Map<string, CatalogTest>();
  const walk = (suite: JsonSuite, trail: string[]) => {
    for (const spec of suite.specs ?? []) {
      const file = spec.file.replace(/\\/g, '/');
      const key = `${file}:${spec.line}:${spec.title}`;
      const tags = (spec.tags ?? []).map((t) => (t.startsWith('@') ? t : '@' + t));
      const existing = out.get(key);
      const projects = spec.tests.map((t) => t.projectName);
      if (existing) { existing.projects = [...new Set([...existing.projects, ...projects])]; continue; }
      const tc = spec.tests.flatMap((t) => t.annotations ?? []).find((a) => a.type === 'TC')?.description;
      const find = (p: string) => tags.find((t) => t.toLowerCase().startsWith(p))?.slice(p.length);
      out.set(key, {
        id: spec.id, title: spec.title, titlePath: [...trail, spec.title], file: 'tests/' + file, line: spec.line, tags, tc, projects,
        sprint: find('@sprint-') ? 'sprint-' + find('@sprint-') : undefined,
        epic: find('@epic-'), story: find('@story-'),
        generated: file.startsWith('generated/'),
      });
    }
    for (const child of suite.suites ?? []) walk(child, child.file ? trail : [...trail, child.title]);
  };
  for (const s of json.suites ?? []) walk(s, []);
  return [...out.values()].filter((t) => !t.file.endsWith('.setup.ts'));
}

async function build(): Promise<Catalog> {
  const { json, errors } = await listJson();
  const tests = json ? flatten(json) : [];
  const files = new Map<string, Catalog['files'][number]>();
  for (const t of tests) {
    const f = files.get(t.file) ?? { file: t.file, folder: path.posix.dirname(t.file) + '/', name: path.posix.basename(t.file), count: 0, generated: t.generated };
    f.count++;
    files.set(t.file, f);
  }
  const typeCounts = Object.fromEntries(Object.entries(TYPE_TAGS).map(([k, tag]) => [k, tests.filter((t) => t.tags.includes(tag)).length]));
  const tally = (pick: (t: CatalogTest) => string | undefined) =>
    tests.reduce<Record<string, number>>((acc, t) => { const k = pick(t); if (k) acc[k] = (acc[k] ?? 0) + 1; return acc; }, {});
  return {
    generatedAt: new Date().toISOString(),
    tests,
    files: [...files.values()].sort((a, b) => a.file.localeCompare(b.file)),
    typeCounts,
    workItems: { sprints: tally((t) => t.sprint), epics: tally((t) => t.epic), stories: tally((t) => t.story) },
    errors,
  };
}

/**
 * Extracts a readable step list for one test straight from source: `test.step(...)` titles and
 * `await` statements between the test's line and the next test declaration.
 */
export function extractSteps(file: string, line: number) {
  const abs = path.join(FRAMEWORK_DIR, file);
  if (!abs.startsWith(FRAMEWORK_DIR) || !fs.existsSync(abs)) return [];
  const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
  const steps: { line: number; command: string; target: string; meta: string }[] = [];
  for (let i = line; i < lines.length; i++) {
    const src = lines[i].trim();
    if (i > line && /^(test|setup)(\.(only|skip|fixme|fail))?\(/.test(src)) break;
    if (i > line && /^test\.describe/.test(src)) break;
    const step = src.match(/test\.step\(\s*['"`](.+?)['"`]/);
    if (step) { steps.push({ line: i + 1, command: 'step', target: step[1], meta: '' }); continue; }
    if (!src.startsWith('await ') && !src.startsWith('expect(') && !src.startsWith('expect.soft(')) continue;
    const body = src.replace(/^await\s+/, '').replace(/;$/, '');
    const m = body.match(/(?:\.|^)(\w+)\((.*)\)\s*$/);
    const command = body.startsWith('expect') ? 'expect' : m?.[1] ?? 'call';
    const meta = body.match(/timeout:\s*([\d_]+)/)?.[1] ? `timeout: ${body.match(/timeout:\s*([\d_]+)/)![1]}ms` : `L${i + 1}`;
    steps.push({ line: i + 1, command, target: body.length > 140 ? body.slice(0, 137) + '…' : body, meta });
  }
  return steps;
}
