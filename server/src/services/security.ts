/**
 * OWASP ZAP baseline scans per project: ZAP spiders the project URL (or an environment) and applies its passive
 * rules; nothing is attacked. Scans run one at a time. Alerts are kept with the scan, and each can become a defect
 * (once: an alert already filed links to its open defect).
 *
 *   java -Xmx1g -jar zap-<v>.jar -cmd -silent -dir <data>/zap-home -installdir <zap> -autorun plan.yaml
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config';
import { hub } from '../lib/hub';
import { JsonStore } from '../lib/json-store';
import { runTool, SerialQueue } from '../lib/tool-runner';
import {
  alertMarkdown, normaliseZapOptions, parseZapReport, riskCounts, severityOfRisk, zapFails, zapPlan,
  type ZapAlert, type ZapOptions,
} from '../lib/zap';
import { defects } from './defects';
import { projects, type Project } from './projects';
import { environments } from './settings';
import { javaPath, zapInstall } from './tools';

export type ScanStatus = 'queued' | 'running' | 'passed' | 'failed' | 'error' | 'aborted';
export interface SecurityScan {
  id: string; projectId: string; tool: 'zap-baseline'; status: ScanStatus;
  target: string; envId: string; readOnly: boolean; options: ZapOptions; actor: string; trigger: string;
  createdAt: number; startedAt?: number; finishedAt?: number;
  alerts?: (ZapAlert & { defectId?: string })[]; counts?: { high: number; medium: number; low: number; info: number };
  verdict?: string; error?: string; report?: boolean; log?: string[]; zapVersion?: string;
}

const MAX_SCANS = 300;
export const SCANS_DIR = path.join(DATA_DIR, 'security-scans');
const ZAP_HOME = path.join(DATA_DIR, 'zap-home');
fs.mkdirSync(SCANS_DIR, { recursive: true });

const store = new JsonStore<{ scans: SecurityScan[] }>('security-scans.json', () => ({ scans: [] }));
store.update((d) => {
  for (const s of d.scans) if (s.status === 'queued' || s.status === 'running') { s.status = 'error'; s.error = 'Interrupted by a control-plane restart'; s.finishedAt ??= Date.now(); }
});
const queue = new SerialQueue();
const summary = (s: SecurityScan) => {
  const { alerts, log, ...rest } = s;
  return { ...rest, alertCount: alerts?.length ?? 0 };
};
const broadcast = (s: SecurityScan) => hub.global({ type: 'security:scan', scan: summary(s) }, s.projectId);

const finishListeners = new Set<(x: SecurityScan) => void>();
const TERMINAL = new Set(['passed', 'failed', 'error', 'aborted']);
function save(id: string, fn: (s: SecurityScan) => void) {
  let out!: SecurityScan;
  let was = '';
  store.update((d) => { const s = d.scans.find((x) => x.id === id); if (s) { was = s.status; fn(s); out = s; } });
  if (out) broadcast(out);
  if (out && !TERMINAL.has(was) && TERMINAL.has(out.status)) for (const l of finishListeners) { try { l(out); } catch (e) { console.warn(`[security] ${(e as Error).message}`); } }
  return out;
}

export const security = {
  /** Called once when a scan reaches a terminal state. */
  onFinish(fn: (x: SecurityScan) => void) { finishListeners.add(fn); return () => finishListeners.delete(fn); },
  list(pid: string, limit = 50) { return store.get().scans.filter((s) => s.projectId === pid).slice(0, limit).map(summary); },
  get(pid: string, id: string) {
    const s = store.get().scans.find((x) => x.projectId === pid && x.id === id);
    if (!s) throw new Error('Security scan not found');
    return s;
  },
  reportDir(pid: string, id: string) { this.get(pid, id); return path.join(SCANS_DIR, id, 'report'); },

  start(p: Project, input: { envId?: string; options?: Partial<ZapOptions> }, actor: string, trigger = 'Manual') {
    const envId = String(input.envId ?? '');
    const env = envId ? environments.get(envId) : undefined;
    if (envId && !env) throw new Error(`Environment "${envId}" not found`);
    const target = env?.baseURL ?? p.baseUrl;
    if (!target) throw new Error('No target URL: set the project base URL or pick an environment');
    let base: URL;
    try { base = new URL(target); } catch { throw new Error(`Target is not a URL: ${target}`); }
    const s: SecurityScan = {
      id: 'sec_' + randomBytes(5).toString('hex'), projectId: p.id, tool: 'zap-baseline', status: 'queued',
      target: base.href.replace(/\/$/, ''), envId, readOnly: !!env?.readOnly, options: normaliseZapOptions(input.options, base),
      actor, trigger, createdAt: Date.now(),
    };
    store.update((d) => { d.scans.unshift(s); d.scans.length = Math.min(d.scans.length, MAX_SCANS); });
    broadcast(s);
    queue.push(s.id, () => execute(s.id).catch((e) => { save(s.id, (x) => { x.status = 'error'; x.error = (e as Error).message; x.verdict = 'Scan errored'; x.finishedAt = Date.now(); }); }));
    return summary(s);
  },

  abort(pid: string, id: string) {
    const s = this.get(pid, id);
    if (s.status === 'queued' && queue.drop(id)) save(id, (x) => { x.status = 'aborted'; x.verdict = 'Aborted before it started'; x.finishedAt = Date.now(); });
    else if (!(s.status === 'running' && queue.abort(id))) throw new Error('The scan is not active');
  },

  /** Files one alert as a defect, or returns the open defect already filed for the same alert. */
  async fileAlert(p: Project, id: string, ref: string, actor: string, fileTo?: string) {
    const s = this.get(p.id, id);
    const a = s.alerts?.find((x) => x.ref === ref);
    if (!a) throw new Error('Alert not found in this scan');
    const existing = defects.list(p.id).find((d) => d.source.kind === 'security' && d.source.alertRef === ref && !['closed', 'verified'].includes(d.status));
    const d = existing ?? await defects.create(p, {
      title: `${a.name} (${a.risk} risk)`, description: alertMarkdown(a, s.target, s.id), severity: severityOfRisk(a.risk),
      environment: s.envId || 'project URL', source: { kind: 'security', scanId: s.id, alertRef: ref }, ...(fileTo ? { fileTo } : {}),
    }, actor);
    save(id, (x) => { const al = x.alerts?.find((y) => y.ref === ref); if (al) al.defectId = d.id; });
    return { defect: d, existing: !!existing };
  },
};

