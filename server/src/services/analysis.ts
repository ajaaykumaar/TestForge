import { config } from '../config';
import { runs, runSummary, slimTest, type RunRec, type TestRec } from './runs';

const DAY = 86_400_000;
const BLOCKING = new Set(['failed-deterministic', 'failed-inconsistent', 'timed-out']);
const finished = (r: RunRec) => !['queued', 'running'].includes(r.status);

export function dashboardStats(projectId?: string) {
  const all = runs.list(500, projectId);
  const done = all.filter(finished);
  const recent = done.filter((r) => r.finishedAt! > Date.now() - 7 * DAY);
  const prev = done.filter((r) => r.finishedAt! <= Date.now() - 7 * DAY && r.finishedAt! > Date.now() - 14 * DAY);

  const passRate = (list: RunRec[]) => {
    const ran = list.reduce((s, r) => s + r.counts.passed + r.counts.flaky + r.counts.failed, 0);
    const ok = list.reduce((s, r) => s + r.counts.passed + r.counts.flaky, 0);
    return { ran, ok, pct: ran ? (ok / ran) * 100 : null };
  };
  const cur = passRate(recent.length ? recent : done.slice(0, 20));
  const before = passRate(prev);
  const avg = (list: RunRec[]) => (list.length ? list.reduce((s, r) => s + (r.durationMs ?? 0), 0) / list.length : null);

  const latest = done[0];
  const latestTests = latest ? Object.values(latest.tests) : [];
  const realFailures = latestTests.filter((t) => t.classification && BLOCKING.has(t.classification)).length;
  const flaky = latestTests.filter((t) => t.classification === 'flaky').length;

  const active = runs.active(projectId).filter((r) => r.status === 'running');
  const workers = active.flatMap((r) =>
    Object.values(r.tests).filter((t) => t.state === 'running' || t.state === 'retrying').map((t) => ({
      runId: r.id, worker: t.attempts[t.attempts.length - 1]?.workerIndex ?? 0, project: t.project, file: t.file.split('/').pop(), title: t.title,
    })));
  const busySlots = workers.length;
  const capacity = Math.max(config.maxWorkers, active.reduce((s, r) => s + r.workers, 0));

  const trend = Array.from({ length: 14 }, (_, i) => {
    const dayStart = startOfDay(Date.now() - (13 - i) * DAY);
    const dayRuns = done.filter((r) => r.finishedAt! >= dayStart && r.finishedAt! < dayStart + DAY);
    return {
      label: i === 13 ? 'Today' : `D-${13 - i}`,
      date: new Date(dayStart).toISOString().slice(0, 10),
      passed: dayRuns.reduce((s, r) => s + r.counts.passed, 0),
      flaky: dayRuns.reduce((s, r) => s + r.counts.flaky, 0),
      failed: dayRuns.reduce((s, r) => s + r.counts.failed, 0),
    };
  });

  return {
    passRate: { pct: cur.pct, ok: cur.ok, ran: cur.ran, deltaPct: cur.pct !== null && before.pct !== null ? cur.pct - before.pct : null },
    failures: { total: realFailures + flaky, real: realFailures, flaky, runId: latest?.id },
    duration: { avgMs: avg(recent.length ? recent : done.slice(0, 20)), deltaMs: avg(recent) !== null && avg(prev) !== null ? avg(recent)! - avg(prev)! : null, shards: latest?.request.shard?.total ?? 1 },
    workers: { busy: busySlots, capacity, queued: runs.active(projectId).filter((r) => r.status === 'queued').length, nodes: workers },
    trend,
    recentRuns: all.slice(0, 10).map(runSummary),
    activeRuns: runs.active(projectId).length,
  };
}

function startOfDay(ts: number) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const lastAttempt = (t: TestRec) => t.attempts[t.attempts.length - 1];

function jsonAttachments<T>(run: RunRec, name: string): { test: TestRec; data: T }[] {
  const out: { test: TestRec; data: T }[] = [];
  for (const t of Object.values(run.tests)) {
    for (const a of lastAttempt(t)?.attachments ?? []) {
      if (a.name === name && a.body) { try { out.push({ test: t, data: JSON.parse(a.body) as T }); } catch { /* ignore */ } }
    }
  }
  return out;
}

