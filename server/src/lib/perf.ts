/**
 * Performance testing rules with no I/O besides reading a results file: k6 CSV and JMeter JTL parsing into one
 * metrics shape, percentiles from a log-bucket histogram (constant memory, ~1% error), threshold evaluation, and
 * k6 script generation from API test cases (the Gherkin API steps of framework/bdd/steps/common/api.steps.ts).
 */
import fs from 'node:fs';
import readline from 'node:readline';

export const PERF_TOOLS = ['k6', 'jmeter'] as const;
export type PerfTool = (typeof PERF_TOOLS)[number];

export interface PerfLoad { vus: number; durationSec: number; rampUpSec: number; override: boolean }
export interface PerfThresholds { p95Ms: number; errorRatePct: number; minRps: number }
export const DEFAULT_LOAD: PerfLoad = { vus: 10, durationSec: 60, rampUpSec: 10, override: false };
export const DEFAULT_THRESHOLDS: PerfThresholds = { p95Ms: 800, errorRatePct: 1, minRps: 0 };
export const LIMITS = { vus: 2000, durationSec: 4 * 3600, rampUpSec: 3600 };

export interface LabelStats { label: string; count: number; errors: number; avgMs: number; p95Ms: number; maxMs: number }
export interface SeriesPoint { t: number; rps: number; avgMs: number; errors: number }
export interface PerfMetrics {
  requests: number; errors: number; errorRatePct: number; rps: number; durationSec: number;
  avgMs: number; minMs: number; p50Ms: number; p90Ms: number; p95Ms: number; p99Ms: number; maxMs: number;
}
export interface PerfResult { metrics: PerfMetrics; labels: LabelStats[]; series: SeriesPoint[] }
export interface ThresholdCheck { key: keyof PerfThresholds | 'script'; label: string; ok: boolean; actual: string; limit: string }

