/**
 * Requirements analysis → test plan + test cases (deterministic, no AI).
 *
 * Input is document text with light structure ("#" headings, "- " items, "| a | b |" rows), as produced
 * by doc-extract. The pipeline:
 *   1. split into sections; detect document type (PRD / FRD / BRD) and title;
 *   2. extract requirements: explicit ids (FR-1, BR-02, REQ-3.1 …), requirement tables, "shall/must/should"
 *      statements, user stories ("As a … I want … so that …"), items under requirement-like headings;
 *      Given/When/Then and "Acceptance criteria" items attach to the requirement they follow;
 *   3. classify each one (functional / non-functional / business rule / user story; security, performance …),
 *      set a risk-based priority and pull out testable constraints (ranges, limits, formats, roles, timings);
 *   4. design test cases with standard techniques: equivalence partitioning (positive / negative), boundary
 *      value analysis, error guessing, false-positive checks (no success reported on failure), role-based
 *      access, performance, accessibility and end-to-end journeys for user stories;
 *   5. static review of the requirements (ambiguous or unmeasurable wording, missing acceptance criteria,
 *      duplicate ids, TBDs) → open questions;
 *   6. assemble an IEEE 829 / ISO/IEC/IEEE 29119-3 style test plan with a traceability matrix.
 */

export type DocType = 'PRD' | 'FRD' | 'BRD' | 'SRS' | 'Requirements';
export type ReqKind = 'functional' | 'non-functional' | 'business-rule' | 'user-story';
export type Priority = 'Critical' | 'High' | 'Medium' | 'Low';
export type CaseType = 'Positive' | 'Negative' | 'Boundary' | 'False Positive' | 'Security' | 'Performance' | 'Accessibility' | 'E2E' | 'Compatibility';

export interface Constraints {
  ranges: { min?: number; max?: number; unit: string; text: string }[];
  timings: { value: number; unit: string; ms: number; text: string }[];
  formats: string[];
  roles: string[];
  required: boolean;
  attempts?: number;
  /** Lockout / cool-down duration in minutes ("locked for 30 minutes"). */
  lockMinutes?: number;
  /** Rule thresholds: "above $1,000" (gt), "below 18" (lt). */
  thresholds: { value: number; op: 'gt' | 'gte' | 'lt' | 'lte'; unit: string; text: string }[];
  fileTypes: string[];
  percentages: number[];
  /** Time windows relative to an event: "up to 48 hours before check-in". */
  deadlines?: { value: number; unit: string; rel: string; event: string; text: string }[];
}

export interface Requirement {
  id: string;
  text: string;
  section: string;
  kind: ReqKind;
  categories: string[];
  priority: Priority;
  acceptance: string[];
  constraints: Constraints;
  story?: { role: string; want: string; benefit?: string };
  line: number;
  source: 'document' | 'ai';
}

export interface TestCase {
  id: string;
  requirementId: string;
  title: string;
  type: CaseType;
  technique: string;
  priority: Priority;
  preconditions: string;
  steps: string[];
  testData: string;
  expected: string;
  automation: 'Yes' | 'Partial' | 'Manual';
  tags: string[];
  source: 'rules' | 'ai';
}

export interface Finding { requirementId: string; severity: 'High' | 'Medium' | 'Low'; issue: string; suggestion: string }

export interface PlanSection { id: string; title: string; body: string; items?: string[]; table?: { headers: string[]; rows: string[][] } }

export interface Analysis {
  title: string;
  docType: DocType;
  sections: { title: string; requirements: number }[];
  requirements: Requirement[];
  cases: TestCase[];
  findings: Finding[];
  outOfScope: string[];
  assumptions: string[];
  plan: PlanSection[];
  /** Extra risks (e.g. from AI-assisted analysis): [risk, impact, mitigation]. */
  extraRisks?: string[][];
  stats: { requirements: number; cases: number; byType: Record<string, number>; byPriority: Record<string, number>; coverage: number };
}

export interface AnalyseOptions { fileName?: string; docType?: DocType | 'auto'; product?: string; author?: string; date?: string; environments?: string[]; browsers?: string[] }

// ── Vocabulary ──────────────────────────────────────────────────────────
const ID_RE = /^\[?((?:FR|NFR|BR|BRD|FRD|PRD|REQ|RQ|SRS|US|UC|AC|SR|PR|R|F|N|BUS|FUNC|SEC|PERF)[-_. ]?\d{1,4}(?:[.-]\d{1,3}){0,3}[a-z]?)\]?\s*[:.)\-–—]?\s+(.{8,})$/i;
const MODAL_RE = /\b(shall|must|should|is required to|are required to|needs? to|has to|have to|will be able to|can(?:not)?|is able to|may not|must not|shall not|will (?:not )?(?:be )?(?:allow|display|send|show|validate|calculate|generate|notify|provide|support|store|prevent|require|reject|accept|create|update|delete|redirect|log|lock|export|import))\b/i;
const STORY_RE = /\bas an?\s+([^,]{2,60}?),?\s+i\s+(?:want|need|would like|can|should be able)\s+(?:to\s+)?(.+?)(?:,?\s+so\s+(?:that|i can)\s+(.+?))?\.?$/i;
const GWT_RE = /^(?:[-*•]\s*)?(given|when|then|and|but)\b\s*(.+)$/i;
const REQ_HEADING_RE = /requirement|acceptance|criteria|feature|functional|capabilit|business rule|rules|user stor|use case|specification|validation|behaviou?r|scenario/i;
const ACCEPT_HEADING_RE = /acceptance criteria|acceptance tests?|definition of done|^\s*ac\b/i;
const OUT_SCOPE_RE = /out of scope|out-of-scope|non[- ]goals?|exclusions?|not in scope|won'?t have|future (?:scope|phase|release)/i;
const ASSUME_RE = /assumptions?|dependenc|constraints?(?! on)/i;
const SKIP_HEADING_RE = /revision history|document history|change log|table of contents|glossary|approvals?|sign[- ]?off|references|appendix|contents/i;

