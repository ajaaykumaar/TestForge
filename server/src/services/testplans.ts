/**
 * Test plans generated from requirement documents (PRD / FRD / BRD).
 *
 * Modes:
 *  - rules (default): deterministic analysis in lib/requirements; the document never leaves this server;
 *  - ai: the rules result plus additions from a configured AI provider (Claude, Copilot, Gemini, Grok).
 *    The document text is sent to that provider. Its reply must be JSON matching a strict shape;
 *    anything invalid is dropped, and on any failure the rules result is kept with a warning.
 *
 * Only the analysis and document metadata (name, size, SHA-256) are stored; the uploaded file itself is not.
 * Exports: Excel (plan, requirements, cases with execution columns, traceability with formulas, review
 * findings), Markdown (the plan document) and CSV (test-management import).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { DATA_DIR } from '../config';
import { extractText, MAX_UPLOAD_BYTES, type Extracted } from '../lib/doc-extract';
import { analyse, finalise, type Analysis, type CaseType, type DocType, type Finding, type Priority, type Requirement, type TestCase } from '../lib/requirements';
import { completeWith } from './ai';
import { environments } from './settings';

const DIR = path.join(DATA_DIR, 'testplans');
fs.mkdirSync(DIR, { recursive: true });
const ID_RE = /^tp_[a-f0-9]{10}$/;
const MAX_PLANS = 300;
const AI_TEXT_LIMIT = 120_000;
const DOC_TYPES = ['auto', 'PRD', 'FRD', 'BRD', 'SRS', 'Requirements'];
const CASE_TYPES: CaseType[] = ['Positive', 'Negative', 'Boundary', 'False Positive', 'Security', 'Performance', 'Accessibility', 'E2E', 'Compatibility'];
const PRIORITIES: Priority[] = ['Critical', 'High', 'Medium', 'Low'];

export interface TestPlanRecord {
  id: string;
  createdAt: string;
  createdBy: string;
  doc: { name: string; format: Extracted['format'] | 'pasted'; bytes: number; sha256: string; pages?: number; words: number; truncated: boolean };
  mode: 'rules' | 'ai';
  provider?: string;
  product?: string;
  warnings: string[];
  analysis: Analysis;
}

export interface GenerateOptions { name: string; docType?: string; product?: string; mode?: string; provider?: string }

const safeName = (s: string) => s.replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'document';
const file = (id: string) => path.join(DIR, `${id}.json`);

function options(o: GenerateOptions, actor: string) {
  const docType = DOC_TYPES.includes(String(o.docType ?? 'auto')) ? String(o.docType ?? 'auto') : 'auto';
  const mode: 'rules' | 'ai' | null = o.mode === 'ai' ? 'ai' : o.mode === undefined || o.mode === '' || o.mode === 'rules' ? 'rules' : null;
  if (!mode) throw new Error('mode must be "rules" or "ai"');
  const product = String(o.product ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
  return {
    mode, product,
    analyse: {
      fileName: safeName(o.name), docType: docType as DocType | 'auto', product: product || undefined, author: actor, date: new Date().toISOString().slice(0, 10),
      environments: environments.list().map((e: any) => `${e.name} (${e.baseUrl})`),
    },
  };
}

// ── AI-assisted additions ───────────────────────────────────────────────
const AI_SYSTEM = [
  'You are a principal QA engineer. You review a requirements document (PRD, FRD or BRD) and design additional test cases.',
  'Use standard test design techniques: equivalence partitioning, boundary value analysis, decision tables, state transition, error guessing, false-positive checks, role-based access, end-to-end journeys.',
  'Reply with ONE JSON object in a ```json code block and nothing else. Never invent requirements that the document does not state; put doubts in openQuestions.',
].join(' ');

function aiPrompt(text: string, a: Analysis) {
  const reqs = a.requirements.map((r) => `${r.id} [${r.kind}, ${r.priority}] ${r.text}`).join('\n');
  const have = a.requirements.map((r) => `${r.id}: ${a.cases.filter((c) => c.requirementId === r.id).map((c) => c.type).join(', ')}`).join('\n');
  return `Requirements already extracted (keep these ids):\n${reqs || '(none found)'}\n\nTest case types already designed per requirement:\n${have}\n\n`
    + 'Return JSON with this exact shape:\n'
    + '{"requirements":[{"id":"string (new id, e.g. AI-REQ-1)","text":"requirement as stated in the document","section":"string","priority":"Critical|High|Medium|Low"}],'
    + '"testCases":[{"requirementId":"an existing or new requirement id","title":"string","type":"Positive|Negative|Boundary|False Positive|Security|Performance|Accessibility|E2E|Compatibility","priority":"Critical|High|Medium|Low","preconditions":"string","steps":["string"],"testData":"string","expected":"string"}],'
    + '"openQuestions":[{"requirementId":"string","question":"string"}],"risks":[{"risk":"string","impact":"High|Medium|Low","mitigation":"string"}]}\n\n'
    + 'Add only what is missing: requirements the list above missed, and test cases for scenarios not yet covered (business-rule combinations, state transitions, integration failures, data edge cases). At most 80 test cases.\n\n'
    + `--- DOCUMENT START ---\n${text.slice(0, AI_TEXT_LIMIT)}\n--- DOCUMENT END ---`;
}

const str = (v: unknown, max = 600) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max) : '');

export function parseAiJson(reply: string): any {
  const block = reply.match(/```(?:json)?\s*\n([\s\S]*?)```/)?.[1] ?? reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1);
  try { return JSON.parse(block); } catch { throw new Error('the AI reply was not valid JSON'); }
}

/** Validates and merges AI additions into the rules analysis. Returns how many items were accepted. */
export function mergeAi(a: Analysis, data: any, prefix: string) {
  const ids = new Set(a.requirements.map((r) => r.id));
  const known = new Set(a.requirements.map((r) => r.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()));
  let reqs = 0; let cases = 0; let questions = 0;
  for (const r of (Array.isArray(data?.requirements) ? data.requirements : []).slice(0, 50)) {
    const text = str(r?.text, 1000);
    const key = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (text.length < 12 || known.has(key)) continue;
    let id = str(r?.id, 30).toUpperCase().replace(/[^A-Z0-9.-]/g, '');
    if (!id || ids.has(id)) id = `AI-REQ-${reqs + 1}`;
    while (ids.has(id)) id += 'A';
    const req: Requirement = { id, text, section: str(r?.section, 120) || 'AI-identified', kind: 'functional', categories: [], priority: PRIORITIES.includes(r?.priority) ? r.priority : 'Medium', acceptance: [], constraints: { ranges: [], timings: [], formats: [], roles: [], required: false, thresholds: [], fileTypes: [], percentages: [] }, line: 0, source: 'ai' };
    a.requirements.push(req); ids.add(id); known.add(key); reqs++;
  }
  const titles = new Set(a.cases.map((c) => c.title.toLowerCase()));
  let n = a.cases.length;
  for (const c of (Array.isArray(data?.testCases) ? data.testCases : []).slice(0, 120)) {
    const title = str(c?.title, 200);
    const reqId = str(c?.requirementId, 30).toUpperCase();
    const steps = (Array.isArray(c?.steps) ? c.steps : []).map((s: unknown) => str(s, 400)).filter(Boolean).slice(0, 15);
    if (!title || !ids.has(reqId) || !steps.length || !str(c?.expected) || titles.has(title.toLowerCase())) continue;
    const req = a.requirements.find((r) => r.id === reqId)!;
    const type: CaseType = CASE_TYPES.includes(c?.type) ? c.type : 'Positive';
    const tc: TestCase = {
      id: `TC-${prefix}-${String(++n).padStart(4, '0')}`, requirementId: reqId, title, type, technique: 'AI-assisted design', priority: PRIORITIES.includes(c?.priority) ? c.priority : req.priority,
      preconditions: str(c?.preconditions) || '—', steps, testData: str(c?.testData) || '—', expected: str(c?.expected), automation: type === 'Performance' || type === 'Accessibility' ? 'Partial' : 'Yes',
      tags: ['@regression', ...(type === 'Security' ? ['@security'] : type === 'E2E' ? ['@e2e'] : [])], source: 'ai',
    };
    a.cases.push(tc); titles.add(title.toLowerCase()); cases++;
  }
  for (const q of (Array.isArray(data?.openQuestions) ? data.openQuestions : []).slice(0, 40)) {
    const question = str(q?.question, 500);
    if (!question) continue;
    const f: Finding = { requirementId: str(q?.requirementId, 30).toUpperCase() || '—', severity: 'Medium', issue: `Open question: ${question}`, suggestion: 'Ask the product owner / BA and update the document.' };
    a.findings.push(f); questions++;
  }
  a.extraRisks = (Array.isArray(data?.risks) ? data.risks : []).slice(0, 15)
    .map((r: any) => [str(r?.risk, 200), ['High', 'Medium', 'Low'].includes(r?.impact) ? r.impact : 'Medium', str(r?.mitigation, 300)])
    .filter((r: string[]) => r[0] && r[2]);
  return { reqs, cases, questions };
}