const int = (v: unknown, d: number, min: number, max: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const num = (v: unknown, d: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};

export function normaliseLoad(v: Partial<PerfLoad> | undefined, prev: PerfLoad = DEFAULT_LOAD): PerfLoad {
  const x = v ?? {};
  return {
    vus: int(x.vus, prev.vus, 1, LIMITS.vus),
    durationSec: int(x.durationSec, prev.durationSec, 5, LIMITS.durationSec),
    rampUpSec: int(x.rampUpSec, prev.rampUpSec, 0, LIMITS.rampUpSec),
    override: x.override === undefined ? prev.override : x.override === true || (x.override as unknown) === 'true',
  };
}
/** p95 and throughput: 0 turns them off. Error rate 0 means no failed request is allowed. */
export function normaliseThresholds(v: Partial<PerfThresholds> | undefined, prev: PerfThresholds = DEFAULT_THRESHOLDS): PerfThresholds {
  const x = v ?? {};
  return {
    p95Ms: int(x.p95Ms, prev.p95Ms, 0, 600_000),
    errorRatePct: num(x.errorRatePct, prev.errorRatePct, 0, 100),
    minRps: num(x.minRps, prev.minRps, 0, 1_000_000),
  };
}

// ── Histogram ────────────────────────────────────────────────────────
const GROWTH = Math.log(1.02);
/** Log-bucketed latency histogram: each bucket is 2% wider than the last, so percentiles are within ~1%. */
export class Histogram {
  private buckets = new Map<number, number>();
  count = 0; sum = 0; min = Infinity; max = 0;
  add(ms: number) {
    if (!(ms >= 0)) return;
    const b = Math.floor(Math.log(ms + 1) / GROWTH);
    this.buckets.set(b, (this.buckets.get(b) ?? 0) + 1);
    this.count++; this.sum += ms;
    if (ms < this.min) this.min = ms;
    if (ms > this.max) this.max = ms;
  }
  percentile(p: number) {
    if (!this.count) return 0;
    if (p >= 100) return this.max;
    const rank = Math.ceil((p / 100) * this.count);
    let seen = 0;
    for (const b of [...this.buckets.keys()].sort((a, c) => a - c)) {
      seen += this.buckets.get(b)!;
      // Bucket midpoint, clamped to the observed range.
      if (seen >= rank) return Math.min(this.max, Math.max(this.min, (Math.exp((b + 0.5) * GROWTH) - 1)));
    }
    return this.max;
  }
}

// ── Aggregation ──────────────────────────────────────────────────────
const MAX_LABELS = 50;
const MAX_POINTS = 120;
const r1 = (n: number) => Math.round(n * 10) / 10;

export class PerfAggregator {
  private all = new Histogram();
  private byLabel = new Map<string, { h: Histogram; errors: number }>();
  private perSec = new Map<number, { n: number; sum: number; errors: number }>();
  private errors = 0;
  private first = Infinity;
  private last = 0;

  /** ts in ms since the epoch, elapsed in ms. */
  add(ts: number, label: string, elapsedMs: number, ok: boolean) {
    if (!Number.isFinite(ts) || !(elapsedMs >= 0)) return;
    this.all.add(elapsedMs);
    if (!ok) this.errors++;
    let l = this.byLabel.get(label);
    if (!l && this.byLabel.size < 500) { l = { h: new Histogram(), errors: 0 }; this.byLabel.set(label, l); }
    if (l) { l.h.add(elapsedMs); if (!ok) l.errors++; }
    const s = Math.floor(ts / 1000);
    const b = this.perSec.get(s) ?? { n: 0, sum: 0, errors: 0 };
    b.n++; b.sum += elapsedMs; if (!ok) b.errors++;
    this.perSec.set(s, b);
    if (ts < this.first) this.first = ts;
    if (ts + elapsedMs > this.last) this.last = ts + elapsedMs;
  }

  result(): PerfResult {
    const h = this.all;
    const durationSec = h.count ? Math.max(1, (this.last - this.first) / 1000) : 0;
    const metrics: PerfMetrics = {
      requests: h.count, errors: this.errors, errorRatePct: h.count ? r1((this.errors / h.count) * 1000) / 10 : 0,
      rps: h.count ? r1(h.count / durationSec) : 0, durationSec: r1(durationSec),
      avgMs: h.count ? r1(h.sum / h.count) : 0, minMs: h.count ? r1(h.min) : 0,
      p50Ms: r1(h.percentile(50)), p90Ms: r1(h.percentile(90)), p95Ms: r1(h.percentile(95)), p99Ms: r1(h.percentile(99)), maxMs: r1(h.max),
    };
    const labels = [...this.byLabel.entries()]
      .map(([label, l]) => ({ label, count: l.h.count, errors: l.errors, avgMs: r1(l.h.sum / l.h.count), p95Ms: r1(l.h.percentile(95)), maxMs: r1(l.h.max) }))
      .sort((a, b) => b.count - a.count).slice(0, MAX_LABELS);
    // Per-second buckets, merged so the chart has at most MAX_POINTS points.
    const secs = [...this.perSec.keys()].sort((a, b) => a - b);
    const series: SeriesPoint[] = [];
    if (secs.length) {
      const start = secs[0], span = secs[secs.length - 1] - start + 1;
      const step = Math.max(1, Math.ceil(span / MAX_POINTS));
      for (let t = 0; t < span; t += step) {
        let n = 0, sum = 0, errors = 0;
        for (let k = 0; k < step; k++) { const b = this.perSec.get(start + t + k); if (b) { n += b.n; sum += b.sum; errors += b.errors; } }
        series.push({ t, rps: r1(n / step), avgMs: n ? r1(sum / n) : 0, errors });
      }
    }
    return { metrics, labels, series };
  }
}

// ── CSV ──────────────────────────────────────────────────────────────
/** One CSV record (RFC 4180 quoting; no embedded newlines, which neither k6 nor JMeter write by default). */
export function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

async function eachLine(file: string, fn: (line: string, n: number) => void) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  let n = 0;
  for await (const line of rl) { if (line) fn(line, n++); }
}

/**
 * k6 `--out csv=…`: one row per metric sample. Only http_req_duration rows are requests; `expected_response`
 * says whether the status was expected (k6's own definition of a failed request). Label is the `name` tag.
 */
