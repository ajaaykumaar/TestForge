/**
 * OWASP ZAP baseline scans, pure part: the Automation Framework plan TestForge hands to ZAP (spider + passive rules
 * only: nothing is attacked), parsing of ZAP's traditional-json report, and the pass / fail rule.
 */
export const RISKS = ['info', 'low', 'medium', 'high'] as const;
export type Risk = (typeof RISKS)[number];
export type FailOn = Risk | 'none';

export interface ZapOptions { spiderMinutes: number; maxDepth: number; seeds: string[]; failOn: FailOn }
export const DEFAULT_ZAP: ZapOptions = { spiderMinutes: 2, maxDepth: 5, seeds: [], failOn: 'medium' };

export interface ZapInstance { uri: string; method: string; param: string; evidence: string }
export interface ZapAlert {
  ref: string; pluginId: string; name: string; risk: Risk; confidence: string;
  cwe?: number; wasc?: number; description: string; solution: string; otherInfo: string; references: string[];
  count: number; instances: ZapInstance[];
}

export function normaliseZapOptions(v: Partial<ZapOptions> | undefined, base: URL): ZapOptions {
  const x = v ?? {};
  const n = (val: unknown, d: number, lo: number, hi: number) => { const k = Math.round(Number(val)); return Number.isFinite(k) ? Math.min(hi, Math.max(lo, k)) : d; };
  const seedsIn = Array.isArray(x.seeds) ? x.seeds : String(x.seeds ?? '').split(/[\s,]+/);
  const seeds: string[] = [];
  for (const s of seedsIn.map((y) => String(y).trim()).filter(Boolean).slice(0, 20)) {
    let u: URL;
    try { u = new URL(s, base); } catch { throw new Error(`Not a URL: ${s}`); }
    // Seeds must stay on the scanned site.
    if (u.origin !== base.origin) throw new Error(`Seed ${u.href} is not on ${base.origin}`);
    seeds.push(u.href);
  }
  const failOn = ([...RISKS, 'none'] as string[]).includes(String(x.failOn)) ? (x.failOn as FailOn) : DEFAULT_ZAP.failOn;
  return { spiderMinutes: n(x.spiderMinutes, DEFAULT_ZAP.spiderMinutes, 1, 60), maxDepth: n(x.maxDepth, DEFAULT_ZAP.maxDepth, 1, 20), seeds, failOn };
}

const q = (s: string) => JSON.stringify(s); // JSON strings are valid YAML scalars
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * ZAP Automation Framework plan: spider the target, wait for the passive rules, write JSON and HTML reports. Forms are
 * never POSTed; on a read-only environment the spider does not submit forms at all.
 */
export function zapPlan(target: string, o: ZapOptions, outDir: string, readOnly = false): string {
  const base = new URL(target);
  const urls = [target, ...o.seeds.filter((s) => s !== target)];
  return `# TestForge baseline scan: spider + passive rules only (no attacks).
env:
  contexts:
    - name: target
      urls: [${urls.map(q).join(', ')}]
      includePaths: [${q(`${escRe(base.origin)}.*`)}]
  parameters:
    failOnError: false
    failOnWarning: false
    progressToStdout: true
jobs:
  - type: passiveScan-config
    parameters:
      maxAlertsPerRule: 10
      scanOnlyInScope: true
  - type: spider
    parameters:
      context: target
      maxDuration: ${o.spiderMinutes}
      maxDepth: ${o.maxDepth}
      processForm: ${!readOnly}
      postForm: false
${o.seeds.map((s) => `  - type: requestor\n    requests:\n      - url: ${q(s)}\n        method: GET\n`).join('')}  - type: passiveScan-wait
    parameters:
      maxDuration: 5
  - type: report
    parameters:
      template: traditional-json
      reportDir: ${q(outDir)}
      reportFile: zap.json
  - type: report
    parameters:
      template: traditional-html
      reportDir: ${q(outDir)}
      reportFile: index.html
`;
}

/** ZAP descriptions are HTML paragraphs; keep the text. */
export function htmlText(s: unknown): string {
  return String(s ?? '')
    .replace(/<\/p>\s*<p>/gi, '\n\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .trim().slice(0, 4000);
}

const RISK_OF: Record<string, Risk> = { '0': 'info', '1': 'low', '2': 'medium', '3': 'high' };
const CONFIDENCE: Record<string, string> = { '0': 'false positive', '1': 'low', '2': 'medium', '3': 'high', '4': 'confirmed' };

/** Alerts of every site in the report, highest risk first. */
export function parseZapReport(json: any): ZapAlert[] {
  const out: ZapAlert[] = [];
  for (const site of json?.site ?? []) {
    for (const a of site?.alerts ?? []) {
      if (String(a.confidence) === '0') continue; // marked false positive
      const cwe = Number(a.cweid), wasc = Number(a.wascid);
      out.push({
        ref: String(a.alertRef ?? a.pluginid), pluginId: String(a.pluginid), name: String(a.alert ?? a.name ?? 'Alert').slice(0, 200),
        risk: RISK_OF[String(a.riskcode)] ?? 'info', confidence: CONFIDENCE[String(a.confidence)] ?? 'medium',
        ...(cwe > 0 ? { cwe } : {}), ...(wasc > 0 ? { wasc } : {}),
        description: htmlText(a.desc), solution: htmlText(a.solution), otherInfo: htmlText(a.otherinfo),
        references: htmlText(a.reference).split(/\s+/).filter((u) => /^https?:\/\//.test(u)).slice(0, 10),
        count: Number(a.count) || (a.instances?.length ?? 0),
        instances: (a.instances ?? []).slice(0, 5).map((i: any) => ({ uri: String(i.uri ?? ''), method: String(i.method ?? ''), param: String(i.param ?? ''), evidence: String(i.evidence ?? '').slice(0, 300) })),
      });
    }
  }
  return out.sort((x, y) => RISKS.indexOf(y.risk) - RISKS.indexOf(x.risk) || x.name.localeCompare(y.name));
}

export function riskCounts(alerts: ZapAlert[]) {
  const c = { high: 0, medium: 0, low: 0, info: 0 };
  for (const a of alerts) c[a.risk]++;
  return c;
}
/** A scan fails when any alert is at or above `failOn`. */
export function zapFails(alerts: ZapAlert[], failOn: FailOn) {
  if (failOn === 'none') return false;
  const floor = RISKS.indexOf(failOn);
  return alerts.some((a) => RISKS.indexOf(a.risk) >= floor);
}
/** Defect severity for a ZAP risk. */
export const severityOfRisk = (r: Risk) => (r === 'high' ? 'critical' : r === 'medium' ? 'major' : r === 'low' ? 'minor' : 'trivial');

export function alertMarkdown(a: ZapAlert, target: string, scanId: string) {
  return [
    `**OWASP ZAP:** ${a.name} · **Risk:** ${a.risk} · **Confidence:** ${a.confidence}${a.cwe ? ` · CWE-${a.cwe}` : ''}`,
    `**Target:** ${target} · **Scan:** ${scanId} · **Rule:** ${a.pluginId}`,
    '', a.description, '',
    `**Where (${a.count} instance${a.count === 1 ? '' : 's'}):**`,
    ...a.instances.map((i) => `- ${i.method} ${i.uri}${i.param ? ` (param \`${i.param}\`)` : ''}${i.evidence ? ` evidence: \`${i.evidence.replace(/`/g, "'")}\`` : ''}`),
    '', '**Fix:**', a.solution,
    ...(a.references.length ? ['', '**References:**', ...a.references.map((r) => `- ${r}`)] : []),
  ].join('\n');
}
