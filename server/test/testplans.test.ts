import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { test } from 'node:test';
import { DocError, extractText, formatOf, readZipEntries } from '../src/lib/doc-extract';
import { analyse, detectDocType, extractConstraints, extractRequirements, reviewRequirements } from '../src/lib/requirements';
import { requiredPermission } from '../src/lib/security';

const PRD = `# Acme Expenses PRD

## User stories
As an employee, I want to submit an expense claim so that I get reimbursed.
Acceptance criteria:
- Given I am signed in as an employee
- When I submit a claim with amount and date
- Then the claim appears with status "Submitted"

## Functional requirements
| ID | Requirement | Priority |
|----|-------------|----------|
| FR-1 | The system shall require amount, category and date for every claim. | High |
| FR-2 | The claim description must be between 10 and 500 characters. | Medium |

FR-4: The system shall lock the account after 5 failed login attempts for 30 minutes.
FR-5: Only managers and finance users can approve claims above $1,000.
BR-2: Mileage is reimbursed at 0.45 per km; the total is rounded to 2 decimals.

## Non-functional requirements
NFR-1: The claims list shall load within 2 seconds for up to 500 claims.
NFR-2: The application should be user-friendly and fast.

## Out of scope
- Corporate cards

## Revision history
- v1: The system shall not appear as a requirement from this section.
`;