export async function parseK6Csv(file: string): Promise<PerfResult> {
  const agg = new PerfAggregator();
  let col: Record<string, number> = {};
  await eachLine(file, (line, n) => {
    const f = splitCsv(line);
    if (n === 0) { col = Object.fromEntries(f.map((k, i) => [k, i])); return; }
    if (f[col.metric_name] !== 'http_req_duration') return;
    const ts = Number(f[col.timestamp]);
    const label = f[col.name] || `${f[col.method] ?? ''} ${f[col.url] ?? ''}`.trim();
    const ok = col.expected_response !== undefined ? f[col.expected_response] !== 'false' : Number(f[col.status]) < 400;
    agg.add(ts < 1e12 ? ts * 1000 : ts, label, Number(f[col.metric_value]), ok);
  });
  return agg.result();
}

/** JMeter JTL in CSV (jmeter.save.saveservice.output_format=csv) with its header row. */
export async function parseJtl(file: string): Promise<PerfResult> {
  const agg = new PerfAggregator();
  let col: Record<string, number> = {};
  await eachLine(file, (line, n) => {
    const f = splitCsv(line);
    if (n === 0) { col = Object.fromEntries(f.map((k, i) => [k, i])); return; }
    if (col.timeStamp === undefined) return;
    // Transaction controller parents repeat their children's time; skip them (their responseMessage says so).
    if (/^Number of samples in transaction/.test(f[col.responseMessage] ?? '')) return;
    agg.add(Number(f[col.timeStamp]), f[col.label] ?? '', Number(f[col.elapsed]), f[col.success] === 'true');
  });
  return agg.result();
}

// ── Thresholds ───────────────────────────────────────────────────────
export function evaluateThresholds(m: PerfMetrics, t: PerfThresholds): ThresholdCheck[] {
  const out: ThresholdCheck[] = [];
  if (t.p95Ms > 0) out.push({ key: 'p95Ms', label: 'p95 response time', ok: m.p95Ms <= t.p95Ms, actual: `${m.p95Ms} ms`, limit: `≤ ${t.p95Ms} ms` });
  if (t.errorRatePct >= 0) out.push({ key: 'errorRatePct', label: 'Error rate', ok: m.errorRatePct <= t.errorRatePct, actual: `${m.errorRatePct}%`, limit: `≤ ${t.errorRatePct}%` });
  if (t.minRps > 0) out.push({ key: 'minRps', label: 'Throughput', ok: m.rps >= t.minRps, actual: `${m.rps} req/s`, limit: `≥ ${t.minRps} req/s` });
  return out;
}

// ── k6 generation from API test cases ────────────────────────────────
export interface ApiCase { id: string; title: string; gherkin: string[] }
interface ApiRequest { method: string; path: string; body?: string; headers: Record<string, string>; status?: number; contains: string[]; remember: [string, string][] }

