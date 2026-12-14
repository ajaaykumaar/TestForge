/** Bugs found by exploratory runs: merged across roles, with screenshot URLs and a ready-to-file bug report. */
import { runs } from './runs';

export interface FindingView {
  id: string; severity: 'critical' | 'major' | 'minor'; kind: string; title: string; url: string; role: string;
  detail?: string; steps: string[]; screenshotUrl?: string;
}

export function findingsOf(runId: string) {
  const run = runs.get(runId);
  if (!run) throw new Error('Run not found');
  const findings: FindingView[] = [];
  const summary: { role: string; pages: number; actions: number; seed: number }[] = [];
  for (const t of Object.values(run.tests)) {
    const a = t.attempts[t.attempts.length - 1];
    if (!a) continue;
    const json = a.attachments.find((x) => x.name === 'explore-findings' && x.body);
    if (!json) continue;
    let result: any;
    try { result = JSON.parse(json.body!); } catch { continue; }
    summary.push({ role: result.role, pages: result.pagesVisited?.length ?? 0, actions: result.actions ?? 0, seed: result.seed });
    for (const f of result.findings ?? []) {
      findings.push({ ...f, screenshotUrl: f.screenshot ? a.attachments.find((x) => x.name === f.screenshot)?.url : undefined });
    }
  }
  const rank = { critical: 0, major: 1, minor: 2 } as const;
  findings.sort((x, y) => rank[x.severity] - rank[y.severity]);
  return {
    runId, status: run.status, env: run.env, explore: run.request.explore ?? null, summary, findings,
    counts: { critical: findings.filter((f) => f.severity === 'critical').length, major: findings.filter((f) => f.severity === 'major').length, minor: findings.filter((f) => f.severity === 'minor').length },
  };
}

/** Markdown bug report for one finding (GitHub/Jira/Teams/Chat). */
export function bugReport(runId: string, f: FindingView, envName: string, publicUrl?: string) {
  const base = publicUrl?.replace(/\/+$/, '');
  return [
    `**Severity:** ${f.severity} · **Type:** ${f.kind} · **Role:** ${f.role} · **Environment:** ${envName}`,
    `**Page:** ${f.url}`,
    '',
    '**Steps to reproduce**',
    ...f.steps.map((s, i) => `${i + 1}. ${s}`),
    '',
    '**Actual result**',
    f.detail ? f.detail : f.title,
    '',
    `Found by TestForge exploratory testing (run ${runId}${base ? `, ${base}/reports-coverage/ReportsCoverage.html?run=${runId}` : ''}).`,
    ...(f.screenshotUrl && base ? ['', `Screenshot: ${base}${f.screenshotUrl}`] : []),
  ].join('\n');
}
