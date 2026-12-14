// Reports & coverage: pass-rate trend, execution and automation coverage, results by test type, top failing cases,
// defect mix. Everything is project-scoped and computed from runs, the repository and Defects.
import { $, api, html, icon, render, on, raw, empty, fmtMs, fmtNum } from '../lib.js';
import { pp } from '../state.js';
import { stackedColumns, wireTooltips } from '../charts.js';
import { TYPE_LABEL } from './project-wizard.js';

export default async function reports(root, ctx) {
  ctx.fill();
  let days = Number(ctx.query.days) || 30;

  render(root, html`${ctx.head('Reports & coverage', 'How the suite is doing: stability over time, what is covered, and where it fails.',
    html`<div class="seg" data-days>${[7, 14, 30, 90].map((d) => html`<button type="button" data-v="${d}" aria-pressed="${d === days}">${d} days</button>`)}</div>`)}<div class="col gap-md grow" data-body style="min-height:0"></div>`);

  const draw = async () => {
    const r = await api(pp(`/reports?days=${days}`));
    const k = r.kpis;
    const kpi = (l, v, sub, cls = '') => html`<div class="card kpi grow"><span class="label">${l}</span><span class="value ${cls}">${v}</span><span class="delta">${sub}</span></div>`;
    const rows = r.trend.map((t) => ({ ...t, label: t.day.slice(5), date: t.day }));
    const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);
    render($('[data-body]', root), html`
      <div class="row gap-md">${kpi('Pass rate', k.passRate === null ? '–' : `${k.passRate}%`, `${fmtNum(k.executed)} test executions`, k.passRate === null ? '' : k.passRate >= 95 ? 'ok' : k.passRate >= 80 ? 'warn' : 'err')}
        ${kpi('Runs', k.runs, `last ${r.days} days`)}${kpi('Automation', `${k.automation}%`, 'of active cases automated')}${kpi('Execution coverage', `${k.executionCoverage}%`, 'cases with a result')}
        ${kpi('Avg run time', k.avgDurationMs ? fmtMs(k.avgDurationMs) : '–', 'per run')}${kpi('Open defects', k.openDefects, `${r.defects.critical} critical`, k.openDefects ? 'warn' : '')}</div>
      <div class="split grow" style="grid-template-columns:minmax(0,1.4fr) minmax(0,1fr)">
        <div class="col gap-md" style="min-height:0">
          <section class="card"><div class="card-head">${icon('bar_chart', 'sm')}<span class="h-sm grow">Test results per day</span></div><div class="card-body" data-chart>${r.trend.some((t) => t.runs) ? raw(stackedColumns(rows, undefined, { height: 150, title: 'Test results per day' })) : empty('bar_chart', 'No runs in this period')}</div></section>
          <section class="card grow"><div class="card-head">${icon('category', 'sm')}<span class="h-sm grow">By type of testing</span></div><div class="card-body flush scroll grow">
            ${r.byType.length ? html`<table class="table"><thead><tr><th>Type</th><th class="num">Cases</th><th class="num">Automated</th><th class="num">Passed</th><th class="num">Failed</th><th class="num">Not run</th><th style="width:160px">Result</th></tr></thead><tbody>
              ${r.byType.map((t) => html`<tr><td>${TYPE_LABEL[t.type] ?? t.type}</td><td class="num">${t.total}</td><td class="num">${t.automated} <span class="muted">(${pct(t.automated, t.total)}%)</span></td><td class="num ok">${t.passed}</td><td class="num ${t.failed ? 'err' : ''}">${t.failed}</td><td class="num muted">${t.notRun}</td>
                <td>${raw(`<div class="bar" role="img" aria-label="${t.passed} passed, ${t.failed} failed, ${t.notRun} not run">${t.passed ? `<span class="p" style="width:${pct(t.passed, t.total)}%"></span>` : ''}${t.failed ? `<span class="f" style="width:${pct(t.failed, t.total)}%"></span>` : ''}${t.notRun ? `<span class="i" style="width:${pct(t.notRun, t.total)}%"></span>` : ''}</div>`)}</td></tr>`)}</tbody></table>` : empty('category', 'No test cases yet')}</div></section>
        </div>
        <div class="col gap-md" style="min-height:0">
          <section class="card grow"><div class="card-head">${icon('trending_down', 'sm')}<span class="h-sm grow">Top failing cases</span></div><div class="card-body flush scroll grow">
            ${r.topFailing.length ? html`<div class="list">${r.topFailing.map((t) => html`<a class="list-item" href="#/repository?id=${t.tcId}"><span class="mono-sm" style="flex:none">${t.tcId}</span><span class="body-sm truncate grow">${t.title}</span><span class="badge fail">${t.failures}×</span></a>`)}</div>` : empty('check_circle', 'No failures in this period')}</div></section>
          <section class="card"><div class="card-head">${icon('bug_report', 'sm')}<span class="h-sm grow">Open defects by severity</span><a class="label-md" href="#/defects">Defects</a></div><div class="card-body col gap-sm">
            ${['critical', 'major', 'minor', 'trivial'].map((s) => { const n = r.defects.bySeverity[s] ?? 0; const max = Math.max(1, ...Object.values(r.defects.bySeverity)); return html`<div class="row gap-sm"><span class="label-md" style="width:70px;text-transform:capitalize">${s}</span><div class="bar grow" role="img" aria-label="${n} ${s}">${raw(n ? `<span class="${s === 'critical' || s === 'major' ? 'f' : 's'}" style="width:${(n / max) * 100}%"></span>` : '')}</div><b class="num" style="width:28px;text-align:right">${n}</b></div>`; })}
          </div></section>
        </div>
      </div>`);
    const c = $('[data-chart]', root);
    if (c) wireTooltips(c);
  };
  await draw();
  on(root, 'click', '[data-days] button', async (_e, b) => { days = Number(b.dataset.v); root.querySelectorAll('[data-days] button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); await draw(); });
}
