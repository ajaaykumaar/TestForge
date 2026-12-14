// Runs: every automated run of the current project, live-updating, filterable.
import { $, api, html, icon, render, on, empty, fmtAgo, fmtMs, runBadge, resultBar, onSocket } from '../lib.js';
import { pp, state } from '../state.js';

export default async function runsPage(root, ctx) {
  ctx.fill();
  let runs = await api(pp('/runs?limit=200'));
  let status = ctx.query.status || '';
  let q = '';

  render(root, html`${ctx.head('Runs', 'Automated executions of this project. Open a run for live progress, failures, traces and retest.')}
    <div class="row gap-md" style="margin-bottom:12px"><div class="seg" data-status>${[['', 'All'], ['running', 'Running'], ['passed', 'Passed'], ['failed', 'Failed'], ['flaky', 'Flaky'], ['error', 'Error']].map(([v, l]) => html`<button type="button" data-v="${v}" aria-pressed="${status === v}">${l}</button>`)}</div>
      <div class="input-icon grow" style="max-width:320px">${icon('search', 'sm')}<input class="input" placeholder="Filter by label, id or person" data-q></div><span class="grow"></span><span class="muted body-sm" data-count></span></div>
    <section class="card grow"><div class="card-body flush scroll grow" data-table></div></section>`);

  const draw = () => {
    const rows = runs.filter((r) => (!status || (status === 'running' ? ['running', 'queued'].includes(r.status) : r.status === status))
      && (!q || `${r.label} ${r.id} ${r.actor} ${r.trigger}`.toLowerCase().includes(q)));
    $('[data-count]', root).textContent = `${rows.length} of ${runs.length}`;
    render($('[data-table]', root), rows.length ? html`<table class="table interactive"><thead><tr><th>Run</th><th>Status</th><th style="width:180px">Result</th><th>Target</th><th>Trigger</th><th>By</th><th class="num">Duration</th><th>Started</th></tr></thead><tbody>
      ${rows.map((r) => html`<tr data-id="${r.id}"><td><div class="col" style="gap:0"><span class="label-lg truncate" style="max-width:320px">${r.label}</span><span class="mono-sm muted">${r.id}</span></div></td><td>${runBadge(r)}</td>
        <td>${resultBar(r.counts)}<span class="muted body-sm">${r.counts.passed} passed · ${r.counts.failed} failed${r.counts.flaky ? ` · ${r.counts.flaky} flaky` : ''}</span></td>
        <td class="truncate" style="max-width:180px" title="${r.env?.baseURL ?? ''}">${(r.projects ?? []).join(', ')}<div class="muted body-sm truncate">${r.env?.name ?? ''}</div></td><td>${r.trigger}</td><td>${r.actor}</td><td class="num">${fmtMs(r.durationMs)}</td><td>${fmtAgo(r.createdAt)}</td></tr>`)}</tbody></table>`
      : empty('play_circle', runs.length ? 'No runs match' : 'No runs yet', runs.length ? 'Change the filter.' : 'Start one from Execute.', runs.length ? '' : html`<a class="btn" href="#/web/execute">Execute</a>`));
  };
  draw();
  on(root, 'click', '[data-status] button', (_e, b) => { status = b.dataset.v; root.querySelectorAll('[data-status] button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); draw(); });
  on(root, 'input', '[data-q]', (e) => { q = e.target.value.toLowerCase(); draw(); });
  on(root, 'click', 'tr[data-id]', (_e, tr) => ctx.navigate(`/runs/${tr.dataset.id}`));

  return onSocket((m) => {
    if (m.channel !== 'global' || m.event?.type !== 'run:summary') return;
    const r = m.event.run;
    if (r.projectId !== state.project.id) return;
    const i = runs.findIndex((x) => x.id === r.id);
    if (i >= 0) runs[i] = r; else runs = [r, ...runs];
    draw();
  });
}