// ── Generation ──────────────────────────────────────────────────────────
async function build(text: string, doc: TestPlanRecord['doc'], o: GenerateOptions, actor: string): Promise<TestPlanRecord> {
  const opt = options(o, actor);
  const analysis = analyse(text, opt.analyse);
  const warnings: string[] = [];
  if (doc.truncated) warnings.push('The document is very long; only the first part was analysed.');
  let provider: string | undefined;
  if (opt.mode === 'ai') {
    try {
      const out = await completeWith(o.provider || undefined, AI_SYSTEM, aiPrompt(text, analysis));
      provider = out.providerName;
      const prefix = analysis.cases[0]?.id.split('-')[1] ?? 'TC';
      const added = mergeAi(analysis, parseAiJson(out.text), prefix);
      warnings.push(`${out.providerName} added ${added.reqs} requirement(s), ${added.cases} test case(s) and ${added.questions} open question(s). Review AI-designed cases before use.`);
      if (text.length > AI_TEXT_LIMIT) warnings.push(`Only the first ${AI_TEXT_LIMIT.toLocaleString()} characters were sent to the AI provider.`);
    } catch (e: any) {
      warnings.push(`AI assistance failed (${e.message}); this plan uses the rules-based analysis only.`);
    }
  }
  finalise(analysis, opt.analyse);
  const rec: TestPlanRecord = {
    id: `tp_${crypto.randomBytes(5).toString('hex')}`, createdAt: new Date().toISOString(), createdBy: actor, doc, mode: opt.mode, provider, product: opt.product || undefined, warnings, analysis,
  };
  fs.writeFileSync(file(rec.id), JSON.stringify(rec));
  prune();
  return rec;
}