const CATEGORY_RULES: [string, RegExp][] = [
  ['security', /\b(password|passcode|log ?in|sign ?in|logout|authenticat|authori[sz]|permission|role|access control|encrypt|token|session|otp|mfa|2fa|two[- ]factor|pii|gdpr|hipaa|pci|audit log|lock(?:ed|out)?|captcha|xss|csrf|injection|secure)\w*|\bonly\s+(?:\w+\s+){0,4}(?:users?|managers?|admins?|administrators?|roles?|approvers?|finance|owners?|members?)\b|\b(?:restricted to|allowed to|not (?:be )?(?:able|allowed) to)\b/i],
  ['performance', /\b(within \d|response time|load time|latency|throughput|concurrent|requests per|tps|rps|page load|seconds?\b.*\b(load|respond|render)|p9[59]|scal(?:e|ab))/i],
  ['accessibility', /\b(wcag|accessib|screen reader|keyboard(?:-only| navigation| access)|colou?r contrast|aria|alt text|a11y|section 508)/i],
  ['compatibility', /\b(browser|chrome|firefox|safari|edge|ios|android|mobile|tablet|responsive|device|resolution|viewport)/i],
  ['reliability', /\b(uptime|high availability|availability (?:of|target|sla) ?\d|99\.\d+%|backups?|restore|disaster recovery|recover(?:y|s)? from|failover|retr(?:y|ies)|fault[- ]toleran|offline mode|resilien)/i],
  ['integration', /\b(api|endpoint|webhook|integrat|third[- ]party|sync(?:hroni[sz])?|import|export|sso|saml|oauth|erp|crm|payment gateway|stripe|paypal|sap|salesforce)\w*/i],
  ['payment', /\b(payment|pay|card|checkout|invoice|refund|charge|billing|price|pricing|discount|coupon|promo|tax|vat|fee|currency|amount|total|balance|wallet|reimburs\w*|expense|salary|payroll)\b|[$€£₹]\s?\d/i],
  ['data-validation', /\b(fields?|format|mandatory|required|valid|invalid|characters?|length|digits?|numeric|alphanumeric|email|phone|date|postcode|zip ?code|upload|files?|file size|file type)\b/i],
  ['notification', /\b(email|e-mail|sms|notif|alert|push message|reminder)\w*/i],
  ['reporting', /\b(reports?|reporting|dashboards?|charts?|analytics|export(?:s|ed)? (?:to|as) (?:csv|pdf|excel|xlsx))\b/i],
  ['workflow', /\b(approv|reject|submit|status|workflow|state|escalat|assign|review|draft|publish|cancel)\w*/i],
  ['usability', /\b(user[- ]friendly|intuitive|easy to|usab|help text|tooltip|error message|confirmation)\b/i],
  ['localisation', /\b(locali[sz]|translat|language|i18n|l10n|rtl|time ?zone|date format)\b/i],
];
const NFR_CATS = new Set(['performance', 'accessibility', 'compatibility', 'reliability', 'usability', 'localisation']);
const ACTION_RE = /\b(create|add|submit|save|update|edit|modify|delete|remove|pay|purchase|order|approve|reject|send|upload|import|export|book|register|sign ?up|apply|cancel|transfer|publish|assign|generate|place|charge|refund|search|view|download|share|invite|schedule|reserve)\w*/i;
const VAGUE: [RegExp, string][] = [
  [/\b(fast|quick(?:ly)?|rapid(?:ly)?|responsive|speedy|instant(?:ly)?|real[- ]time|in a timely manner|promptly)\b/i, 'Give a measurable limit, e.g. "p95 response time ≤ 2 s for 100 concurrent users".'],
  [/\b(user[- ]friendly|intuitive|easy to use|easy|simple|seamless|clean|modern|nice|attractive)\b/i, 'Replace with observable criteria (task completion rate, number of steps, a WCAG 2.1 AA target).'],
  [/\b(appropriate|adequate|sufficient|reasonable|suitable|proper(?:ly)?|as needed|as required|if necessary|where applicable|etc\.?|and so on|and\/or)\b/i, 'Spell out exactly which cases, values or conditions apply.'],
  [/\b(robust|reliable|secure|scalable|flexible|efficient|optimal|optimi[sz]ed|high[- ]quality|best[- ]in[- ]class|state[- ]of[- ]the[- ]art)\b/i, 'State a measurable target (uptime %, OWASP ASVS level, max load, error budget).'],
  [/\b(some|several|many|few|various|multiple|a lot of|large|small|most|minimal|approximately|about|around)\b/i, 'Use exact numbers or ranges.'],
  [/\b(tbd|tbc|to be (?:decided|confirmed|defined)|todo|\?\?)\b/i, 'Resolve the open item before test design is baselined.'],
  [/\b(support|handle|manage|process)s?\b(?![^.]*\b(by|when|within|up to|at least|maximum|minimum)\b)/i, 'Say what "support/handle" means in behaviour: inputs, outputs, and error cases.'],
];
const ROLE_RE = /\b(super ?admins?|admins?|administrators?|managers?|approvers?|supervisors?|customers?|guests?|anonymous users?|visitors?|members?|employees?|agents?|operators?|editors?|viewers?|authors?|reviewers?|finance(?: users?| team)?|hr(?: users?)?|students?|teachers?|patients?|doctors?|vendors?|sellers?|buyers?|merchants?|owners?|tenants?|auditors?)\b/gi;
const FORMAT_RULES: [string, RegExp][] = [
  ['email address', /\be-?mail\b/i],
  ['phone number', /\b(phone|mobile number|telephone|msisdn)\b/i],
  ['date', /\b(date|dob|birth ?day|dd\/mm|mm\/dd|yyyy)\b/i],
  ['URL', /\b(url|link|website|web address)\b/i],
  ['postcode', /\b(post ?code|zip ?code|postal code|pin ?code)\b/i],
  ['currency amount', /\b(amount|price|currency|\$|€|£|₹|usd|eur|gbp|inr)\b/i],
  ['password policy', /\bpassword\b.*\b(upper|lower|digit|number|special|symbol|complex|characters?)\b/i],
  ['file upload', /\b(upload|attachment|file (?:type|size|format)|\.pdf|\.jpg|\.png|mb\b|kb\b)\b/i],
  ['numeric', /\b(numeric|number only|digits?|integer|decimal|quantity)\b/i],
];

// ── Helpers ─────────────────────────────────────────────────────────────
const clean = (s: string) => s.replace(/^[-*•▪◦●○■□➢➤✓✔]\s*/, '').replace(/^\d{1,2}[.)]\s+(?=[A-Za-z])/, '').replace(/\s+/g, ' ').trim();
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const sentenceCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const shorten = (s: string, n = 90) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…');
const unitMs = (v: number, u: string) => (/^m(s|illi)/i.test(u) ? v : /^min/i.test(u) ? v * 60_000 : /^h/i.test(u) ? v * 3_600_000 : v * 1000);
const ordinal = (n: number) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const lowerPriority = (p: Priority): Priority => (p === 'Critical' ? 'High' : p === 'High' ? 'Medium' : 'Low');

/** The behaviour a requirement asks for, phrased as an action ("the system shall X" → "X"). */
function behaviourOf(r: Requirement) {
  if (r.story) return r.story.want.replace(/\.$/, '');
  const whole = r.text.replace(/\.$/, '').replace(/^(the|a|an)\s+/i, '');
  const m = r.text.match(/^(.*?)\b(?:shall|must|should|will|needs? to|is required to|has to|can|is able to)\s+(?:be able to\s+)?(.+)$/i);
  if (!m) return whole;
  const who = m[1].replace(/^(the|a|an)\s+/i, '').trim();
  const verb = m[2].replace(/\.$/, '');
  // "The description must be between 10 and 500 characters": the subject carries the meaning, keep it.
  if (/^(be|have|meet|work|load|contain|include|remain|stay|not)\b/i.test(verb) || (who && !/^(system|application|app|platform|portal|solution|software|service|website|site|tool|product|it|users?)$/i.test(who))) return whole;
  return verb;
}
function actorOf(r: Requirement) {
  if (r.story) return r.story.role;
  const m = r.text.match(/^(?:the\s+)?([a-z][\w\s-]{1,30}?)\s+(?:shall|must|should|will|can|is able to|needs? to)\b/i);
  const who = m?.[1]?.trim() ?? '';
  return /^(system|application|app|platform|portal|solution|software|service|website|site|tool|product|it)$/i.test(who) || !who ? (r.constraints.roles[0] ?? 'user') : who;
}