/** Minimal ZIP writer for DOCX fixtures (declared size can lie, to simulate a zip bomb). */
function zip(entries: [string, Buffer][], declared?: number) {
  const locals: Buffer[] = []; const centrals: Buffer[] = []; let off = 0;
  for (const [name, data] of entries) {
    const comp = zlib.deflateRawSync(data);
    const nb = Buffer.from(name);
    const size = declared ?? data.length;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(size, 22); lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(size, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nb, comp); centrals.push(ch, nb); off += 30 + nb.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
const wordXml = (body: string) => Buffer.from(`<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body}</w:body></w:document>`);
const p = (text: string, style = '') => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

test('requirements: ids, tables, stories, acceptance criteria, out of scope, skipped sections', () => {
  const ex = extractRequirements(PRD);
  const ids = ex.requirements.map((r) => r.id);
  assert.deepEqual(ids, ['REQ-001', 'FR-1', 'FR-2', 'FR-4', 'FR-5', 'BR-2', 'NFR-1', 'NFR-2']);
  const story = ex.requirements[0];
  assert.equal(story.kind, 'user-story');
  assert.equal(story.story?.role, 'employee');
  assert.equal(story.acceptance.length, 3);
  assert.equal(ex.requirements.find((r) => r.id === 'FR-1')!.priority, 'High'); // from the table's priority column
  assert.equal(ex.requirements.find((r) => r.id === 'FR-2')!.priority, 'Medium');
  assert.equal(ex.requirements.find((r) => r.id === 'FR-2')!.text, 'The claim description must be between 10 and 500 characters.');
  assert.equal(ex.requirements.find((r) => r.id === 'BR-2')!.kind, 'business-rule');
  assert.equal(ex.requirements.find((r) => r.id === 'NFR-1')!.kind, 'non-functional');
  assert.deepEqual(ex.outOfScope, ['Corporate cards']);
  assert.ok(!ex.requirements.some((r) => /not appear/.test(r.text)), 'revision history is not a requirement');
});

test('constraints: ranges, limits, thresholds, timings, lockout, roles, formats', () => {
  assert.deepEqual(extractConstraints('must be between 10 and 500 characters').ranges, [{ min: 10, max: 500, unit: 'characters', text: 'between 10 and 500 characters' }]);
  const pw = extractConstraints('Passwords must contain at least 12 characters and at most 64 characters.');
  assert.equal(pw.ranges[0].min, 12);
  assert.equal(pw.ranges[0].max, 64);
  assert.deepEqual(extractConstraints('Claims above $1,000 require approval').thresholds, [{ value: 1000, op: 'gt', unit: '$', text: 'above $1,000' }]);
  const lock = extractConstraints('lock the account after 5 failed login attempts for 30 minutes');
  assert.equal(lock.attempts, 5);
  assert.equal(lock.lockMinutes, 30);
  assert.equal(lock.ranges.length, 0);
  const perf = extractConstraints('load within 2 seconds for up to 500 claims');
  assert.equal(perf.timings[0].ms, 2000);
  assert.equal(perf.ranges[0].max, 500);
  assert.equal(perf.ranges[0].unit, 'claims');
  assert.deepEqual(extractConstraints('Only managers and finance users can approve').roles, ['manager', 'finance user']);
  assert.ok(extractConstraints('Enter a valid email address').formats.includes('email address'));
  assert.deepEqual(extractConstraints('Receipts must be PDF, JPG or PNG up to 5 MB').fileTypes, ['PDF', 'JPG', 'PNG']);
  assert.equal(extractConstraints('Free cancellation up to 48 hours before check-in').deadlines?.[0].value, 48);
  assert.equal(extractConstraints('The system shall require amount and date').required, true);
  assert.equal(extractConstraints('Claims above $1,000 require a second approval').required, false);
});

test('test design: boundary values, thresholds, lockout, false positive, security, performance', () => {
  const a = analyse(PRD, { fileName: 'expenses-prd.md' });
  const of = (id: string) => a.cases.filter((c) => c.requirementId === id);
  // BVA on 10..500 characters: 9 ✗, 10 ✓, 255 ✓, 500 ✓, 501 ✗
  const bva = of('FR-2').filter((c) => c.type === 'Boundary').map((c) => c.testData);
  assert.deepEqual(bva, ['9 characters', '10 characters', '255 characters', '500 characters', '501 characters']);
  assert.ok(of('FR-2').find((c) => c.testData === '501 characters')!.expected.startsWith('Rejected'));
  // Exclusive money threshold: $1,000.00 does not trigger, $1,000.01 does.
  assert.deepEqual(of('FR-5').filter((c) => /Rule/.test(c.title)).map((c) => c.testData), ['$1,000.00', '$1,000.01']);
  assert.ok(of('FR-5').some((c) => c.type === 'Security' && /without permission/.test(c.title)));
  // Lockout: N-1 not locked, N locked, duration edge.
  const lock = of('FR-4').map((c) => c.title);
  assert.ok(lock.includes('4 consecutive failed attempts do not trigger the lockout'));
  assert.ok(lock.includes('The 5th consecutive failed attempt triggers the lockout'));
  assert.ok(lock.includes('Lockout lasts exactly 30 minutes'));
  assert.ok(!of('FR-4').some((c) => /without permission/.test(c.title)), 'a lockout rule is not an access-control rule');
  // False positive: actions must never report success on failure.
  assert.ok(of('REQ-001').some((c) => c.type === 'False Positive'));
  // Calculation check on the business rule; none on a plain required-field rule.
  assert.ok(of('BR-2').some((c) => /calculation is correct/.test(c.title) && c.priority === 'Critical'));
  assert.ok(!of('FR-1').some((c) => /calculation/.test(c.title)));
  // NFR: measured performance case, no input-validation boundaries.
  assert.ok(of('NFR-1').some((c) => c.type === 'Performance' && /p95 ≤ 2 seconds/.test(c.expected)));
  assert.ok(!of('NFR-1').some((c) => c.type === 'Boundary'));
  // Acceptance criteria mapped Given → preconditions, When → steps, Then → expected.
  const ac = of('REQ-001').find((c) => c.title.startsWith('AC1'))!;
  assert.match(ac.preconditions, /signed in as an employee/);
  assert.match(ac.steps[0], /^I submit a claim/);
  assert.match(ac.expected, /status "Submitted"/);
  // Every requirement covered, unique ids, no duplicate titles per requirement.
  assert.equal(a.stats.coverage, 100);
  assert.equal(new Set(a.cases.map((c) => c.id)).size, a.cases.length);
});

test('review: ambiguous NFR, missing story AC, duplicate ids, nothing found', () => {
  const a = analyse(PRD);
  const nfr2 = a.findings.filter((f) => f.requirementId === 'NFR-2').map((f) => f.issue).join(' ');
  assert.match(nfr2, /"fast"/);
  assert.match(nfr2, /without a measurable target/);
  const dup = extractRequirements('FR-1: The system shall export claims to CSV.\nFR-1: The system shall email the approver.');
  assert.ok(dup.findings.some((f) => /used more than once/.test(f.issue)));
  assert.notEqual(dup.requirements[0].id, dup.requirements[1].id);
  const story = reviewRequirements(extractRequirements('As a guest, I want to book a room so that I have a place to stay.').requirements);
  assert.ok(story.some((f) => /no acceptance criteria/.test(f.issue)));
  // A requirement the author marked functional stays functional, even with usability wording ("error message").
  const marked = extractRequirements('## Functional requirements\n- FR-1.3 The system shall show an error message for invalid credentials.\n## Non-functional requirements\n- NFR-1 The error message should be user-friendly.').requirements;
  assert.equal(marked.find((r) => r.id === 'FR-1.3')!.kind, 'functional');
  assert.equal(marked.find((r) => r.id === 'NFR-1')!.kind, 'non-functional');
  assert.ok(!reviewRequirements(marked).some((f) => f.requirementId === 'FR-1.3' && /without a measurable target/.test(f.issue)));
  const none = analyse('Our company was founded in 1999. We like coffee and long walks in the park on sunny days.');
  assert.equal(none.stats.requirements, 0);
  assert.ok(none.findings.some((f) => /No requirements could be identified/.test(f.issue)));
});

test('document type, plan sections and traceability', () => {
  assert.equal(detectDocType('Business Requirements Document for payroll'), 'BRD');
  assert.equal(detectDocType('x', 'checkout-FRD-v2.docx'), 'FRD');
  assert.equal(detectDocType('As a user, I want … persona … MVP'), 'PRD');
  const a = analyse(PRD, { product: 'Acme Expenses', author: 'qa.lead', date: '2026-12-14', environments: ['QA (https://qa.acme.test)'] });
  assert.equal(a.plan.length, 18);
  assert.match(a.plan[0].body, /^TP-ACME-EXPENSES-001/);
  assert.ok(a.plan.find((s) => s.id === 'scope')!.items!.some((i) => /Corporate cards/.test(i)));
  assert.ok(a.plan.find((s) => s.id === 'environment')!.items!.some((i) => /qa\.acme\.test/.test(i)));
  const risks = a.plan.find((s) => s.id === 'risks')!.table!.rows.map((r) => r[0]);
  assert.ok(risks.some((r) => /amounts/.test(r)));
  assert.ok(risks.some((r) => /Unauthorised access/.test(r)));
});

test('extraction: DOCX headings, lists, tables and tracked deletions', async () => {
  const body = p('Booking FRD', 'Title') + p('Search', 'Heading1')
    + `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>Search by city</w:t></w:r></w:p>`
    + `<w:p><w:r><w:t>FR-1: The system shall </w:t></w:r><w:del><w:r><w:delText>never </w:delText></w:r></w:del><w:r><w:t>show prices &amp; taxes.</w:t></w:r></w:p>`
    + `<w:tbl><w:tr><w:tc>${p('ID')}</w:tc><w:tc>${p('Requirement')}</w:tc></w:tr><w:tr><w:tc>${p('FR-2')}</w:tc><w:tc>${p('Bookings must be between 1 and 30 nights.')}</w:tc></w:tr></w:tbl>`;
  const ex = await extractText('frd.docx', zip([['word/document.xml', wordXml(body)]]));
  assert.equal(ex.format, 'docx');
  assert.match(ex.text, /^# Booking FRD\n# Search\n- Search by city\nFR-1: The system shall show prices & taxes\.\n\| ID \| Requirement \|\n\| FR-2 \| Bookings must be between 1 and 30 nights\. \|/);
  const a = analyse(ex.text);
  assert.deepEqual(a.requirements.map((r) => r.id), ['FR-1', 'FR-2']);
});

test('extraction refuses unsafe or unsupported files', async () => {
  await assert.rejects(extractText('a.pdf', Buffer.from('not a pdf at all, just some text here')), /not a valid PDF/);
  await assert.rejects(extractText('a.docx', Buffer.from('not a zip')), /not a valid \.docx/);
  await assert.rejects(extractText('a.txt', Buffer.alloc(0)), /empty/);
  await assert.rejects(extractText('a.txt', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100)])), /binary/);
  await assert.rejects(extractText('a.txt', Buffer.from('too short')), /almost no text/);
  assert.throws(() => formatOf('old.doc'), /Legacy \.doc/);
  assert.throws(() => formatOf('deck.pptx'), /not supported/);
  assert.throws(() => formatOf('macro.docm'), DocError);
  assert.throws(() => formatOf('script.exe'), DocError);
  // Zip bombs: an honest 100 MB entry, and one whose header claims 1 KB.
  const big = Buffer.alloc(100 * 1024 * 1024, 0x20);
  assert.throws(() => readZipEntries(zip([['word/document.xml', big]]), () => true), /too large/);
  assert.throws(() => readZipEntries(zip([['word/document.xml', big]], 1000), () => true), /damaged or too large/);
  await assert.rejects(extractText('x.docx', zip([['other.xml', Buffer.from('<a/>')]])), /no word\/document\.xml/);
});

