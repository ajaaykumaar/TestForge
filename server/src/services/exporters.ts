/** Exports: test cases (CSV/XLSX/Markdown/Gherkin), script projects per tool (zip), Postman collections. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { FRAMEWORK_DIR } from '../config';
import { renderFeature } from '../lib/gherkin';
import { EXPORT_TARGETS, scaffold, type ExportTarget } from '../lib/export-templates';
import { bdd, slug } from './bdd';
import { scenarioTags, testCases, type TestCase } from './testcases';
import type { Project } from './projects';

export interface CaseFilter { ids?: string[]; status?: string[]; types?: string[]; includeDrafts?: boolean }
export function selectCases(p: Project, f: CaseFilter = {}) {
  return testCases.list(p.id).filter((c) => {
    if (f.ids?.length) return f.ids.includes(c.id); // an explicit selection wins
    if (['rejected', 'obsolete'].includes(c.status)) return false;
    if (f.includeDrafts === false && c.status === 'draft') return false;
    if (f.status?.length && !f.status.includes(c.status)) return false;
    if (f.types?.length && !f.types.includes(c.type)) return false;
    return true;
  });
}

const cell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const COLS: [string, (c: TestCase) => string][] = [
  ['ID', (c) => c.id], ['Title', (c) => c.title], ['Type', (c) => c.type], ['Priority', (c) => c.priority], ['Status', (c) => c.status],
  ['Automation', (c) => c.automation], ['Feature', (c) => c.feature], ['Story', (c) => c.storyKey ?? ''], ['Requirements', (c) => c.requirementIds.join(', ')],
  ['Platforms', (c) => c.platforms.join(', ')], ['Preconditions', (c) => c.preconditions],
  ['Steps', (c) => c.steps.map((s, i) => `${i + 1}. ${s.action}`).join('\n')], ['Expected results', (c) => c.steps.map((s, i) => (s.expected ? `${i + 1}. ${s.expected}` : '')).filter(Boolean).join('\n')],
  ['Gherkin', (c) => c.gherkin.join('\n')], ['Tags', (c) => c.tags.join(', ')], ['Last result', (c) => c.lastRun?.status ?? c.lastManual?.result ?? ''], ['Assignee', (c) => c.assignee ?? ''],
];

export function casesCsv(cases: TestCase[]) { return '﻿' + [COLS.map((c) => c[0]).join(','), ...cases.map((tc) => COLS.map(([, f]) => cell(f(tc))).join(','))].join('\r\n'); }
export function casesMarkdown(p: Project, cases: TestCase[]) {
  return `# ${p.name} — test cases\n\n${cases.length} case(s) · exported ${new Date().toISOString().slice(0, 10)}\n\n` + cases.map((c) =>
    `## ${c.id} ${c.title}\n\n| Type | Priority | Status | Story |\n|---|---|---|---|\n| ${c.type} | ${c.priority} | ${c.status} | ${c.storyKey ?? '—'} |\n\n**Preconditions:** ${c.preconditions || '—'}\n\n` +
    (c.steps.length ? `| # | Step | Expected |\n|---|---|---|\n${c.steps.map((s, i) => `| ${i + 1} | ${s.action.replace(/\|/g, '\\|')} | ${s.expected.replace(/\|/g, '\\|')} |`).join('\n')}\n\n` : '') +
    (c.gherkin.length ? '```gherkin\n' + c.gherkin.join('\n') + '\n```\n' : '')).join('\n');
}
export async function casesXlsx(p: Project, cases: TestCase[]) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TestForge';
  const ws = wb.addWorksheet('Test cases', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = COLS.map(([h]) => ({ header: h, key: h, width: ['Title', 'Steps', 'Expected results', 'Gherkin', 'Preconditions'].includes(h) ? 48 : 16 }));
  for (const c of cases) ws.addRow(Object.fromEntries(COLS.map(([h, f]) => [h, f(c)])));
  ws.getRow(1).font = { bold: true };
  ws.eachRow((r) => { r.alignment = { vertical: 'top', wrapText: true }; });
  ws.autoFilter = { from: 'A1', to: { row: 1, column: COLS.length } };
  const sum = wb.addWorksheet('Summary');
  const s = testCases.summary(p.id);
  sum.addRows([['Project', p.name], ['Exported', new Date().toISOString()], ['Cases in export', cases.length], [], ['Status', 'Count'], ...Object.entries(s.byStatus), [], ['Type', 'Count'], ...Object.entries(s.byType)]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
export function featuresFor(cases: TestCase[]) {
  const groups = new Map<string, TestCase[]>();
  for (const c of cases.filter((x) => x.gherkin.length)) groups.set(c.feature, [...(groups.get(c.feature) ?? []), c]);
  return [...groups].map(([name, cs]) => ({
    file: `${slug(name)}.feature`,
    text: renderFeature({ name, scenarios: cs.map((c) => ({ name: c.title, tags: scenarioTags(c), steps: c.gherkin })) }),
  }));
}
export async function featuresZip(p: Project, cases: TestCase[]) {
  const zip = new JSZip();
  for (const f of featuresFor(cases)) zip.file(`${p.key.toLowerCase()}-features/${f.file}`, f.text);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** Default target for the project's tool + language. */