export function extractConstraints(text: string): Constraints {
  const c: Constraints = {
    ranges: [], timings: [], formats: [], roles: [], thresholds: [], fileTypes: [], percentages: [],
    required: /\b(required|mandatory|must be (?:provided|entered|filled|completed)|cannot be (?:empty|blank)|must not be (?:empty|blank))\b/i.test(text)
      || /\brequires?\b[^.;]*\b(field|amount|name|e-?mail|date|category|input|value|address|number|password|description|reason|comment|title|quantity)s?\b/i.test(text),
  };
  // Unit: any word after the number except glue words ("between 10 and 500 claims" → claims).
  const unit = '([a-z%$€£₹]+)?';
  const STOP = /^(and|or|to|of|for|per|in|on|at|the|a|an|is|are|be|by|with|from|than|each|every)$/i;
  const fixUnit = (u?: string) => (u && !STOP.test(u) ? u.toLowerCase() : '');
  const num = '([$€£₹]?\\d[\\d,]*(?:\\.\\d+)?)';
  const n = (s: string) => Number(s.replace(/[$€£₹,]/g, ''));
  const TIME_UNIT = /^(ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|hours?|hrs?)$/i;
  for (const m of text.matchAll(new RegExp(`\\bbetween\\s+${num}\\s*${unit}\\s+and\\s+${num}\\s*${unit}`, 'gi'))) c.ranges.push({ min: n(m[1]), max: n(m[3]), unit: fixUnit(m[4]) || fixUnit(m[2]), text: m[0].trim() });
  for (const m of text.matchAll(new RegExp(`\\b${num}\\s*(?:-|–|to)\\s*${num}\\s+${unit}`, 'gi'))) if (fixUnit(m[3])) c.ranges.push({ min: n(m[1]), max: n(m[2]), unit: fixUnit(m[3]), text: m[0].trim() });
  for (const m of text.matchAll(new RegExp(`\\b(?:at least|minimum(?: of)?|min\\.?|no (?:less|fewer) than|not less than|>=|≥)\\s*${num}\\s*${unit}`, 'gi'))) {
    if (TIME_UNIT.test(m[2] ?? '')) continue;
    if (!c.ranges.some((r) => r.min === n(m[1]))) c.ranges.push({ min: n(m[1]), unit: fixUnit(m[2]), text: m[0].trim() });
  }
  for (const m of text.matchAll(new RegExp(`\\b(?:at most|maximum(?: of)?|max\\.?|up to|no more than|not more than|not (?:to )?exceed|cannot exceed|must not exceed|limited to|<=|≤)\\s*${num}\\s*${unit}`, 'gi'))) {
    if (TIME_UNIT.test(m[2] ?? '')) continue;
    const v = n(m[1]);
    const u = fixUnit(m[2]);
    const open = c.ranges.find((r) => r.max === undefined && r.min !== undefined && r.min < v && (!r.unit || !u || r.unit === u));
    if (open) { open.max = v; open.text += ' … ' + m[0].trim(); } else if (!c.ranges.some((r) => r.max === v)) c.ranges.push({ max: v, unit: u, text: m[0].trim() });
  }
  // Rule thresholds: "claims above $1,000 require …", "users under 18 cannot …".
  for (const m of text.matchAll(new RegExp(`\\b(above|over|more than|greater than|exceeding|in excess of|below|under|less than|fewer than)\\s+${num}\\s*${unit}`, 'gi'))) {
    if (TIME_UNIT.test(m[3] ?? '') || c.ranges.some((r) => r.text.includes(m[0].trim()))) continue;
    const op = /above|over|more|greater|exceed|excess/i.test(m[1]) ? 'gt' : 'lt';
    const money = m[2].match(/[$€£₹]/)?.[0];
    const u = money ? '' : fixUnit(m[3]);
    const realUnit = u && !/^(requires?|must|shall|should|can|cannot|will|needs?|are|is|gets?|has|have|do|does|may|need|trigger\w*)$/.test(u) ? u : '';
    c.thresholds.push({ value: n(m[2]), op, unit: money ?? realUnit, text: `${m[1]} ${m[2]}${realUnit ? ' ' + realUnit : ''}` });
  }
  c.deadlines = [...text.matchAll(/\b(up to|at least|no later than|not later than|within|more than|less than)\s+(\d+)\s*(minutes?|hours?|days?|weeks?|months?)\s+(before|after|prior to|of)\s+(?:the\s+)?([a-z][\w-]*(?:\s[\w-]+)?)/gi)]
    .map((m) => ({ value: Number(m[2]), unit: m[3].toLowerCase().replace(/s$/, ''), rel: `${m[1].toLowerCase()}|${m[4].toLowerCase()}`, event: m[5].replace(/[;,.].*$/, ''), text: m[0] }));
  const lock = text.match(/\b(?:lock(?:ed|s)?|block(?:ed|s)?|suspend(?:ed|s)?|disabled?)\b[^.;]*?\bfor\s+(\d+)\s*(minutes?|mins?|hours?|hrs?)\b/i);
  if (lock) c.lockMinutes = Number(lock[1]) * (/^h/i.test(lock[2]) ? 60 : 1);
  c.fileTypes = [...new Set([...text.matchAll(/\b(pdf|jpe?g|png|gif|webp|heic|tiff?|docx?|xlsx?|csv|txt|zip|mp4|mov)\b/gi)].map((m) => m[1].toUpperCase().replace('JPEG', 'JPG')))];
  for (const m of text.matchAll(/\b(?:within|in under|in less than|under|less than|no (?:longer|more) than|<=?|≤)\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|hours?)\b/gi)) {
    const v = Number(m[1]);
    c.timings.push({ value: v, unit: m[2].toLowerCase(), ms: unitMs(v, m[2]), text: m[0] });
  }
  const att = text.match(/\b(\d+)\s+(?:consecutive\s+)?(?:failed|unsuccessful|invalid|incorrect|wrong)\s+(?:log ?in\s+|sign ?in\s+|password\s+)?attempts?\b/i) ?? text.match(/\bafter\s+(\d+)\s+(?:failed|unsuccessful|invalid)\b/i);
  if (att) c.attempts = Number(att[1]);
  for (const m of text.matchAll(/\b(\d+(?:\.\d+)?)\s*%/g)) c.percentages.push(Number(m[1]));
  for (const [name, re] of FORMAT_RULES) if (re.test(text)) c.formats.push(name);
  c.roles = [...new Set([...text.matchAll(ROLE_RE)].map((m) => m[1].toLowerCase().replace(/s$/, '').replace(/^administrator$/, 'admin')))];
  // Timing "ranges" (e.g. 30 minutes) are timings, not input lengths; attempts are a lockout rule.
  c.ranges = c.ranges.filter((r) => !/^(attempts?|times)$/.test(r.unit) || c.attempts === undefined);
  return c;
}

function categorise(text: string, section: string) {
  const hay = `${text} ${section}`;
  return CATEGORY_RULES.filter(([, re]) => re.test(hay)).map(([k]) => k);
}

