// Project dashboard: KPIs, 14-day trend, quick actions, recent runs, QA workload. Fits one screen.
import { $, api, html, icon, render, raw, fmtMs, fmtPct, fmtAgo, runBadge, resultBar, empty, onSocket, plural } from '../lib.js';
import { state, pp, can } from '../state.js';
import { stackedColumns, wireTooltips } from '../charts.js';

export default async function dashboard(root, ctx) {
  ctx.fill();
  const p = state.project;
  const mobile = !p.platforms.includes('web');
  const wf = mobile ? `/mobile/${p.platforms[0]}` : '/web';
  const draw = async () => {
    const [s, o] = await Promise.all([api(pp('/dashboard')), api(pp('/overview')).catch(() => null)]);
    const delta = (v, unit = '', inv = false) => (v == null ? html`<span class="delta">no previous week</span>` : html`<span class="delta ${(v >= 0) !== inv ? 'ok' : 'err'}">${v >= 0 ? '+' : ''}${unit === 'ms' ? fmtMs(Math.abs(v)) : v.toFixed(1) + unit} vs prior 7d</span>`);
    render(root, html`${ctx.head(p.name, html`${p.platforms.map((x) => (x === 'ios' ? 'iOS' : x[0].toUpperCase() + x.slice(1))).join(' + ')} · ${p.tool} · ${p.bdd ? 'Cucumber BDD' : 'specs'} ${p.baseUrl ? html`· <span class="mono-sm">${p.baseUrl}</span>` : ''}`,
      html`<div class="row">${can('run') ? html`<a class="btn" href="#${wf}/generate">${icon('auto_awesome', 'sm')} Generate test cases</a><a class="btn primary" href="#${wf}/execute">${icon('play_arrow', 'sm')} Execute</a>` : ''}</div>`)}
    <div class="grid g6" style="flex-shrink:0">
      <div class="card kpi"><span class="label">${icon('verified', 'sm ok')}Pass rate (7d)</span><span class="value">${fmtPct(s.passRate.pct, 1)}</span>${delta(s.passRate.deltaPct, ' pts')}</div>
      <div class="card kpi"><span class="label">${icon('error', 'sm err')}Failures (latest)</span><span class="value">${s.failures.real}</span><span class="delta">${s.failures.flaky} flaky${s.failures.runId ? html` · <a href="#/runs/${s.failures.runId}">open run</a>` : ''}</span></div>
      <div class="card kpi"><span class="label">${icon('timer', 'sm')}Avg run time</span><span class="value">${fmtMs(s.duration.avgMs)}</span>${delta(s.duration.deltaMs, 'ms', true)}</div>
      <div class="card kpi"><span class="label">${icon('inventory_2', 'sm')}Test cases</span><span class="value">${o?.testCases?.total ?? '—'}</span><span class="delta">${o ? `${o.testCases.automated} automated · ${o.testCases.approved} approved` : ''}</span></div>
      <div class="card kpi"><span class="label">${icon('bug_report', 'sm')}Open defects</span><span class="value">${o?.defects?.open ?? '—'}</span><span class="delta">${o ? `${o.defects.critical} critical/high` : ''}</span></div>
      <div class="card kpi"><span class="label">${s.activeRuns ? raw('<span class="dot live"></span>') : icon('memory', 'sm')}Active runs</span><span class="value">${s.activeRuns}</span><span class="delta">${s.workers.busy}/${s.workers.capacity} workers · ${s.workers.queued} queued</span></div>
    </div>
    <div class="grid" style="grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);margin-top:12px;flex-shrink:0">
      <section class="card"><div class="card-head">${icon('bar_chart', 'sm')}<span class="h-sm grow">Test results, last 14 days</span><a class="label-md" href="#/reports">Reports</a></div><div class="card-body" data-chart>${raw(stackedColumns(s.trend, undefined, { height: 140 }))}</div></section>
      <section class="card"><div class="card-head">${icon('bolt', 'sm')}<span class="h-sm">Quick actions</span></div><div class="card-body grid g2">
        ${[
          ['upload_file', 'Upload PRD / BRD / FRD', '#/documents'], ['view_kanban', 'Import epics & stories', '#/backlog'],
          ['fact_check', 'Validate cases & scripts', `#${wf}/validate`], ['checklist', 'Manual execution', '#/manual'],
          ['healing', 'Heal failed tests', '#/healing'], ['bug_report', 'Log a defect', '#/defects?new=1'],
        ].map(([ic, label, href]) => html`<a class="choice" href="${href}" style="padding:10px;text-decoration:none;color:inherit;align-items:center">${icon(ic, 'sm info')}<span class="label-lg">${label}</span></a>`)}</div></section>
    </div>
    <div class="grid grow" style="grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);margin-top:12px">
      <section class="card"><div class="card-head">${icon('history', 'sm')}<span class="h-sm grow">Recent runs</span><a class="label-md" href="#/runs">All runs</a></div>
        <div class="card-body flush table-wrap grow">${s.recentRuns.length ? html`<table class="table interactive"><thead><tr><th>Run</th><th>Status</th><th style="width:22%">Results</th><th>Started by</th><th class="num">Duration</th><th>When</th></tr></thead><tbody>
          ${s.recentRuns.map((r) => html`<tr data-run="${r.id}"><td class="truncate" style="max-width:260px"><span class="label-lg">${r.label || r.id}</span><div class="muted mono-sm">${r.id} · ${r.env?.name ?? r.env ?? ''}</div></td><td>${runBadge(r)}</td><td>${resultBar(r.counts)}</td><td class="muted">${r.actor}</td><td class="num mono-sm">${fmtMs(r.durationMs)}</td><td class="muted">${fmtAgo(r.createdAt)}</td></tr>`)}</tbody></table>`
          : empty('play_circle', 'No runs yet', 'Generate and validate test cases, then execute them.', can('run') ? html`<a class="btn primary" href="#${wf}/execute">Execute</a>` : '')}</div></section>
      <section class="card"><div class="card-head">${icon('groups', 'sm')}<span class="h-sm grow">Team workload</span><a class="label-md" href="#/my-tasks">My tasks</a></div>
        <div class="card-body flush scroll grow">${o?.workload?.length ? html`<div class="list">${o.workload.map((w) => html`<div class="list-item" style="cursor:default"><div class="avatar">${w.name.slice(0, 2).toUpperCase()}</div><div class="col grow" style="gap:0"><span class="label-lg">${w.name}</span><span class="muted body-sm">${plural(w.open, 'open story', 'open stories')} · ${w.done} done</span></div>${resultBar({ passed: w.done, skipped: w.open })}</div>`)}</div>`
          : empty('group_off', 'No assignments yet', 'Admins assign stories from the board; they appear here.')}</div></section>
    </div>`);
    wireTooltips($('[data-chart]', root));
  };
  await draw();
  let t;
  const off = onSocket((m) => { if (['run:started', 'run:finished', 'run:begin'].includes(m.type)) { clearTimeout(t); t = setTimeout(draw, 800); } });
  root.addEventListener('click', (e) => { const r = e.target.closest('[data-run]'); if (r) ctx.navigate(`/runs/${r.dataset.run}`); });
  return () => { off(); clearTimeout(t); };
}
