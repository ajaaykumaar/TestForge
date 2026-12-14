// Traceability: story / requirement → test cases → latest automated and manual results → defects.
// Story sign-off: when every case of a story passed and no defect is open, QA closes the ticket in Jira / GitHub
// with the evidence table as a comment (or reopens it).
import { $, $$, api, html, icon, render, on, empty, badge, modal, toast } from '../lib.js';
import { pp, can, state } from '../state.js';
import { wfBase } from '../components/workflow.js';
import { TYPE_LABEL } from './project-wizard.js';

const RES = (r) => (r === 'passed' || r === 'pass' ? ['check_circle', 'ok'] : r === 'failed' || r === 'fail' ? ['cancel', 'err'] : r === 'flaky' ? ['change_circle', 'warn'] : r === 'blocked' ? ['block', 'warn'] : ['radio_button_unchecked', 'muted']);

export default async function traceability(root, ctx) {
  ctx.fill();
  let tab = ctx.query.tab || 'matrix';
  let q = (ctx.query.q ?? '').toLowerCase();
  let onlyGaps = false;

  render(root, html`${ctx.head('Traceability', 'From each story and requirement to its test cases, their latest results and open defects.')}
    <section class="card grow"><div class="row" style="padding:0 8px;border-bottom:1px solid var(--outline-variant)"><div class="tabs grow" role="tablist" style="border:0">${[['matrix', 'Coverage matrix', 'account_tree'], ['signoff', 'Story sign-off', 'task_alt']].map(([v, l, ic]) => html`<button role="tab" data-tab="${v}" aria-selected="${v === tab}">${icon(ic, 'sm')}${l}</button>`)}</div>
      <label class="check" data-gaps-wrap style="margin-right:12px"><input type="checkbox" data-gaps> Only gaps</label><div class="input-icon" style="width:260px;margin-right:8px">${icon('search', 'sm')}<input class="input" placeholder="Filter" data-q value="${q}"></div></div>
      <div class="row gap-md" data-sum style="padding:10px 16px;border-bottom:1px solid var(--outline-variant)"></div>
      <div class="card-body flush scroll grow" data-body></div></section>`);

  let matrix = null;
  let tickets = null;

  const drawMatrix = () => {
    const s = matrix.summary;
    render($('[data-sum]', root), html`<span class="body-sm"><b>${s.items}</b> stories / requirements</span><span class="body-sm ok"><b>${s.covered}</b> covered</span><span class="body-sm ${s.uncovered ? 'err' : 'muted'}"><b>${s.uncovered}</b> without cases</span><span class="body-sm muted"><b>${s.cases}</b> active cases</span>`);
    const rows = matrix.rows.filter((g) => (!onlyGaps || !g.cases.length || g.cases.some((c) => !c.lastRun && !c.lastManual) || g.cases.some((c) => c.defects.some((d) => !['closed', 'resolved'].includes(d.status))))
      && (!q || `${g.key} ${g.title} ${g.cases.map((c) => `${c.id} ${c.title}`).join(' ')}`.toLowerCase().includes(q)));
    render($('[data-body]', root), rows.length ? html`<table class="table"><thead><tr><th style="width:220px">Story / requirement</th><th>Test case</th><th>Type</th><th>Automated</th><th>Manual</th><th>Defects</th></tr></thead><tbody>
      ${rows.map((g) => (g.cases.length ? g.cases : [null]).map((c, i) => html`<tr>
        ${i === 0 ? html`<td rowspan="${Math.max(1, g.cases.length)}" style="vertical-align:top;border-right:1px solid var(--outline-variant)"><div class="col" style="gap:2px"><span class="row gap-xs">${icon(g.kind === 'story' ? 'bookmark' : g.kind === 'requirement' ? 'description' : 'link_off', 'sm muted')}<b class="mono-sm">${g.key}</b></span><span class="body-sm muted">${g.title}</span>${!g.cases.length ? html`<span class="badge fail" style="align-self:flex-start">No cases</span>` : ''}</div></td>` : ''}
        ${c ? html`<td><a href="#/repository?id=${c.id}" class="mono-sm">${c.id}</a> <span class="body-sm">${c.title}</span></td><td>${TYPE_LABEL[c.type] ?? c.type}</td>
          <td>${c.automation === 'automated' ? html`<span class="row gap-xs">${icon(...RES(c.lastRun?.status))}${c.lastRun ? html`<a href="#/runs/${c.lastRun.runId}" class="body-sm">${c.lastRun.status}</a>` : html`<span class="muted body-sm">not run</span>`}</span>` : html`<span class="muted body-sm">manual</span>`}</td>
          <td>${c.lastManual ? html`<span class="row gap-xs">${icon(...RES(c.lastManual.result))}<span class="body-sm">${c.lastManual.result}</span></span>` : html`<span class="muted body-sm">–</span>`}</td>
          <td>${c.defects.length ? c.defects.map((d) => html`<a href="#/defects?id=${d.id}" class="chip mono-sm" style="margin:1px">${d.key ?? d.id} · ${d.status}</a>`) : html`<span class="muted">–</span>`}</td>`
        : html`<td colspan="5" class="muted body-sm">${can('run') && g.kind === 'story' ? html`<a href="#${wfBase(state.project.platforms[0])}/generate?story=${g.key}">Generate test cases for ${g.key}</a>` : 'No test cases yet'}</td>`}</tr>`))}</tbody></table>`
      : empty('account_tree', matrix.rows.length ? 'Nothing matches' : 'Nothing to trace yet', 'Import stories or upload requirement documents, then generate test cases.'));
  };

  const drawSignoff = () => {
    const st = tickets.stories;
    render($('[data-sum]', root), html`<span class="body-sm"><b>${st.length}</b> stories</span><span class="body-sm ok"><b>${st.filter((s) => s.readyToClose).length}</b> ready to close</span><span class="body-sm muted">A story is ready when every case passed and no defect is open.</span>`);
    const rows = st.filter((s) => (!onlyGaps || !s.readyToClose) && (!q || `${s.key} ${s.title}`.toLowerCase().includes(q)));
    render($('[data-body]', root), rows.length ? html`<table class="table"><thead><tr><th>Story</th><th>Tracker status</th><th class="num">Cases</th><th>Results</th><th>Open defects</th><th>Verdict</th><th></th></tr></thead><tbody>
      ${rows.map((s) => html`<tr><td><div class="col" style="gap:0"><span class="row gap-xs"><b class="mono-sm">${s.key}</b>${s.url ? html`<a href="${s.url}" target="_blank" rel="noopener" aria-label="Open in tracker">${icon('open_in_new', 'sm')}</a>` : ''}</span><span class="body-sm muted truncate" style="max-width:320px">${s.title}</span></div></td>
        <td>${s.status ?? html`<span class="muted">${s.tracker ? '–' : 'not imported'}</span>`}</td><td class="num">${s.cases}</td>
        <td class="body-sm">${Object.entries(s.counts).map(([k, n]) => html`<span class="row gap-xs" style="display:inline-flex;margin-right:8px">${icon(...RES(k))}${n} ${k}</span>`)}</td>
        <td>${s.openDefects.length ? s.openDefects.map((d) => html`<a class="chip mono-sm" href="#/defects?id=${d}">${d}</a>`) : html`<span class="muted">–</span>`}</td>
        <td>${s.readyToClose ? badge('ready', 'pass') : badge(s.cases ? 'not ready' : 'no cases', s.cases ? 'flaky' : '')}</td>
        <td class="num">${can('run') && s.tracker ? html`<button class="btn sm ${s.readyToClose ? 'primary' : ''}" data-close="${s.key}" ${s.readyToClose ? '' : 'data-force'}>${icon('task_alt', 'sm')} Close</button><button class="btn sm ghost" data-reopen="${s.key}" aria-label="Reopen ${s.key}">${icon('replay', 'sm')}</button>` : ''}</td></tr>`)}</tbody></table>`
      : empty('task_alt', st.length ? 'Nothing matches' : 'No stories linked', 'Stories appear when test cases reference them (story key) or when they are imported for this project.'));
  };

  const draw = async () => {
    $$('[data-tab]', root).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    $('[data-gaps-wrap]', root).lastChild.textContent = tab === 'matrix' ? ' Only gaps' : ' Only not ready';
    if (tab === 'matrix') { matrix ??= await api(pp('/traceability')); drawMatrix(); }
    else { tickets ??= await api(pp('/tickets')); drawSignoff(); }
  };
  await draw();

  on(root, 'click', '[data-tab]', (_e, b) => { tab = b.dataset.tab; draw(); });
  on(root, 'input', '[data-q]', (e) => { q = e.target.value.toLowerCase(); draw(); });
  on(root, 'change', '[data-gaps]', (e) => { onlyGaps = e.target.checked; draw(); });
  const transition = async (key, to, force) => {
    const v = await modal({
      title: to === 'done' ? `Close ${key}` : `Reopen ${key}`,
      subtitle: to === 'done' ? (force ? 'Not every case passed or a defect is still open. Closing anyway is recorded in the comment.' : 'The ticket moves to Done with the test evidence as a comment.') : 'The ticket moves back to To do with your note.',
      fields: [{ name: 'comment', label: 'Comment', type: 'textarea', rows: 4, placeholder: to === 'done' ? 'Tested on staging build 2.14.0.' : 'Regression found in …' }, { name: 'evidence', label: 'Attach the results table', type: 'checkbox', value: true }],
      submitLabel: to === 'done' ? 'Close ticket' : 'Reopen ticket', danger: !!force,
      onSubmit: (x) => api(pp(`/tickets/${key}/transition`), { method: 'POST', body: { to, comment: x.comment, evidence: !!x.evidence, force: !!force } }),
    });
    if (v) { toast(`${key} → ${v.status}`, 'success'); tickets = null; draw(); }
  };
  on(root, 'click', '[data-close]', (_e, b) => transition(b.dataset.close, 'done', b.hasAttribute('data-force')));
  on(root, 'click', '[data-reopen]', (_e, b) => transition(b.dataset.reopen, 'todo', false));
}