function priorityOf(text: string, cats: string[]): Priority {
  const explicit = text.match(/\b(?:priority|prio)\s*[:=-]?\s*(critical|high|medium|med|low|p[0-4]|must|should|could)\b/i)?.[1]?.toLowerCase()
    ?? text.match(/\((critical|high|medium|low|p[0-4])\)/i)?.[1]?.toLowerCase()
    ?? text.match(/\b(must have|should have|could have|nice to have|won'?t have)\b/i)?.[1]?.toLowerCase();
  if (explicit) {
    if (/critical|p0/.test(explicit)) return 'Critical';
    if (/high|p1|must/.test(explicit)) return 'High';
    if (/med|p2|should/.test(explicit)) return 'Medium';
    return 'Low';
  }
  const mandatory = /\b(shall|must|is required to|are required to|has to|have to|mandatory|requires?|only)\b/i.test(text);
  if (mandatory && (cats.includes('security') || cats.includes('payment'))) return 'Critical';
  if (mandatory) return 'High';
  if (/\b(should|will)\b/i.test(text)) return 'Medium';
  if (/\b(could|may|optionally|nice to have|optional)\b/i.test(text)) return 'Low';
  return cats.includes('security') || cats.includes('payment') ? 'High' : 'Medium';
}

// ── Document structure ──────────────────────────────────────────────────
interface Line { text: string; n: number; heading?: number; table?: string[] }

function lines(text: string): Line[] {
  const out: Line[] = [];
  text.split('\n').forEach((raw, i) => {
    const t = raw.trim();
    if (!t) return;
    const md = t.match(/^(#{1,6})\s+(.+)$/);
    if (md) return void out.push({ text: md[2].trim(), n: i + 1, heading: md[1].length });
    if (/^\|.*\|$/.test(t)) {
      const cells = t.slice(1, -1).split('|').map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c) || !c)) return; // markdown separator row
      return void out.push({ text: t, n: i + 1, table: cells });
    }
    // Numbered headings ("3.2 Checkout", "4. Functional Requirements") and short Title/ALL-CAPS lines.
    const num = t.match(/^(\d{1,2}(?:\.\d{1,2}){0,3})\.?\s+([A-Z][^.!?:]{2,70})$/);
    if (num && !MODAL_RE.test(t) && !ID_RE.test(t)) return void out.push({ text: num[2].trim(), n: i + 1, heading: num[1].split('.').length });
    if (t.length <= 60 && /^[A-Z][A-Z0-9 &/,-]{3,}$/.test(t) && /[A-Z]{3}/.test(t)) return void out.push({ text: sentenceCase(t.toLowerCase()), n: i + 1, heading: 2 });
    out.push({ text: t, n: i + 1 });
  });
  return out;
}

export function detectDocType(text: string, fileName = ''): DocType {
  const hay = `${fileName} ${text.slice(0, 6000)}`.toLowerCase();
  if (/\bbrd\b|business requirements? (?:document|specification)/.test(hay)) return 'BRD';
  if (/\bfrd\b|functional requirements? (?:document|specification)|\bfsd\b|functional specification/.test(hay)) return 'FRD';
  if (/\bprd\b|product requirements? (?:document|spec)/.test(hay)) return 'PRD';
  if (/\bsrs\b|software requirements? specification/.test(hay)) return 'SRS';
  const brd = (hay.match(/business (?:objective|need|rule|case|goal)|stakeholder|roi\b|as-is|to-be/g) ?? []).length;
  const frd = (hay.match(/\bshall\b|functional requirement|system shall|fr-\d/g) ?? []).length;
  const prd = (hay.match(/user stor|as an? [a-z]+, i want|persona|success metric|mvp|release/g) ?? []).length;
  const top = Math.max(brd, frd, prd);
  if (!top) return 'Requirements';
  return top === prd ? 'PRD' : top === frd ? 'FRD' : 'BRD';
}

function titleOf(ls: Line[], fileName = '') {
  // A short opening line before any heading is the title (PDFs lose heading markup).
  const first0 = ls[0];
  if (first0 && !first0.heading && !first0.table && first0.text.length <= 100 && !/[.:;]$/.test(first0.text) && !MODAL_RE.test(first0.text) && !ID_RE.test(first0.text) && ls.slice(1, 4).some((l) => l.heading)) return first0.text;
  const h = ls.find((l) => l.heading && !SKIP_HEADING_RE.test(l.text) && l.text.length > 3);
  const first = ls.find((l) => !l.table && l.text.length > 3 && l.text.length < 100);
  const fromFile = fileName.replace(/\.[a-z]+$/i, '').replace(/[_-]+/g, ' ').trim();
  return shorten((h ?? first)?.text ?? fromFile ?? 'Requirements', 100);
}

// ── Extraction ──────────────────────────────────────────────────────────
export function extractRequirements(text: string) {
  const ls = lines(text);
  const reqs: Requirement[] = [];
  const outOfScope: string[] = [];
  const assumptions: string[] = [];
  const findings: Finding[] = [];
  const stack: string[] = [];
  let section = 'General';
  let mode: 'normal' | 'accept' | 'out' | 'assume' | 'skip' = 'normal';
  let reqHeading = false;
  let last: Requirement | null = null;
  let table: { cols: { id: number; text: number; prio: number; ac: number }; header: string[] } | null = null;
  const seen = new Map<string, Requirement>();
  let auto = 0;

  const add = (raw: string, n: number, id?: string, extra: Partial<Requirement> = {}) => {
    const t = clean(raw);
    if (t.length < 12 || t.split(' ').length < 3) return null;
    const key = norm(t);
    if (seen.has(key)) return seen.get(key)!;
    const explicit = id?.toUpperCase().replace(/[_ ]/, '-');
    if (explicit && reqs.some((r) => r.id === explicit)) findings.push({ requirementId: explicit, severity: 'Medium', issue: `Requirement id ${explicit} is used more than once.`, suggestion: 'Give every requirement a unique id so test cases and defects trace to exactly one requirement.' });
    const cats = categorise(t, section);
    const story = t.match(STORY_RE);
    const r: Requirement = {
      id: explicit && !reqs.some((x) => x.id === explicit) ? explicit : `REQ-${String(++auto).padStart(3, '0')}`,
      text: t, section, kind: 'functional', categories: cats, priority: priorityOf(t, cats), acceptance: [],
      constraints: extractConstraints(t), line: n, source: 'document', ...extra,
    };
    // An FR id or a "Functional requirements" section is the author's own classification: keep it functional.
    const declaredFunctional = /^(?:FR|FUNC|F)[-_. ]?\d/i.test(id ?? '') || (/\bfunctional\b/i.test(section) && !/non[- ]functional/i.test(section));
    if (story) { r.kind = 'user-story'; r.story = { role: story[1].trim(), want: story[2].trim(), benefit: story[3]?.trim() }; }
    else if (!declaredFunctional && cats.some((c) => NFR_CATS.has(c)) && !ACTION_RE.test(t)) r.kind = 'non-functional';
    else if (/\bnfr|non[- ]functional/i.test(`${id ?? ''} ${section}`)) r.kind = 'non-functional';
    else if (/\b(business rule|policy)\b/i.test(section) || /^BR/i.test(id ?? '') || (cats.includes('payment') && /\b(calculat|discount|tax|fee|rate|eligib|threshold|limit)\w*/i.test(t))) r.kind = 'business-rule';
    reqs.push(r);
    seen.set(key, r);
    return r;
  };

  // A level-1 heading that opens the document is its title, not a section.
  const titleIdx = ls.findIndex((l) => l.heading);
  const hasTitle = titleIdx >= 0 && titleIdx <= 2 && ls[titleIdx].heading === 1 && ls.slice(titleIdx + 1).some((l) => l.heading && l.heading > 1) && !ls.slice(titleIdx + 1).some((l) => l.heading === 1);
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    if (l.heading && hasTitle && i === titleIdx) continue;
    if (l.heading) {
      stack.length = Math.min(stack.length, l.heading - 1);
      stack[l.heading - 1] = l.text;
      section = stack.filter(Boolean).slice(-2).join(' › ') || l.text;
      mode = OUT_SCOPE_RE.test(l.text) ? 'out' : ACCEPT_HEADING_RE.test(l.text) ? 'accept' : ASSUME_RE.test(l.text) ? 'assume' : SKIP_HEADING_RE.test(l.text) ? 'skip' : 'normal';
      reqHeading = REQ_HEADING_RE.test(l.text);
      if (mode !== 'accept') last = null;
      table = null;
      continue;
    }
    if (mode === 'skip') continue;

    // Tables: find the requirement-ish columns from the header row.
    if (l.table) {
      const cells = l.table;
      if (!table) {
        const h = cells.map((c) => c.toLowerCase());
        const col = (re: RegExp) => h.findIndex((c) => re.test(c));
        const cols = { id: col(/^(req(uirement)?\s*)?(id|#|no\.?|ref)/), text: col(/requirement|description|feature|story|statement|rule|functionality|details?/), prio: col(/priority|moscow|importance/), ac: col(/acceptance|criteria|expected/) };
        if (cols.text >= 0) { table = { cols, header: cells }; continue; }
        table = { cols: { id: -1, text: -1, prio: -1, ac: -1 }, header: cells };
      }
      if (table.cols.text >= 0) {
        const c = table.cols;
        const body = cells[c.text] ?? '';
        const prio = c.prio >= 0 ? cells[c.prio] : '';
        const r = add(`${body}${prio ? ` (priority ${prio})` : ''}`, l.n, c.id >= 0 && /\d/.test(cells[c.id] ?? '') ? cells[c.id] : undefined);
        if (r) {
          r.text = clean(body);
          if (c.ac >= 0 && cells[c.ac]) r.acceptance.push(...cells[c.ac].split(/\s+\/\s+|;\s*/).map(clean).filter((x) => x.length > 3));
          last = r;
        }
        continue;
      }
      const joined = cells.filter(Boolean).join(' — ');
      if (MODAL_RE.test(joined) || STORY_RE.test(joined)) last = add(joined, l.n) ?? last;
      continue;
    }

    const t = l.text;
    if (mode === 'out') { if (t.length > 3) outOfScope.push(clean(t)); continue; }
    if (mode === 'assume') { if (t.length > 3) assumptions.push(clean(t)); continue; }

    if (/^acceptance criteria\s*:?\s*$/i.test(clean(t))) { mode = 'accept'; continue; }
    const gwt = t.match(GWT_RE);
    if (gwt && last) { last.acceptance.push(`${sentenceCase(gwt[1].toLowerCase())} ${gwt[2].trim()}`); continue; }
    if (mode === 'accept' && last && /^[-*•]|^\d+[.)]/.test(t)) { last.acceptance.push(clean(t)); continue; }
    const inlineAc = t.match(/^acceptance criteria\s*:\s*(.+)$/i);
    if (inlineAc && last) { last.acceptance.push(...inlineAc[1].split(/;\s*/).map(clean)); continue; }

    const idm = clean(t).match(ID_RE);
    if (idm) {
      // Table rows flattened by PDF extraction end with the priority column: "FR-1 The system shall … High".
      const pm = idm[2].match(/^(.*[a-z0-9.)"'])\s+(critical|high|medium|low|p[0-4]|must|should|could)$/i);
      const r = pm ? add(`${pm[1]} (priority ${pm[2]})`, l.n, idm[1]) : add(idm[2], l.n, idm[1]);
      if (r && pm) r.text = clean(pm[1]);
      last = r ?? last;
      mode = mode === 'accept' ? 'normal' : mode;
      continue;
    }
    if (STORY_RE.test(t)) { last = add(t, l.n) ?? last; continue; }
    const bullet = /^[-*•]|^\d+[.)]\s/.test(t);
    // Long paragraphs: split into sentences and keep the normative ones.
    const sentences = t.length > 220 ? t.split(/(?<=[.!?])\s+(?=[A-Z])/) : [t];
    let took = false;
    for (const s of sentences) {
      if (MODAL_RE.test(s) && s.length >= 20 && !/^(this|the purpose of this) (document|section)/i.test(s)) { last = add(s, l.n) ?? last; took = true; }
    }
    if (!took && bullet && reqHeading && t.length >= 15) last = add(t, l.n) ?? last;
  }

  return { lines: ls, requirements: reqs, outOfScope, assumptions, findings };
}

// ── Static review of requirements ──────────────────────────────────────
export function reviewRequirements(reqs: Requirement[]): Finding[] {
  const out: Finding[] = [];
  for (const r of reqs) {
    for (const [re, suggestion] of VAGUE) {
      const m = r.text.match(re);
      if (m) { out.push({ requirementId: r.id, severity: /tbd|tbc|to be/i.test(m[0]) ? 'High' : 'Medium', issue: `Ambiguous or unmeasurable wording: "${m[0]}".`, suggestion }); break; }
    }
    if (r.kind === 'non-functional' && !r.constraints.timings.length && !r.constraints.percentages.length && !r.constraints.ranges.length && !/wcag|aa\b|aaa\b|level a|chrome|firefox|safari|edge|ios|android/i.test(r.text)) {
      out.push({ requirementId: r.id, severity: 'High', issue: 'Non-functional requirement without a measurable target, so a pass/fail verdict is not possible.', suggestion: 'Add a metric and threshold (e.g. response time, uptime %, WCAG level, supported browser versions).' });
    }
    if (r.kind === 'user-story' && !r.acceptance.length) out.push({ requirementId: r.id, severity: 'Medium', issue: 'User story has no acceptance criteria.', suggestion: 'Add Given/When/Then acceptance criteria covering the main, alternate and error paths.' });
    if (r.constraints.required && !/\b(error|message|warn|highlight|prevent|block|reject|not (?:be )?(?:allowed|saved|submitted))\b/i.test(r.text) && !r.acceptance.some((a) => /error|message|reject|prevent/i.test(a))) {
      out.push({ requirementId: r.id, severity: 'Low', issue: 'Mandatory input is stated but the behaviour for missing or invalid input is not.', suggestion: 'Specify the validation message, where it appears and whether partial data is kept.' });
    }
    if (/\b(and|or)\b.*\b(and|or)\b.*\b(and|or)\b/i.test(r.text) && r.text.length > 220) out.push({ requirementId: r.id, severity: 'Low', issue: 'Compound requirement (several behaviours in one statement).', suggestion: 'Split into atomic requirements so each can pass or fail on its own.' });
    if (/\b(should|may|could)\b/i.test(r.text) && !/\b(shall|must)\b/i.test(r.text) && r.priority !== 'Low') out.push({ requirementId: r.id, severity: 'Low', issue: '"should/may" leaves it unclear whether this is mandatory.', suggestion: 'Confirm whether this is a must-have for the release (MoSCoW).' });
  }
  return out;
}

// ── Test design ─────────────────────────────────────────────────────────
function boundaryCases(r: Requirement, base: Omit<TestCase, 'id' | 'title' | 'type' | 'technique' | 'steps' | 'testData' | 'expected'>, subject: string): Omit<TestCase, 'id'>[] {
  const out: Omit<TestCase, 'id'>[] = [];
  for (const th of r.constraints.thresholds.slice(0, 2)) {
    const money = /[$€£₹]/.test(th.unit);
    const step = money || !Number.isInteger(th.value) ? 0.01 : 1;
    const fmt = (v: number) => (money ? `${th.unit}${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : `${+v.toFixed(2)}${th.unit ? ' ' + th.unit : ''}`);
    const inside = th.op === 'gt' ? th.value + step : th.value - step;
    out.push(
      { ...base, title: `Rule "${th.text}" does not apply at exactly ${fmt(th.value)}`, type: 'Boundary', technique: 'Boundary value analysis (rule threshold)', steps: [`Use a value of exactly ${fmt(th.value)}.`, `Perform: ${subject}.`], testData: fmt(th.value), expected: `The threshold is exclusive ("${th.text}"), so the rule is NOT applied at ${fmt(th.value)}. If the business intends "${th.op === 'gt' ? 'at or above' : 'at or below'}", raise it as a question.` },
      { ...base, title: `Rule "${th.text}" applies at ${fmt(inside)}`, type: 'Boundary', technique: 'Boundary value analysis (rule threshold)', steps: [`Use a value of ${fmt(inside)}.`, `Perform: ${subject}.`], testData: fmt(inside), expected: `The rule is applied: ${shorten(r.text, 160)}` },
    );
  }
  for (const rg of r.constraints.ranges.slice(0, 3)) {
    const unit = rg.unit || 'units';
    const step = /^(mb|kb|gb|%|percent)$/.test(unit) || !Number.isInteger(rg.min ?? rg.max ?? 1) ? 0.01 : 1;
    const pts: [number, boolean][] = [];
    if (rg.min !== undefined) pts.push([+(rg.min - step).toFixed(2), false], [rg.min, true]);
    if (rg.max !== undefined) pts.push([rg.max, true], [+(rg.max + step).toFixed(2), false]);
    if (rg.min !== undefined && rg.max !== undefined && rg.max - rg.min > 2) pts.splice(2, 0, [Math.round((rg.min + rg.max) / 2), true]);
    for (const [v, ok] of pts) {
      if (v < 0) continue;
      out.push({ ...base, title: `${sentenceCase(subject)}: ${v} ${unit} is ${ok ? 'accepted' : 'rejected'} (limit: ${rg.text})`, type: 'Boundary', technique: 'Boundary value analysis',
        priority: ok ? base.priority : lowerPriority(base.priority) === 'Low' ? 'Medium' : lowerPriority(base.priority),
        steps: [`Prepare input with exactly ${v} ${unit}.`, `Perform: ${subject}.`, ok ? 'Confirm the result.' : 'Observe validation feedback.'],
        testData: `${v} ${unit}`, expected: ok ? `Accepted and processed normally; ${v} ${unit} is within the allowed limit.` : `Rejected with a clear message stating the limit (${rg.text}); nothing is saved or processed.` });
    }
  }
  if (r.constraints.attempts) {
    const n = r.constraints.attempts;
    out.push(
      { ...base, title: `${n - 1} consecutive failed attempts do not trigger the lockout`, type: 'Boundary', technique: 'Boundary value analysis / state transition', steps: [`Fail ${n - 1} times in a row.`, 'Try again with valid input.'], testData: `${n - 1} invalid attempts, then valid`, expected: 'Not locked; the valid attempt succeeds and the failure counter resets.' },
      { ...base, title: `The ${ordinal(n)} consecutive failed attempt triggers the lockout`, type: 'Boundary', technique: 'Boundary value analysis / state transition', priority: 'Critical', steps: [`Fail ${n} times in a row.`, 'Try again with valid input.'], testData: `${n} invalid attempts, then valid`, expected: 'Locked as specified; even valid input is refused until the lockout ends or is cleared; the event is logged.' },
      { ...base, title: `A successful attempt before the limit resets the failure counter`, type: 'Positive', technique: 'State transition', steps: [`Fail ${n - 1} times.`, 'Succeed once, sign out.', `Fail ${n - 1} more times.`], testData: 'Mixed attempts', expected: 'Not locked: the counter reset after the successful attempt.' },
    );
  }
  for (const d of (r.constraints.deadlines ?? []).slice(0, 2)) {
    const [kw, rel] = d.rel.split('|');
    const unitN = `${d.value} ${d.unit}${d.value === 1 ? '' : 's'}`;
    const inside = /up to|no later|not later|within|less than/.test(kw);
    out.push(
      { ...base, title: `Window "${d.text}": exactly ${unitN} ${rel} ${d.event}`, type: 'Boundary', technique: 'Boundary value analysis (time window)', automation: 'Partial',
        steps: [`Set up the ${d.event} so that the action happens exactly ${unitN} ${rel} it (control the clock or test data).`, `Perform: ${subject}.`], testData: `Exactly ${unitN} ${rel} ${d.event}`,
        expected: `${inside ? 'Inside' : 'Outside'} the window as written ("${d.text}"); the behaviour matches the requirement exactly at the edge. Confirm with the product owner whether the edge is inclusive.` },
      { ...base, title: `Window "${d.text}": 1 minute past the edge`, type: 'Boundary', technique: 'Boundary value analysis (time window)', automation: 'Partial',
        steps: [`Repeat with the action 1 minute on the other side of the ${unitN} edge.`, `Perform: ${subject}.`], testData: `${unitN} ± 1 minute`, expected: 'The opposite outcome to the in-window case (e.g. free vs. charged, allowed vs. refused), with a clear message to the user.' },
    );
  }
  if (r.constraints.lockMinutes) {
    const m = r.constraints.lockMinutes;
    out.push({ ...base, title: `Lockout lasts exactly ${m} minutes`, type: 'Boundary', technique: 'Boundary value analysis (time)', automation: 'Partial',
      steps: ['Trigger the lockout.', `Try valid input at ${m - 1} minutes (shift the server clock or use a test hook).`, `Try valid input just after ${m} minutes.`], testData: `${m - 1} min and ${m} min + 1 s after lockout`, expected: `Refused at ${m - 1} minutes; accepted after ${m} minutes.` });
  }
  return out;
}

export function designCases(r: Requirement): Omit<TestCase, 'id'>[] {
  const subject = shorten(behaviourOf(r), 80);
  const actor = actorOf(r);
  const pre = [`Signed in as ${/^(user|system)$/i.test(actor) ? 'a user with the required permission' : actor}`, r.section !== 'General' ? `on ${r.section}` : ''].filter(Boolean).join(' ') + '.';
  const tagFor = (extra: string[] = []) => [...new Set(['@regression', ...extra])];
  const base = { requirementId: r.id, priority: r.priority, preconditions: pre, automation: 'Yes' as const, tags: tagFor(), source: 'rules' as const };
  const cats = new Set(r.categories);
  const out: Omit<TestCase, 'id'>[] = [];
  const isAction = ACTION_RE.test(r.text) || r.kind === 'user-story';
  const calc = cats.has('payment') && /\b(calculat\w*|totals?|discounts?|tax(?:es)?|vat|fees?|rates?|round(?:ed|ing)?|reimburs\w*|interest|commission|per (?:km|mile|hour|day|night|unit|item))\b/i.test(r.text)
    && (/\d/.test(r.text) || /\b(calculat|round)/i.test(r.text));
  const access = /\b(permissions?|authori[sz]\w*|access control|roles?|restricted|allowed to|not allowed|unauthori[sz]ed)\b/i.test(r.text)
    || /\bonly\s+(?:\w+\s+){0,3}(?:users?|managers?|admins?|administrators?|roles?|approvers?|finance|owners?|members?|employees?|customers?|staff)\b/i.test(r.text);
  const nfr = r.kind === 'non-functional';

  // Positive: one per acceptance criterion (Given/When/Then mapped to pre / steps / expected), else the main flow.
  const gw = r.acceptance.filter(Boolean);
  if (gw.length) {
    const scenarios: string[][] = [];
    for (const a of gw) { if (/^given\b/i.test(a) || !scenarios.length) scenarios.push([a]); else scenarios[scenarios.length - 1].push(a); }
    scenarios.slice(0, 6).forEach((sc, i) => {
      const given = sc.filter((s) => /^(given|and)\b/i.test(s) && !sc.some((x, j) => j < sc.indexOf(s) && /^(when|then)\b/i.test(x)));
      const whens = sc.filter((s, j) => /^when\b/i.test(s) || (/^and\b/i.test(s) && sc.slice(0, j).reverse().find((x) => /^(when|then)\b/i.test(x))?.match(/^when/i)));
      const thens = sc.filter((s, j) => /^then\b/i.test(s) || (/^(and|but)\b/i.test(s) && sc.slice(0, j).reverse().find((x) => /^(when|then)\b/i.test(x))?.match(/^then/i)));
      const plain = !given.length && !whens.length && !thens.length;
      const negative = /\b(invalid|error|not|cannot|fail|reject|denied|wrong|expired|missing|empty)\b/i.test(sc.join(' '));
      out.push({ ...base, title: plain ? `AC${i + 1}: ${shorten(sc[0], 100)}` : `AC${i + 1}: ${shorten((thens[0] ?? whens[0] ?? sc[0]).replace(/^(then|when|and)\s+/i, ''), 100)}`,
        type: negative ? 'Negative' : 'Positive', technique: 'Acceptance criteria (scenario-based)',
        preconditions: given.length ? given.map((g) => g.replace(/^(given|and)\s+/i, '')).join('; ') : pre,
        steps: plain ? [`Perform: ${subject}.`, `Check: ${sc[0]}`] : (whens.length ? whens : [`Perform: ${subject}`]).map((w) => sentenceCase(w.replace(/^(when|and)\s+/i, '')) + '.'),
        testData: 'As stated in the acceptance criterion', expected: plain ? sc[0] : (thens.length ? thens : sc.slice(-1)).map((t) => sentenceCase(t.replace(/^(then|and|but)\s+/i, ''))).join('; ') });
    });
  } else if (!nfr && !calc) {
    const data = [r.constraints.fileTypes.length ? `One file of each allowed type: ${r.constraints.fileTypes.join(', ')}` : '', r.constraints.formats.filter((f) => f !== 'file upload').length ? `Valid ${r.constraints.formats.filter((f) => f !== 'file upload').join(', ')}` : ''].filter(Boolean).join('; ');
    out.push({ ...base, title: `${sentenceCase(subject)}: valid flow succeeds`, type: 'Positive', technique: 'Equivalence partitioning (valid class)',
      steps: [`Open the screen or API for: ${subject}.`, 'Provide valid input for every field (one value from each valid class).', 'Submit / confirm.'],
      testData: data || 'Representative valid data',
      expected: `Behaves as specified: "${shorten(r.text, 160)}". A confirmation is shown and the result persists after reload.`, tags: tagFor(r.priority === 'Critical' || r.priority === 'High' ? ['@smoke'] : []) });
  }

  if (r.kind === 'user-story') {
    out.push({ ...base, title: `End-to-end: as ${/^(an?|the)\s/i.test(r.story!.role) ? '' : /^[aeiou]/i.test(r.story!.role) ? 'an ' : 'a '}${shorten(r.story!.role, 30)}, ${shorten(r.story!.want, 70)}`, type: 'E2E', technique: 'Use-case / user journey',
      steps: [`Sign in as ${r.story!.role}.`, `Navigate from the landing page to the feature.`, `Complete: ${r.story!.want}.`, 'Verify the outcome on every screen that shows it (lists, details, notifications).'],
      testData: 'Realistic persona data', expected: r.story!.benefit ? `The ${r.story!.role} achieves the goal: ${r.story!.benefit}.` : 'The journey completes without errors and the result is visible.', tags: tagFor(['@e2e']) });
  }

  // Negative: invalid classes for the inputs the requirement mentions.
  if (r.constraints.required) out.push({ ...base, title: `${sentenceCase(subject)}: missing mandatory input is rejected`, type: 'Negative', technique: 'Equivalence partitioning (invalid class)', priority: lowerPriority(r.priority) === 'Low' ? 'Medium' : lowerPriority(r.priority),
    steps: ['Leave each mandatory field empty in turn (also whitespace-only).', 'Submit.'], testData: 'Empty and whitespace-only values', expected: 'Submission is blocked; each missing field is identified with a clear message; no record is created.' });
  for (const f of r.constraints.formats.filter((x) => x !== 'file upload').slice(0, 3)) {
    const bad: Record<string, string> = { 'email address': 'user@, user@@x.com, user@x', 'phone number': 'letters, too few digits, +999…', date: '31/02/2026, 2026-13-01, a date in the wrong format', URL: 'htp://x, javascript:alert(1), spaces in URL', postcode: 'wrong length, letters where digits are required', 'currency amount': 'negative, too many decimals, letters', 'password policy': 'too short, no digit, no upper-case, no special character', numeric: 'letters, negative, decimals where integers are required' };
    out.push({ ...base, title: `${sentenceCase(subject)}: invalid ${f} is rejected`, type: 'Negative', technique: 'Equivalence partitioning (invalid class)', priority: lowerPriority(r.priority),
      steps: [`Enter an invalid ${f}.`, 'Submit.'], testData: bad[f] ?? `Invalid ${f}`, expected: `Rejected with a specific validation message for the ${f}; valid fields keep their values; nothing is saved.` });
  }
  if (r.constraints.formats.includes('file upload')) out.push({ ...base, title: `${sentenceCase(subject)}: disallowed file type or oversize file is rejected`, type: 'Negative', technique: 'Error guessing', priority: lowerPriority(r.priority),
    steps: ['Upload a file with a disallowed extension, a renamed executable, a 0-byte file and a file over the size limit.'], testData: '.exe renamed to .pdf, 0 B file, limit + 1 MB', expected: 'Each file is refused with a reason; nothing is stored; no partial upload remains.' });
  if (isAction && !r.constraints.required && !r.constraints.formats.length && r.kind !== 'non-functional') out.push({ ...base, title: `${sentenceCase(subject)}: invalid or incomplete input is handled`, type: 'Negative', technique: 'Error guessing', priority: lowerPriority(r.priority),
    steps: ['Repeat the flow with invalid, incomplete or out-of-range input.', 'Repeat with a double-click on submit and with the browser back button mid-flow.'], testData: 'Invalid values, duplicate submission', expected: 'A clear error is shown; no duplicate or partial record is created; the user can recover without losing valid data.' });

  if (!nfr) out.push(...boundaryCases(r, base, subject));

  // False positive: the system must never report success when the operation did not happen.
  if (isAction || cats.has('notification') || cats.has('integration') || cats.has('reporting')) {
    out.push({ ...base, title: `${sentenceCase(subject)}: no success is reported when the operation fails`, type: 'False Positive', technique: 'Error guessing / fault injection',
      steps: ['Start the flow with valid input.', 'Make the operation fail (stop the back end or dependency, return HTTP 500, or drop the network) just before confirming.', 'Submit, then reload and check the data.'],
      testData: 'Valid input + injected failure', expected: 'No success message, confirmation, email or notification; the data is unchanged after reload; a clear error tells the user what to do.', automation: 'Partial' });
  }
  if (calc) {
    out.push({ ...base, title: `${sentenceCase(subject)}: calculation is correct, including rounding`, type: 'Positive', technique: 'Decision table / domain testing', priority: 'Critical',
      steps: ['Compute the expected values independently for several combinations (zero, typical, maximum, values that need rounding).', 'Run each combination through the system.'], testData: r.constraints.percentages.length ? `Rates: ${r.constraints.percentages.join('%, ')}%` : 'Zero, typical and maximum amounts; values ending in .005', expected: 'Every displayed and stored amount matches the independent calculation to the cent, on screen, in emails and in exports.' });
  }

  // Role-based access.
  if (access) {
    const allowed = r.constraints.roles.length ? r.constraints.roles.join(', ') : actor;
    out.push({ ...base, title: `${sentenceCase(subject)}: users without permission are denied`, type: 'Security', technique: 'Role-based access testing', priority: r.priority === 'Low' ? 'Medium' : r.priority,
      preconditions: `Accounts for an allowed role (${allowed}), a different role, and an anonymous session.`,
      steps: ['As a role that is not allowed, open the feature through the UI.', 'Call the underlying API directly with that role\'s session.', 'Repeat while signed out, and with an expired session.'],
      testData: 'One account per role', expected: 'The UI hides or disables the action; the API answers 401/403; no data is changed; the attempt is logged.', tags: tagFor(['@security']) });
  }
  if (cats.has('security') && /\b(password|log ?in|sign ?in|session|token|authenticat)\w*/i.test(r.text)) {
    out.push({ ...base, title: `${sentenceCase(subject)}: credentials and session are protected`, type: 'Security', technique: 'OWASP ASVS checks', priority: 'Critical',
      steps: ['Check the password field masks input and is not autocompleted from other users.', 'Check error messages do not reveal whether the account exists.', 'Check session cookies are HttpOnly, Secure and SameSite, and the session is invalid after logout.'],
      testData: 'Valid and invalid credentials', expected: 'No credential or account-existence leak; the old session cookie is rejected after logout.', tags: tagFor(['@security']) });
  }
  if (isAction && (r.constraints.formats.length || r.constraints.required || cats.has('data-validation'))) {
    out.push({ ...base, title: `${sentenceCase(subject)}: script and injection input is neutralised`, type: 'Security', technique: 'Error guessing (OWASP Top 10)', priority: lowerPriority(r.priority) === 'Low' ? 'Medium' : lowerPriority(r.priority),
      steps: ['Enter <img src=x onerror=alert(1)>, \' OR 1=1 --, and {{7*7}} in every free-text field.', 'Save, then view the data everywhere it is shown (lists, details, exports, emails).'], testData: 'XSS / SQLi / template-injection payloads', expected: 'Input is rejected or stored as plain text and rendered escaped; no script runs; no database error is exposed.', tags: tagFor(['@security']) });
  }

  // Non-functional.
  for (const t of r.constraints.timings.slice(0, 2)) {
    out.push({ ...base, title: `${sentenceCase(subject)}: completes ${t.text}`, type: 'Performance', technique: 'Performance measurement', automation: 'Partial',
      steps: ['Warm up, then repeat the operation at least 20 times (and under the stated load, if any).', 'Record the 95th percentile duration.'], testData: r.constraints.ranges.length ? `Load / volume: ${r.constraints.ranges.map((x) => x.text).join(', ')}` : 'Production-like data volume', expected: `p95 ≤ ${t.value} ${t.unit} (${t.ms} ms); no errors during the measurement.`, tags: tagFor(['@perf']) });
  }
  if (cats.has('accessibility')) out.push({ ...base, title: `${sentenceCase(subject)}: meets WCAG 2.1 AA`, type: 'Accessibility', technique: 'Automated axe scan + manual keyboard and screen-reader check', automation: 'Partial',
    steps: ['Run an axe WCAG 2.1 AA scan on every affected screen.', 'Complete the flow with the keyboard only.', 'Complete it with a screen reader (NVDA or VoiceOver).'], testData: 'n/a', expected: 'No serious or critical axe violations; every control is reachable, labelled and announced; focus is visible and in a logical order.', tags: tagFor(['@a11y']) });
  if (cats.has('compatibility')) out.push({ ...base, title: `${sentenceCase(subject)}: works on the supported browsers and devices`, type: 'Compatibility', technique: 'Cross-browser / device matrix',
    steps: ['Run the main flow on Chromium, Firefox, WebKit, Chrome and Edge.', 'Run it on a phone and a tablet viewport (portrait and landscape).'], testData: 'Supported browser/device matrix', expected: 'Same behaviour and no layout breakage on every supported browser and device.', tags: tagFor(['@crossbrowser']) });
  if (cats.has('reliability') && !r.constraints.timings.length) out.push({ ...base, title: `${sentenceCase(subject)}: recovers from dependency failure`, type: 'Negative', technique: 'Resilience / fault injection', automation: 'Partial',
    steps: ['Interrupt the dependency or network during the operation.', 'Restore it.'], testData: 'Injected outage', expected: 'No data loss or duplication; the operation retries or fails cleanly with a clear message; it succeeds once the dependency is back.' });
  if (r.kind === 'non-functional' && !out.some((c) => ['Performance', 'Accessibility', 'Compatibility'].includes(c.type))) {
    out.push({ ...base, title: `Verify: ${shorten(r.text, 100)}`, type: 'Positive', technique: 'Requirement-based check', automation: 'Manual', steps: ['Define the measurement agreed with the product owner (see review findings).', 'Measure and record the result.'], testData: 'n/a', expected: shorten(r.text, 200) });
  }
  const seenTitles = new Set<string>();
  return out.filter((c) => { const k = norm(c.title); if (seenTitles.has(k)) return false; seenTitles.add(k); return true; });
}

// ── Test plan ───────────────────────────────────────────────────────────
function count<T>(items: T[], key: (t: T) => string) {
  return items.reduce<Record<string, number>>((m, t) => { const k = key(t); m[k] = (m[k] ?? 0) + 1; return m; }, {});
}

export function buildPlan(a: Omit<Analysis, 'plan'>, o: AnalyseOptions): PlanSection[] {
  const product = o.product || a.title;
  const has = (c: string) => a.requirements.some((r) => r.categories.includes(c));
  const types = Object.keys(a.stats.byType);
  const auto = a.cases.filter((c) => c.automation === 'Yes').length;
  const crit = a.requirements.filter((r) => r.priority === 'Critical').length;
  const hours = (n: number, min: number) => Math.round((n * min) / 60);
  const featureRows = a.sections.filter((s) => s.requirements).map((s) => {
    const reqs = a.requirements.filter((r) => r.section === s.title);
    const ids = new Set(reqs.map((r) => r.id));
    return [s.title, String(reqs.length), String(a.cases.filter((c) => ids.has(c.requirementId)).length), Object.entries(count(reqs, (r) => r.priority)).map(([k, v]) => `${k} ${v}`).join(', ')];
  });
  const risks: string[][] = [];
  if (has('payment')) risks.push(['Incorrect amounts, tax or discounts', 'High', 'Decision-table cases with independently computed expected values; check rounding in UI, emails and exports.']);
  if (has('security')) risks.push(['Unauthorised access or data exposure', 'High', 'Role-based access cases on UI and API; OWASP ASVS checks; security review before release.']);
  if (has('integration')) risks.push(['Third-party or integration failures', 'High', 'Contract tests and stubs; fault injection; false-positive checks that no success is reported on failure.']);
  if (has('performance')) risks.push(['Performance targets missed under load', 'Medium', 'Measure p95 against the stated limits in a production-like environment early.']);
  if (has('accessibility')) risks.push(['Accessibility non-compliance', 'Medium', 'axe scans in CI plus manual keyboard and screen-reader passes.']);
  const vague = a.findings.filter((f) => f.severity !== 'Low').length;
  if (vague) risks.push([`${vague} ambiguous or untestable requirement(s)`, vague > 5 ? 'High' : 'Medium', 'Resolve the open questions with the product owner before test design is baselined; re-run this analysis on the updated document.']);
  for (const r of a.extraRisks ?? []) risks.push(r);
  risks.push(['Late changes to requirements', 'Medium', 'Traceability matrix kept current; impacted cases re-reviewed on every document version.']);
  risks.push(['Unstable test environment or test data', 'Medium', 'Environment health probe before each run; seeded, resettable test data; flaky-test classification and quarantine.']);

  const levels = ['System testing of every requirement (functional and non-functional)', 'API / integration testing for back-end and third-party behaviour', 'End-to-end regression of the critical user journeys', 'User acceptance testing with the business owners'];
  const techniques = ['Equivalence partitioning (valid and invalid classes)', 'Boundary value analysis on every stated limit', 'Decision tables for business rules and calculations', 'State transition for statuses, workflows and lockouts', 'Error guessing and fault injection, including false-positive checks', 'Role-based access testing', 'Exploratory testing sessions on high-risk areas'];

  return [
    { id: 'identifier', title: '1. Test plan identifier', body: `TP-${norm(product).replace(/\s+/g, '-').toUpperCase().slice(0, 24) || 'PRODUCT'}-001 · version 0.1 (draft) · ${o.date ?? ''} · prepared by ${o.author ?? 'QA'} with TestForge.` },
    { id: 'introduction', title: '2. Introduction and objectives', body: `This plan describes how ${product} will be tested against the ${a.docType} "${a.title}". Objectives: verify every stated requirement, find defects early by risk, confirm the release meets the exit criteria, and give the business a clear go/no-go recommendation.`,
      items: [`${a.stats.requirements} requirements analysed; ${a.stats.cases} test cases designed (${auto} automation candidates).`, `${crit} requirement(s) rated Critical by risk (security, payments, mandatory behaviour).`, `${a.findings.length} review finding(s) raised on the requirements themselves.`] },
    { id: 'references', title: '3. References', body: 'Documents this plan is based on.', items: [`${o.fileName ?? 'Uploaded document'} (${a.docType})`, 'IEEE 829 / ISO/IEC/IEEE 29119-3 test documentation structure', 'WCAG 2.1 AA, OWASP ASVS (where applicable)'] },
    { id: 'scope', title: '4. Scope', body: 'In scope: every requirement listed in the traceability matrix.', items: a.outOfScope.length ? a.outOfScope.map((s) => `Out of scope (from the document): ${s}`) : ['Out of scope: anything not listed in the requirements document; changes after this version are assessed separately.'] },
    { id: 'features', title: '5. Features to be tested', body: 'Grouped by document section.', table: { headers: ['Feature / section', 'Requirements', 'Test cases', 'Priority mix'], rows: featureRows } },
    { id: 'approach', title: '6. Approach', body: `Risk-based: Critical and High requirements are designed, automated and executed first. Test types used: ${types.join(', ')}.`, items: [...levels, ...techniques.map((t) => `Technique: ${t}`), 'Automation: Playwright specs in TestForge (tags @smoke, @regression, @api, @a11y, @perf, @security), delivered to GitHub through reviewed pull requests only.', 'Regression: the automated suite runs on every pull request and nightly across the browser matrix.'] },
    { id: 'pass-fail', title: '7. Item pass/fail criteria', body: 'A test case passes when the actual result matches the expected result exactly; any deviation is logged as a defect and linked to the requirement and the test case.' },
    { id: 'entry', title: '8. Entry criteria', body: 'Testing starts when:', items: ['Requirements are baselined and the High-severity review findings are answered.', 'The build is deployed to the test environment and the smoke suite passes.', 'Test data and accounts for every role are available.', 'Test cases are reviewed and approved.'] },
    { id: 'exit', title: '9. Exit criteria', body: 'Testing is complete when:', items: ['100% of Critical and High test cases executed; at least 95% of all test cases executed.', 'Pass rate at least 95%; no open Critical or High defects; Medium defects have an agreed plan.', '100% requirement coverage in the traceability matrix.', 'No serious or critical accessibility violations on in-scope screens.', 'Performance targets met where stated.'] },
    { id: 'suspension', title: '10. Suspension and resumption', body: 'Testing is suspended if the smoke suite fails, the environment is unavailable for more than 4 hours, or a blocking defect stops more than 30% of the planned cases. It resumes once the cause is fixed and the smoke suite passes again.' },
    { id: 'deliverables', title: '11. Test deliverables', body: '', items: ['This test plan', 'Test cases and the traceability matrix (Excel/CSV export)', 'Requirement review findings / open questions', 'Automated Playwright specs (pull requests)', 'Execution reports with evidence (screenshots, videos, traces)', 'Defect reports and the test summary report'] },
    { id: 'environment', title: '12. Environments and test data', body: 'Execution uses TestForge environments with credentials stored encrypted.', items: [`Environments: ${o.environments?.length ? o.environments.join(', ') : 'QA / staging (to be confirmed)'}`, `Browsers and devices: ${o.browsers?.length ? o.browsers.join(', ') : 'Chromium, Firefox, WebKit, Google Chrome, Microsoft Edge, mobile Chrome and Safari'}`, 'Test data: synthetic, resettable, one account per role; no production personal data.'] },
    { id: 'roles', title: '13. Roles and responsibilities', body: '', table: { headers: ['Role', 'Responsibility'], rows: [['QA lead', 'Plan, estimates, risk, reporting, go/no-go recommendation'], ['QA engineers', 'Test design, execution, automation, defect reporting'], ['Developers', 'Unit/API tests, defect fixes, test environment support'], ['Product owner / BA', 'Answer open questions, accept stories, UAT sign-off']] } },
    { id: 'schedule', title: '14. Schedule and estimates', body: 'Indicative effort from the number of designed test cases (refine with the team).', table: { headers: ['Activity', 'Basis', 'Estimate (hours)'], rows: [['Requirement review and clarifications', `${a.stats.requirements} requirements × 10 min`, String(hours(a.stats.requirements, 10))], ['Test case review and refinement', `${a.stats.cases} cases × 5 min`, String(hours(a.stats.cases, 5))], ['Manual execution (1 cycle)', `${a.stats.cases} cases × 12 min`, String(hours(a.stats.cases, 12))], ['Automation', `${auto} candidates × 40 min`, String(hours(auto, 40))], ['Regression cycle and retest', '30% of execution', String(Math.round(hours(a.stats.cases, 12) * 0.3))]] } },
    { id: 'risks', title: '15. Risks and mitigations', body: '', table: { headers: ['Risk', 'Impact', 'Mitigation'], rows: risks } },
    { id: 'assumptions', title: '16. Assumptions and dependencies', body: '', items: [...a.assumptions, 'The requirements document is the source of truth for expected behaviour.', 'Third-party services have a sandbox or stub available for testing.'] },
    { id: 'defects', title: '17. Defect management', body: 'Defects are logged with steps, expected vs. actual result, evidence and the linked requirement and test case.', table: { headers: ['Severity', 'Definition'], rows: [['Critical', 'Data loss, security breach, wrong money amounts, or a core flow is blocked with no workaround'], ['High', 'Major function broken or wrong, workaround is hard'], ['Medium', 'Function partly wrong, reasonable workaround'], ['Low', 'Cosmetic or minor usability issue']] } },
    { id: 'approvals', title: '18. Approvals', body: 'Sign-off by the QA lead, product owner and engineering lead.', table: { headers: ['Name', 'Role', 'Date', 'Signature'], rows: [['', 'QA lead', '', ''], ['', 'Product owner', '', ''], ['', 'Engineering lead', '', '']] } },
  ];
}

// ── Entry point ─────────────────────────────────────────────────────────
export function analyse(text: string, o: AnalyseOptions = {}): Analysis {
  const ex = extractRequirements(text);
  const docType = o.docType && o.docType !== 'auto' ? o.docType : detectDocType(text, o.fileName);
  const title = titleOf(ex.lines, o.fileName);
  const prefix = (o.product || title).replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(Boolean).map((w) => w[0]).join('').toUpperCase().slice(0, 4) || 'TC';
  let n = 0;
  const cases: TestCase[] = [];
  for (const r of ex.requirements) for (const c of designCases(r)) cases.push({ ...c, id: `TC-${prefix}-${String(++n).padStart(4, '0')}` });
  const findings = [...ex.findings, ...reviewRequirements(ex.requirements)];
  if (!ex.requirements.length) findings.push({ requirementId: '—', severity: 'High', issue: 'No requirements could be identified in the document.', suggestion: 'Use explicit ids (FR-1, BR-2), "shall/must" statements, user stories or a requirements table, then upload again.' });
  const sectionNames = [...new Set(ex.requirements.map((r) => r.section))];
  const covered = new Set(cases.map((c) => c.requirementId));
  const base = {
    title, docType,
    sections: sectionNames.map((s) => ({ title: s, requirements: ex.requirements.filter((r) => r.section === s).length })),
    requirements: ex.requirements, cases, findings, outOfScope: ex.outOfScope, assumptions: ex.assumptions,
    stats: { requirements: ex.requirements.length, cases: cases.length, byType: count(cases, (c) => c.type), byPriority: count(cases, (c) => c.priority), coverage: ex.requirements.length ? Math.round((ex.requirements.filter((r) => covered.has(r.id)).length / ex.requirements.length) * 100) : 0 },
  };
  return { ...base, plan: buildPlan(base, o) };
}

/** Recomputes ids, stats and the plan after cases were merged (e.g. AI-assisted additions). */
export function finalise(a: Analysis, o: AnalyseOptions): Analysis {
  const covered = new Set(a.cases.map((c) => c.requirementId));
  a.stats = { requirements: a.requirements.length, cases: a.cases.length, byType: count(a.cases, (c) => c.type), byPriority: count(a.cases, (c) => c.priority), coverage: a.requirements.length ? Math.round((a.requirements.filter((r) => covered.has(r.id)).length / a.requirements.length) * 100) : 0 };
  const names = [...new Set(a.requirements.map((r) => r.section))];
  a.sections = names.map((s) => ({ title: s, requirements: a.requirements.filter((r) => r.section === s).length }));
  a.plan = buildPlan(a, o);
  return a;
}