function prune() {
  const all = fs.readdirSync(DIR).filter((f) => /^tp_[a-f0-9]{10}\.json$/.test(f)).map((f) => ({ f, t: fs.statSync(path.join(DIR, f)).mtimeMs })).sort((x, y) => y.t - x.t);
  for (const { f } of all.slice(MAX_PLANS)) fs.rmSync(path.join(DIR, f), { force: true });
}

export const testPlans = {
  async fromUpload(buf: Buffer, o: GenerateOptions, actor: string) {
    if (!o.name) throw new Error('File name is required (?name=requirements.pdf)');
    if (buf.length > MAX_UPLOAD_BYTES) throw new Error(`The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
    const ex = await extractText(o.name, buf);
    return build(ex.text, { name: safeName(o.name), format: ex.format, bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), pages: ex.pages, words: ex.words, truncated: ex.truncated }, o, actor);
  },

  async fromText(text: string, o: GenerateOptions, actor: string) {
    const t = String(text ?? '').replace(/\r\n?/g, '\n').trim();
    if (t.replace(/\s/g, '').length < 40) throw new Error('Paste the requirements text (at least a few sentences).');
    if (t.length > 900_000) throw new Error('The pasted text is too long; upload the document file instead.');
    const buf = Buffer.from(t, 'utf8');
    return build(t, { name: safeName(o.name || 'pasted-requirements.txt'), format: 'pasted', bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), words: t.split(/\s+/).length, truncated: false }, o, actor);
  },

  list() {
    return fs.readdirSync(DIR).filter((f) => /^tp_[a-f0-9]{10}\.json$/.test(f)).map((f) => {
      try {
        const r = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')) as TestPlanRecord;
        return { id: r.id, createdAt: r.createdAt, createdBy: r.createdBy, title: r.analysis.title, docType: r.analysis.docType, doc: r.doc.name, mode: r.mode, requirements: r.analysis.stats.requirements, cases: r.analysis.stats.cases, findings: r.analysis.findings.length };
      } catch { return null; }
    }).filter(Boolean).sort((a, b) => (b!.createdAt > a!.createdAt ? 1 : -1));
  },

  get(id: string): TestPlanRecord {
    if (!ID_RE.test(id) || !fs.existsSync(file(id))) throw new Error('Test plan not found');
    return JSON.parse(fs.readFileSync(file(id), 'utf8'));
  },

  remove(id: string) {
    this.get(id);
    fs.rmSync(file(id), { force: true });
    return { ok: true };
  },
};

// ── Exports ─────────────────────────────────────────────────────────────
export function exportName(rec: TestPlanRecord, ext: string) {
  return `${safeName(rec.analysis.title).replace(/[ .]+/g, '-').slice(0, 60)}-test-plan.${ext}`;
}

/** CSV cell: quoted, and neutralised against spreadsheet formula injection (document text is untrusted). */
export function csvCell(v: unknown) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(rec: TestPlanRecord) {
  const head = ['ID', 'Title', 'Section', 'Requirement', 'Type', 'Technique', 'Priority', 'Preconditions', 'Steps', 'Test Data', 'Expected Result', 'Automation', 'Tags', 'References'];
  const reqs = new Map(rec.analysis.requirements.map((r) => [r.id, r]));
  const rows = rec.analysis.cases.map((c) => [c.id, c.title, reqs.get(c.requirementId)?.section ?? '', c.requirementId, c.type, c.technique, c.priority, c.preconditions, c.steps.map((s, i) => `${i + 1}. ${s}`).join('\n'), c.testData, c.expected, c.automation, c.tags.join(' '), rec.doc.name]);
  return '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function toMarkdown(rec: TestPlanRecord) {
  const a = rec.analysis;
  const md: string[] = [`# Test plan: ${a.title}`, '', `Source: **${rec.doc.name}** (${a.docType}) · generated ${rec.createdAt.slice(0, 10)} by ${rec.createdBy} · ${rec.mode === 'ai' ? `rules + AI (${rec.provider ?? 'provider'})` : 'rules-based analysis'}`, ''];
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
  for (const s of a.plan) {
    md.push(`## ${s.title}`, '');
    if (s.body) md.push(s.body, '');
    if (s.items?.length) md.push(...s.items.map((i) => `- ${i}`), '');
    if (s.table) md.push(`| ${s.table.headers.join(' | ')} |`, `|${s.table.headers.map(() => '---').join('|')}|`, ...s.table.rows.map((r) => `| ${r.map(cell).join(' | ')} |`), '');
  }
  md.push('## 19. Traceability matrix', '', '| Requirement | Priority | Test cases |', '|---|---|---|');
  for (const r of a.requirements) md.push(`| ${r.id}: ${cell(r.text)} | ${r.priority} | ${a.cases.filter((c) => c.requirementId === r.id).map((c) => c.id).join(', ') || '**none**'} |`);
  md.push('', '## 20. Requirement review findings', '');
  md.push(...(a.findings.length ? a.findings.map((f) => `- **${f.requirementId}** (${f.severity}): ${f.issue} *${f.suggestion}*`) : ['No findings.']), '');
  md.push('## Appendix: test cases', '');
  for (const c of a.cases) {
    md.push(`### ${c.id} · ${c.title}`, '', `Requirement **${c.requirementId}** · ${c.type} · ${c.priority} · ${c.technique} · automation: ${c.automation}`, '', `**Preconditions:** ${c.preconditions}`, '', ...c.steps.map((s, i) => `${i + 1}. ${s}`), '', `**Test data:** ${c.testData}`, '', `**Expected:** ${c.expected}`, '');
  }
  return md.join('\n');
}

export async function toXlsx(rec: TestPlanRecord): Promise<Buffer> {
  const a = rec.analysis;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TestForge';
  wb.created = new Date(rec.createdAt);
  const font = { name: 'Arial', size: 10 };
  const headFill = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FF1F3A5F' } };
  const style = (ws: ExcelJS.Worksheet, widths: number[]) => {
    ws.columns = widths.map((w) => ({ width: w }));
    ws.eachRow((row, i) => row.eachCell((c) => {
      c.font = i === 1 ? { ...font, bold: true, color: { argb: 'FFFFFFFF' } } : font;
      if (i === 1) c.fill = headFill;
      c.alignment = { vertical: 'top', wrapText: true };
    }));
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    if (ws.rowCount > 1) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: widths.length } };
  };

  // Test cases first so the other sheets can reference them.
  const tc = wb.addWorksheet('Test Cases');
  tc.addRow(['ID', 'Requirement', 'Title', 'Type', 'Technique', 'Priority', 'Preconditions', 'Steps', 'Test data', 'Expected result', 'Automation', 'Tags', 'Source', 'Status', 'Actual result', 'Defect ID', 'Tester', 'Executed on']);
  for (const c of a.cases) tc.addRow([c.id, c.requirementId, c.title, c.type, c.technique, c.priority, c.preconditions, c.steps.map((s, i) => `${i + 1}. ${s}`).join('\n'), c.testData, c.expected, c.automation, c.tags.join(' '), c.source === 'ai' ? 'AI' : 'Rules', 'Not Run', '', '', '', '']);
  style(tc, [15, 12, 48, 13, 24, 10, 30, 50, 26, 44, 11, 18, 8, 11, 30, 12, 12, 12]);
  const last = Math.max(2, a.cases.length + 1);
  for (let r = 2; r <= last; r++) tc.getCell(`N${r}`).dataValidation = { type: 'list', allowBlank: false, formulae: ['"Not Run,Pass,Fail,Blocked,Skipped"'] };

  const sum = wb.addWorksheet('Summary');
  sum.addRow(['TestForge test plan', a.title]);
  [['Source document', `${rec.doc.name} (${a.docType})`], ['SHA-256', rec.doc.sha256], ['Generated', `${rec.createdAt.slice(0, 16).replace('T', ' ')} UTC by ${rec.createdBy}`], ['Mode', rec.mode === 'ai' ? `Rules + AI (${rec.provider ?? ''})` : 'Rules-based (deterministic)'], ['Requirements', a.stats.requirements], ['Test cases', a.stats.cases], ['Requirement coverage', a.stats.coverage / 100], ['Review findings', a.findings.length], [], ['Test cases by type', 'Count', 'Executed', 'Passed']]
    .forEach((r) => sum.addRow(r));
  sum.getCell('B8').numFmt = '0%';
  const sumStart = sum.rowCount + 1;
  for (const t of CASE_TYPES) {
    const n = sum.rowCount + 1;
    const count = a.cases.filter((c) => c.type === t).length;
    sum.addRow([t, { formula: `COUNTIF('Test Cases'!$D$2:$D$${last},A${n})`, result: count }, { formula: `COUNTIFS('Test Cases'!$D$2:$D$${last},A${n},'Test Cases'!$N$2:$N$${last},"<>Not Run")`, result: 0 }, { formula: `COUNTIFS('Test Cases'!$D$2:$D$${last},A${n},'Test Cases'!$N$2:$N$${last},"Pass")`, result: 0 }]);
  }
  const sumEnd = sum.rowCount;
  sum.addRow(['Total', { formula: `SUM(B${sumStart}:B${sumEnd})`, result: a.cases.length }, { formula: `SUM(C${sumStart}:C${sumEnd})`, result: 0 }, { formula: `SUM(D${sumStart}:D${sumEnd})`, result: 0 }]);
  sum.addRow(['Pass rate (of executed)', { formula: `IF(C${sum.rowCount}=0,0,D${sum.rowCount}/C${sum.rowCount})`, result: 0 }]);
  sum.getCell(`B${sum.rowCount}`).numFmt = '0.0%';
  sum.addRow([]);
  sum.addRow(['How to use: set Status on the Test Cases sheet (Not Run, Pass, Fail, Blocked, Skipped); the counts, pass rate and traceability update automatically.']);
  sum.columns = [{ width: 30 }, { width: 70 }, { width: 12 }, { width: 12 }];
  sum.eachRow((row, i) => row.eachCell((c) => { c.font = { ...font, bold: i === 1 || i === sumStart - 1 || row.getCell(1).value === 'Total' }; c.alignment = { vertical: 'top', wrapText: true }; }));

  const plan = wb.addWorksheet('Test Plan');
  plan.addRow(['Section', 'Content']);
  for (const s of a.plan) {
    const parts = [s.body, ...(s.items ?? []).map((i) => `• ${i}`), ...(s.table ? [s.table.headers.join(' | '), ...s.table.rows.map((r) => r.join(' | '))] : [])].filter(Boolean);
    plan.addRow([s.title, parts.join('\n')]);
  }
  style(plan, [32, 120]);

  const rq = wb.addWorksheet('Requirements');
  rq.addRow(['ID', 'Requirement', 'Section', 'Kind', 'Categories', 'Priority', 'Acceptance criteria', 'Source']);
  for (const r of a.requirements) rq.addRow([r.id, r.text, r.section, r.kind, r.categories.join(', '), r.priority, r.acceptance.join('\n'), r.source === 'ai' ? 'AI' : `document line ${r.line}`]);
  style(rq, [12, 70, 30, 15, 26, 10, 50, 16]);

  const tr = wb.addWorksheet('Traceability');
  tr.addRow(['Requirement', 'Priority', 'Test cases', 'Case count', 'Executed', 'Passed', 'Failed', 'Status']);
  a.requirements.forEach((r, i) => {
    const n = i + 2;
    const ids = a.cases.filter((c) => c.requirementId === r.id).map((c) => c.id);
    tr.addRow([r.id, r.priority, ids.join(', '),
      { formula: `COUNTIF('Test Cases'!$B$2:$B$${last},A${n})`, result: ids.length },
      { formula: `COUNTIFS('Test Cases'!$B$2:$B$${last},A${n},'Test Cases'!$N$2:$N$${last},"<>Not Run")`, result: 0 },
      { formula: `COUNTIFS('Test Cases'!$B$2:$B$${last},A${n},'Test Cases'!$N$2:$N$${last},"Pass")`, result: 0 },
      { formula: `COUNTIFS('Test Cases'!$B$2:$B$${last},A${n},'Test Cases'!$N$2:$N$${last},"Fail")`, result: 0 },
      { formula: `IF(D${n}=0,"NOT COVERED",IF(G${n}>0,"FAILING",IF(F${n}=D${n},"PASSED",IF(E${n}=0,"NOT RUN","IN PROGRESS"))))`, result: ids.length ? 'NOT RUN' : 'NOT COVERED' }]);
  });
  style(tr, [14, 10, 60, 11, 10, 10, 10, 14]);

  const fd = wb.addWorksheet('Review Findings');
  fd.addRow(['Requirement', 'Severity', 'Issue', 'Suggestion', 'Owner', 'Resolution']);
  for (const f of a.findings) fd.addRow([f.requirementId, f.severity, f.issue, f.suggestion, '', '']);
  style(fd, [14, 10, 60, 60, 16, 30]);

  // Tab order (ExcelJS orders sheets by orderNo): Summary first.
  ['Summary', 'Test Plan', 'Requirements', 'Test Cases', 'Traceability', 'Review Findings'].forEach((name, i) => { (wb.getWorksheet(name) as unknown as { orderNo: number }).orderNo = i; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