export function defaultTarget(p: Project): ExportTarget {
  if (p.tool === 'appium') return p.language === 'java' ? 'appium-java' : 'appium-ts';
  if (p.tool === 'selenium') return p.language === 'java' ? 'selenium-java' : 'selenium-ts';
  return p.tool as ExportTarget;
}
export function targetsFor(p: Project) {
  const mobile = !p.platforms.includes('web');
  return Object.entries(EXPORT_TARGETS).filter(([, t]) => t.mobile === mobile).map(([id, t]) => ({ id, label: t.label, default: id === defaultTarget(p) }));
}

export async function scriptsZip(p: Project, target: ExportTarget, cases: TestCase[]) {
  const t = EXPORT_TARGETS[target];
  if (!t) throw new Error('Unknown export format');
  if (t.mobile === p.platforms.includes('web')) throw new Error(`${t.label} does not fit a ${p.platforms.includes('web') ? 'web' : 'mobile'} project`);
  const sc = scaffold(target, { name: p.name, slug: slug(p.key), baseUrl: p.baseUrl, androidPackage: p.app.androidPackage, androidActivity: p.app.androidActivity, iosBundleId: p.app.iosBundleId });
  const zip = new JSZip();
  const root = `${slug(p.key)}-${target}`;
  for (const [f, text] of Object.entries(sc.files)) zip.file(`${root}/${f}`, text);
  for (const f of featuresFor(cases)) zip.file(`${root}/${sc.featuresDir}/${f.file}`, f.text);
  if (target === 'playwright') {
    // The real thing: TestForge's own step library and fixtures, rewritten to a standalone layout.
    const shared = ['common', p.platforms.includes('web') ? 'web' : 'mobile'];
    for (const dir of shared) {
      const abs = path.join(FRAMEWORK_DIR, 'bdd', 'steps', dir);
      for (const f of fs.existsSync(abs) ? fs.readdirSync(abs) : []) zip.file(`${root}/steps/${f}`, fs.readFileSync(path.join(abs, f), 'utf8').replace(/from '\.\.\/\.\.\/fixtures'/g, "from '../fixtures'").replace(/from '\.\.\/\.\.\/\.\.\/utils\/a11y'/g, "from '../a11y'"));
    }
    zip.file(`${root}/fixtures.ts`, STANDALONE_FIXTURES);
    zip.file(`${root}/a11y.ts`, fs.readFileSync(path.join(FRAMEWORK_DIR, 'utils', 'a11y.ts'), 'utf8'));
  }
  for (const s of bdd.listSteps(p.id)) zip.file(`${root}/${sc.referenceDir}/${path.basename(s.file)}`, fs.readFileSync(path.join(FRAMEWORK_DIR, s.file), 'utf8'));
  return { name: `${root}.zip`, buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) };
}

// playwright-bdd's own `test` adds the $testInfo / $tags fixtures the shared steps use.
const STANDALONE_FIXTURES = `import { expect } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';

export interface World { vars: Record<string, string>; headers: Record<string, string>; response?: { status: number; body: unknown; headers: Record<string, string> } }
export const test = base.extend<{ world: World }>({ world: async ({}, use) => { await use({ vars: {}, headers: {} }); } });
export { expect };
export const { Given, When, Then, Before, After, Step } = createBdd(test);
export function resolve(text: string, world: World): string {
  return text.replace(/<([\\w-]+)>/g, (m, k) => world.vars[k] ?? m).replace(/\\$\\{([A-Z0-9_]+)\\}/g, (m, k) => process.env[k] ?? m);
}
`;