test('extraction: HTML drops scripts and keeps structure', async () => {
  const ex = await extractText('spec.html', Buffer.from('<html><script>alert(1)</script><h2>Login</h2><ul><li>The system shall lock after 3 failed attempts.</li></ul><p>Users &amp; admins must sign in.</p></html>'));
  assert.ok(!/alert/.test(ex.text));
  assert.match(ex.text, /## Login\n+- The system shall lock after 3 failed attempts\./);
  assert.match(ex.text, /Users & admins must sign in\./);
});

test('AI additions are validated before they are merged; CSV is formula-safe', async () => {
  process.env.TF_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-tp-'));
  const { mergeAi, parseAiJson, csvCell } = await import('../src/services/testplans');
  const a = analyse(PRD);
  const before = a.cases.length;
  const reply = '```json\n' + JSON.stringify({
    requirements: [{ id: 'FR-1', text: 'Claims can be exported to CSV by finance users.', section: 'Reports', priority: 'High' }, { text: 'short' }],
    testCases: [
      { requirementId: 'FR-2', title: 'Unicode description counts characters, not bytes', type: 'Boundary', priority: 'Medium', preconditions: 'x', steps: ['Enter 500 emoji'], testData: '😀 × 500', expected: 'Accepted' },
      { requirementId: 'NOPE-9', title: 'Unknown requirement', type: 'Positive', steps: ['a'], expected: 'b' },
      { requirementId: 'FR-2', title: 'No steps', type: 'Positive', steps: [], expected: 'b' },
      { requirementId: 'FR-2', title: 'Bad enum falls back', type: 'Hacker', priority: 'Urgent', steps: ['a'], expected: 'b' },
    ],
    openQuestions: [{ requirementId: 'NFR-2', question: 'What does fast mean?' }],
    risks: [{ risk: 'Currency rounding', impact: 'Severe', mitigation: 'Decision tables' }],
  }) + '\n```';
  const added = mergeAi(a, parseAiJson(reply), 'TC');
  assert.deepEqual(added, { reqs: 1, cases: 2, questions: 1 });
  const newReq = a.requirements.find((r) => r.source === 'ai')!;
  assert.equal(newReq.id, 'AI-REQ-1', 'an AI id that collides with an existing one is replaced');
  assert.equal(a.cases.length, before + 2);
  const fallback = a.cases.find((c) => c.title === 'Bad enum falls back')!;
  assert.equal(fallback.type, 'Positive');
  assert.equal(fallback.priority, 'Medium');
  assert.deepEqual(a.extraRisks, [['Currency rounding', 'Medium', 'Decision tables']]);
  assert.throws(() => parseAiJson('I cannot help with that.'), /not valid JSON/);
  assert.equal(csvCell('=HYPERLINK("http://evil")'), `"'=HYPERLINK(""http://evil"")"`);
  assert.equal(csvCell('+1'), `"'+1"`);
  assert.equal(csvCell('plain'), '"plain"');
});

test('permissions: runners generate and delete plans, viewers only read', () => {
  assert.equal(requiredPermission('POST', '/api/testplans/upload'), 'run');
  assert.equal(requiredPermission('POST', '/api/testplans/text'), 'run');
  assert.equal(requiredPermission('DELETE', '/api/testplans/tp_0123456789'), 'run');
  assert.equal(requiredPermission('GET', '/api/testplans/tp_0123456789/export'), 'view');
  assert.equal(requiredPermission('DELETE', '/api/testplans/../../x'), 'admin');
});