async function execute(id: string) {
  const s = store.get().scans.find((x) => x.id === id)!;
  if (!projects.list().some((x) => x.id === s.projectId)) throw new Error('Project no longer exists');
  const zap = zapInstall(), java = javaPath();
  if (!zap) throw new Error('OWASP ZAP is not installed on the TestForge server (see Infrastructure › Test tools)');
  if (!java) throw new Error('A Java runtime is needed for ZAP (see Infrastructure › Test tools)');
  const dir = path.join(SCANS_DIR, id);
  const out = path.join(dir, 'report');
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(ZAP_HOME, { recursive: true });
  const plan = zapPlan(s.target, s.options, out, s.readOnly);
  const planFile = path.join(dir, 'plan.yaml');
  fs.writeFileSync(planFile, plan);

  save(id, (x) => { x.status = 'running'; x.startedAt = Date.now(); x.zapVersion = zap.version; });
  const { code, log } = await runTool({
    file: java,
    args: [`-Xmx${process.env.TF_ZAP_HEAP || '1g'}`, '-jar', zap.jar, '-cmd', '-silent', '-dir', ZAP_HOME, '-installdir', zap.home, '-autorun', planFile],
    cwd: dir, env: process.env, limitMs: (s.options.spiderMinutes + 15) * 60_000,
    onChild: (c) => { if (queue.current) queue.current.child = c; },
  });
  fs.writeFileSync(path.join(dir, 'zap.log'), log.join('\n'));
  const aborted = queue.current?.aborted;
  const jsonFile = path.join(out, 'zap.json');
  let alerts: ZapAlert[] | undefined;
  if (fs.existsSync(jsonFile)) {
    try { alerts = parseZapReport(JSON.parse(fs.readFileSync(jsonFile, 'utf8'))); } catch { /* reported below */ }
    fs.rmSync(jsonFile, { force: true }); // kept in the scan record; the HTML report stays
  }
  save(id, (x) => {
    x.finishedAt = Date.now(); x.log = log; x.report = fs.existsSync(path.join(out, 'index.html'));
    if (aborted) { x.status = 'aborted'; x.verdict = 'Aborted'; return; }
    if (!alerts) { x.status = 'error'; x.error = `ZAP exited with code ${code} without a report; see the log`; x.verdict = 'No results'; return; }
    x.alerts = alerts; x.counts = riskCounts(alerts);
    const failed = zapFails(alerts, x.options.failOn);
    x.status = failed ? 'failed' : 'passed';
    const c = x.counts;
    x.verdict = `${failed ? 'Failed' : 'Passed'} · ${c.high} high · ${c.medium} medium · ${c.low} low · ${c.info} informational`;
  });
}