// ── Postman v2.1 from API scenarios ────────────────────────────────────
const REQ = /^(?:When|And|Given)\s+I send a (\w+) request to "([^"]+)"( with body:)?$/i;
const STATUS = /^(?:Then|And)\s+the response status should be (\d+)$/i;
const FIELD = /^(?:Then|And)\s+the response field "([^"]+)" should equal "([^"]*)"$/i;
const CONTAINS = /^(?:Then|And)\s+the response body should contain "([^"]*)"$/i;
const HEADER = /^(?:Given|And)\s+the request header "([^"]+)" is "([^"]*)"$/i;
const REMEMBER = /^(?:Then|And)\s+I remember the response field "([^"]+)" as "([^"]+)"$/i;
const jsonPath = (field: string) => field.split('.').reduce((acc, k) => `${acc}?.[${JSON.stringify(k)}]`, 'pm.response.json()');
const pmVar = (s: string) => s.replace(/\$\{([A-Z0-9_]+)\}/g, '{{$1}}').replace(/<([\w-]+)>/g, '{{$1}}');

/** Each API scenario → a folder of requests with pm.test assertions. Non-API cases are skipped. */
export function postmanCollection(p: Project, cases: TestCase[]) {
  const folders: any[] = [];
  for (const c of cases) {
    const items: any[] = [];
    const headers: { key: string; value: string }[] = [];
    let cur: any = null;
    const lines = c.gherkin.map((l) => l.trim());
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      let m;
      if ((m = HEADER.exec(l))) headers.push({ key: m[1], value: pmVar(m[2]) });
      else if ((m = REQ.exec(l))) {
        let body: string | undefined;
        if (m[3] && lines[i + 1]?.startsWith('"""')) { const end = lines.indexOf('"""', i + 2); body = lines.slice(i + 2, end > 0 ? end : undefined).join('\n'); i = end > 0 ? end : lines.length; }
        const urlPath = pmVar(m[2]);
        cur = { name: `${m[1].toUpperCase()} ${m[2]}`, tests: [] as string[], request: {
          method: m[1].toUpperCase(), header: [...headers, ...(body ? [{ key: 'Content-Type', value: 'application/json' }] : [])],
          url: { raw: urlPath.startsWith('http') ? urlPath : `{{baseUrl}}${urlPath}`, host: urlPath.startsWith('http') ? undefined : ['{{baseUrl}}'], path: urlPath.startsWith('http') ? undefined : urlPath.replace(/^\//, '').split('?')[0].split('/') },
          ...(body ? { body: { mode: 'raw', raw: pmVar(body), options: { raw: { language: 'json' } } } } : {}),
        } };
        items.push(cur);
      } else if (cur && (m = STATUS.exec(l))) cur.tests.push(`pm.test('status is ${m[1]}', () => pm.response.to.have.status(${m[1]}));`);
      else if (cur && (m = FIELD.exec(l))) cur.tests.push(`pm.test('${m[1]} equals ${m[2].replace(/'/g, "\\'")}', () => pm.expect(String(${m[1].split('.').reduce((acc, k) => `${acc}?.[${JSON.stringify(k)}]`, 'pm.response.json()')})).to.eql(${JSON.stringify(m[2])}));`);
      else if (cur && (m = REMEMBER.exec(l))) cur.tests.push(`pm.collectionVariables.set(${JSON.stringify(m[2])}, String(${jsonPath(m[1])}));`);
      else if (cur && (m = CONTAINS.exec(l))) cur.tests.push(`pm.test('body contains ${m[1].replace(/'/g, "\\'")}', () => pm.expect(pm.response.text()).to.include(${JSON.stringify(m[1])}));`);
    }
    if (!items.length) continue;
    folders.push({
      name: `${c.id} ${c.title}`, description: c.description || c.steps.map((s) => s.action).join('\n'),
      item: items.map((it) => ({ name: it.name, request: it.request, event: it.tests.length ? [{ listen: 'test', script: { type: 'text/javascript', exec: it.tests } }] : [] })),
    });
  }
  return {
    info: { _postman_id: crypto.randomUUID(), name: `${p.name} — API tests (TestForge)`, description: `Generated from ${folders.length} API test case(s) in the TestForge repository.`, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    variable: [{ key: 'baseUrl', value: p.baseUrl || 'http://localhost:3000' }],
    item: folders,
  };
}