interface A11yReport { route: string; project: string; violations: { id: string; impact: string | null; help: string; helpUrl: string; description: string; nodes: { target: string; html: string; failureSummary: string }[] }[] }
interface VitalsReport { route: string; project: string; browser: string; metrics: Record<string, number | null>; budgets: { lcpMs: number; cls: number; inpMs: number; ttfbMs: number } }

/** Everything the Reports & Coverage screen renders for one run. */
export function runReport(run: RunRec) {
  const tests = Object.values(run.tests);
  const real = tests.filter((t) => t.classification && BLOCKING.has(t.classification));
  const flaky = tests.filter((t) => t.classification === 'flaky');

  const projects = [...new Set(tests.map((t) => t.project))].filter((p) => p !== 'setup');
  const coverage = projects.map((p) => {
    const ran = tests.filter((t) => t.project === p && t.state === 'done' && t.status !== 'skipped');
    const ok = ran.filter((t) => t.outcome === 'expected' || t.outcome === 'flaky').length;
    return { project: p, ran: ran.length, passed: ok, pct: ran.length ? Math.round((ok / ran.length) * 1000) / 10 : null };
  });

  const visual = tests
    .filter((t) => t.tags.includes('@visual'))
    .map((t) => {
      const att = lastAttempt(t)?.attachments ?? [];
      const pick = (suffix: string) => att.find((a) => a.name.endsWith(suffix) && a.contentType.startsWith('image/'))?.url;
      return { testId: t.id, title: t.title, project: t.project, file: t.file, line: t.line, status: t.status, flagged: !!t.flagged,
        expected: pick('-expected.png'), actual: pick('-actual.png'), diff: pick('-diff.png'), message: lastAttempt(t)?.errors[0]?.message };
    });

  // Aggregate axe violations by rule across routes/projects.
  const rules = new Map<string, { id: string; impact: string | null; help: string; helpUrl: string; description: string; routes: Set<string>; projects: Set<string>; nodes: { target: string; html: string; failureSummary: string; route: string }[] }>();
  for (const { data } of jsonAttachments<A11yReport>(run, 'a11y-violations')) {
    for (const v of data.violations) {
      const r = rules.get(v.id) ?? { id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl, description: v.description, routes: new Set(), projects: new Set(), nodes: [] };
      r.routes.add(data.route);
      r.projects.add(data.project);
      for (const n of v.nodes) if (!r.nodes.some((x) => x.target === n.target && x.route === data.route)) r.nodes.push({ ...n, route: data.route });
      rules.set(v.id, r);
    }
  }
  const impactRank: Record<string, number> = { critical: 0, serious: 1, moderate: 2, minor: 3 };
  const a11y = [...rules.values()]
    .map((r) => ({ ...r, routes: [...r.routes], projects: [...r.projects] }))
    .sort((a, b) => (impactRank[a.impact ?? 'minor'] ?? 4) - (impactRank[b.impact ?? 'minor'] ?? 4));
  const a11yAudits = jsonAttachments<A11yReport>(run, 'a11y-violations').length;

  // Web vitals: worst (max) value per metric across perf tests, preferring chromium where present.
  const vitalsList = jsonAttachments<VitalsReport>(run, 'web-vitals').map((x) => x.data);
  const worst = (k: string) => {
    const vals = vitalsList.map((v) => v.metrics[k]).filter((v): v is number => typeof v === 'number');
    return vals.length ? Math.max(...vals) : null;
  };
  const budgets = vitalsList[0]?.budgets;
  const vitals = vitalsList.length ? {
    samples: vitalsList.length,
    budgets,
    lcp: worst('lcp'), cls: worst('cls'), inp: worst('inp'), ttfb: worst('ttfb'), fcp: worst('fcp'),
    perRoute: vitalsList.map((v) => ({ route: v.route, project: v.project, ...v.metrics })),
  } : null;

  return {
    run: runSummary(run),
    realFailures: real.map(slimTest),
    flaky: flaky.map(slimTest),
    coverage,
    visual,
    a11y,
    a11yAudits,
    vitals,
    maxRetries: run.request.retries ?? 0,
  };
}