const HEADER = /^(?:Given|And|But|\*)\s+the request header "([^"]*)" is "([^"]*)"/;
const SEND = /^(?:When|And|But|\*|Given)\s+I send a (\w+) request to "([^"]*)"( with body:)?/;
const STATUS = /^(?:Then|And|But|\*)\s+the response status should be (\d{3})/;
const CONTAINS = /^(?:Then|And|But|\*)\s+the response body should contain "([^"]*)"/;
const REMEMBER = /^(?:Then|And|But|\*)\s+I remember the response field "([^"]*)" as "([^"]*)"/;

/** The requests of one API case, in order. Steps other than the API steps are ignored. */
export function apiRequests(gherkin: string[]): ApiRequest[] {
  const out: ApiRequest[] = [];
  let headers: Record<string, string> = {};
  for (let i = 0; i < gherkin.length; i++) {
    const line = gherkin[i].trim();
    let m: RegExpMatchArray | null;
    if ((m = line.match(HEADER))) { headers = { ...headers, [m[1]]: m[2] }; continue; }
    if ((m = line.match(SEND))) {
      const req: ApiRequest = { method: m[1].toUpperCase(), path: m[2], headers: { ...headers }, contains: [], remember: [] };
      if (m[3] && gherkin[i + 1]?.trim().startsWith('"""')) {
        const body: string[] = [];
        let j = i + 2;
        for (; j < gherkin.length && !gherkin[j].trim().startsWith('"""'); j++) body.push(gherkin[j].trim());
        req.body = body.join('\n');
        i = j;
      }
      out.push(req);
      continue;
    }
    const last = out[out.length - 1];
    if (!last) continue;
    if ((m = line.match(STATUS))) last.status = Number(m[1]);
    else if ((m = line.match(CONTAINS))) last.contains.push(m[1]);
    else if ((m = line.match(REMEMBER))) last.remember.push([m[1], m[2]]);
  }
  return out;
}

const js = (s: string) => JSON.stringify(s);
/** "<id>" → vars.id and "${SECRET}" → __ENV.SECRET, as the Cucumber steps resolve them. */
function template(s: string) {
  const parts: string[] = [];
  let last = 0;
  const re = /<([\w-]+)>|\$\{([A-Z0-9_]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) parts.push(js(s.slice(last, m.index)));
    parts.push(m[1] ? `(vars[${js(m[1])}] ?? ${js(m[0])})` : `(__ENV[${js(m[2])}] ?? '')`);
    last = m.index + m[0].length;
  }
  if (last < s.length) parts.push(js(s.slice(last)));
  return parts.length ? parts.join(' + ') : "''";
}

/** A k6 script that replays the API cases as one user journey per iteration. Load comes from TF_* env vars. */
export function generateK6(cases: ApiCase[], name: string, origin = `generated by TestForge from ${cases.length} API test case(s)`): { script: string; requests: number; skipped: string[] } {
  const skipped: string[] = [];
  const groups: string[] = [];
  let requests = 0;
  for (const c of cases) {
    const reqs = apiRequests(c.gherkin);
    if (!reqs.length) { skipped.push(c.id); continue; }
    requests += reqs.length;
    const body = reqs.map((r) => {
      const label = `${r.method} ${r.path.replace(/<([\w-]+)>/g, ':$1')}`;
      const headers = Object.entries(r.headers).map(([k, v]) => `${js(k)}: ${template(v)}`);
      if (r.body !== undefined) headers.push(`'Content-Type': 'application/json'`);
      const params = `{ headers: { ${headers.join(', ')} }, tags: { name: ${js(label)} }${r.status ? `, responseCallback: http.expectedStatuses(${r.status})` : ''} }`;
      const checks = [
        ...(r.status ? [`${js(`status is ${r.status}`)}: (x) => x.status === ${r.status}`] : []),
        ...r.contains.map((t) => `${js(`body contains ${t}`)}: (x) => String(x.body).includes(${template(t)})`),
      ];
      const remember = r.remember.map(([field, key]) => `    vars[${js(key)}] = pick(res, ${js(field)});`).join('\n');
      return `    res = http.request(${js(r.method)}, url(${template(r.path)}), ${r.body !== undefined ? template(r.body) : 'null'}, ${params});\n` +
        (checks.length ? `    check(res, { ${checks.join(', ')} });\n` : '') + (remember ? remember + '\n' : '');
    }).join('');
    groups.push(`  group(${js(`${c.id} ${c.title}`)}, () => {\n    let res;\n${body}  });`);
  }
  const script = `// ${name}: ${origin}. Safe to edit.
// TestForge passes BASE_URL and the load as TF_VUS, TF_DURATION (seconds) and TF_RAMP_UP (seconds).
import http from 'k6/http';
import { check, group, sleep } from 'k6';

const BASE = (__ENV.BASE_URL || 'http://localhost:4100').replace(/\\/+$/, '');
const VUS = Number(__ENV.TF_VUS || 10);
const DURATION = Number(__ENV.TF_DURATION || 60);
const RAMP = Math.min(Number(__ENV.TF_RAMP_UP || 0), DURATION - 1);

export const options = {
  scenarios: {
    journey: {
      executor: 'ramping-vus', startVUs: RAMP > 0 ? 1 : VUS, gracefulRampDown: '5s',
      stages: [...(RAMP > 0 ? [{ duration: \`\${RAMP}s\`, target: VUS }] : []), { duration: \`\${DURATION - Math.max(RAMP, 0)}s\`, target: VUS }],
    },
  },
};

const url = (p) => (/^https?:\\/\\//.test(p) ? p : BASE + (p.startsWith('/') ? p : '/' + p));
const pick = (res, field) => { try { return String(field.split('.').reduce((o, k) => (o == null ? o : o[k]), res.json())); } catch (e) { return ''; } };

export default function () {
  const vars = {};
${groups.join('\n')}
  sleep(1);
}
`;
  return { script, requests, skipped };
}

/** A k6 starter: the home page, checked for 200. */
export const starterK6 = (name: string) =>
  generateK6([{ id: 'Home', title: 'page', gherkin: ['When I send a GET request to "/"', 'Then the response status should be 200'] }], name, 'TestForge starter script').script;

/** Minimal JMeter plan: one thread group hitting the given paths with JMeter properties for load and target. */
export function starterJmx(name: string, paths: string[]): string {
  const x = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
  const samplers = (paths.length ? paths : ['/']).map((p) => `
        <HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="GET ${x(p)}">
          <stringProp name="HTTPSampler.domain">\${__P(host,localhost)}</stringProp>
          <stringProp name="HTTPSampler.port">\${__P(port,80)}</stringProp>
          <stringProp name="HTTPSampler.protocol">\${__P(protocol,http)}</stringProp>
          <stringProp name="HTTPSampler.path">\${__P(base_path,)}${x(p)}</stringProp>
          <stringProp name="HTTPSampler.method">GET</stringProp>
          <boolProp name="HTTPSampler.follow_redirects">true</boolProp>
          <boolProp name="HTTPSampler.use_keepalive">true</boolProp>
        </HTTPSamplerProxy>
        <hashTree/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- ${x(name)}: TestForge starter plan. TestForge passes -Jthreads -Jduration -Jrampup (seconds) and -Jprotocol -Jhost -Jport -Jbase_path. -->
<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3">
  <hashTree>
    <TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="${x(name)}"/>
    <hashTree>
      <ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="Users">
        <stringProp name="ThreadGroup.num_threads">\${__P(threads,10)}</stringProp>
        <stringProp name="ThreadGroup.ramp_time">\${__P(rampup,10)}</stringProp>
        <boolProp name="ThreadGroup.same_user_on_next_iteration">true</boolProp>
        <stringProp name="ThreadGroup.on_sample_error">continue</stringProp>
        <elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController">
          <intProp name="LoopController.loops">-1</intProp>
          <boolProp name="LoopController.continue_forever">false</boolProp>
        </elementProp>
        <boolProp name="ThreadGroup.scheduler">true</boolProp>
        <stringProp name="ThreadGroup.duration">\${__P(duration,60)}</stringProp>
        <stringProp name="ThreadGroup.delay">0</stringProp>
      </ThreadGroup>
      <hashTree>${samplers}
        <ConstantTimer guiclass="ConstantTimerGui" testclass="ConstantTimer" testname="Think time">
          <stringProp name="ConstantTimer.delay">1000</stringProp>
        </ConstantTimer>
        <hashTree/>
      </hashTree>
    </hashTree>
  </hashTree>
</jmeterTestPlan>
`;
}

/** Basic sanity of an uploaded script before it is saved. */
export function checkScript(tool: PerfTool, content: string): string | undefined {
  if (!content.trim()) return 'The script is empty';
  if (tool === 'jmeter') {
    if (!/<jmeterTestPlan[\s>]/.test(content)) return 'Not a JMeter test plan (.jmx): <jmeterTestPlan> is missing';
    if (!/<ThreadGroup\b|<SetupThreadGroup\b|kg\.apc\.jmeter\.threads|ConcurrencyThreadGroup|ThreadGroup"/.test(content)) return 'The plan has no thread group';
    return undefined;
  }
  if (!/export\s+default\s+(async\s+)?function|export\s+default\s+\w|export\s*\{[^}]*default/.test(content) && !/scenarios\s*:/.test(content)) return 'A k6 script needs an `export default function` (or scenarios with exec functions)';
  return undefined;
}
