// Backlog: epics and stories imported from the project's Jira / GitHub board, with test coverage per story.
// Import one epic (pick stories) or everything at once; each story links to generation and traceability.
import { $, $$, api, html, icon, render, busy, empty, badge, fmtAgo, modal, loading, toast } from '../lib.js';
import { state, pp, can } from '../state.js';
import { wfBase } from '../components/workflow.js';

export default async function backlogPage(root, ctx) {
  ctx.fill();
  let data = await api(pp('/backlog'));
  const f = { q: '', epic: '', cov: '' };
  const gen = `${wfBase(state.project.platforms[0])}/generate`;
  const ready = () => data.trackers.filter((t) => t.ready);

  render(root, html`${ctx.head('Backlog', 'Epics and stories from your board, with test coverage for each story.', can('run') ? html`<button class="btn primary" data-import>${icon('download', 'sm')} Import from board</button>` : '')}
    <div class="row gap-md" data-kpis style="margin-bottom:12px"></div>
    <div class="row gap-md wrap" style="margin-bottom:12px">
      <select class="select" data-sel="epic" style="width:220px"></select>
      <div class="seg" data-f="cov">${[['', 'All'], ['none', 'No cases'], ['failing', 'Failing'], ['passing', 'All passing']].map(([v, l]) => html`<button type="button" data-v="${v}" aria-pressed="${f.cov === v}">${l}</button>`)}</div>
      <div class="input-icon grow" style="max-width:320px">${icon('search', 'sm')}<input class="input" placeholder="Search key, title or assignee" data-q></div>
    </div>
    <section class="card grow"><div class="card-body flush scroll grow" data-table></div></section>`);

  const draw = () => {
    const ss = data.stories;
    const k = (l, v, c = '') => html`<div class="card kpi grow"><span class="label">${l}</span><span class="value ${c}">${v}</span></div>`;
    const none = ss.filter((s) => !s.cases).length;
    render($('[data-kpis]', root), html`${k('Stories', ss.length)}${k('Epics', new Set(ss.map((s) => s.epic).filter(Boolean)).size)}${k('Without test cases', none, none ? 'warn' : 'ok')}${k('With failures', ss.filter((s) => s.failed).length, ss.some((s) => s.failed) ? 'err' : '')}${k('Fully passing', ss.filter((s) => s.cases && s.passed === s.cases).length, 'ok')}`);
    const epics = [...new Set(ss.map((s) => s.epic).filter(Boolean))].sort();
    render($('[data-sel=epic]', root), html`<option value="">All epics</option>${epics.map((e) => html`<option value="${e}" ${f.epic === e ? 'selected' : ''}>${e}</option>`)}`);
    const rows = ss.filter((s) => (!f.epic || s.epic === f.epic)
      && (!f.cov || (f.cov === 'none' ? !s.cases : f.cov === 'failing' ? s.failed : s.cases && s.passed === s.cases))
      && (!f.q || `${s.key} ${s.title} ${s.assignee ?? ''} ${s.owner ?? ''}`.toLowerCase().includes(f.q)));
    render($('[data-table]', root), rows.length ? html`<table class="table"><thead><tr><th>Story</th><th>Title</th><th>Epic</th><th>Status</th><th>Assignee</th><th>Cases</th><th>Coverage</th><th></th></tr></thead><tbody>
      ${rows.map((s) => html`<tr><td class="mono-sm">${s.url ? html`<a href="${s.url}" target="_blank" rel="noopener">${s.key}</a>` : s.key}</td>
        <td class="truncate" style="max-width:360px" title="${s.title}">${s.title}${s.criteria ? '' : html` <span class="muted label-sm" title="No acceptance criteria on the ticket">· no AC</span>`}</td>
        <td class="mono-sm">${s.epic ?? '–'}</td><td>${s.status ? badge(s.status, '') : '–'}</td><td>${s.owner || s.assignee || html`<span class="muted">–</span>`}</td>
        <td>${s.cases ? html`<a href="#/repository?story=${encodeURIComponent(s.key)}">${s.cases}</a> <span class="muted label-sm">${s.automated} auto</span>` : html`<span class="muted">0</span>`}</td>
        <td style="min-width:120px">${s.cases ? html`<div class="row gap-xs"><div class="bar grow"><span class="p" style="width:${(s.passed / s.cases) * 100}%"></span><span class="f" style="width:${(s.failed / s.cases) * 100}%"></span></div><span class="label-sm muted">${s.passed}/${s.cases}</span></div>` : html`<span class="muted label-sm">not covered</span>`}</td>
        <td class="row gap-xs" style="justify-content:flex-end">${can('run') ? html`<a class="btn sm ghost" href="#${gen}?mode=story&story=${encodeURIComponent(s.key)}" title="Generate test cases">${icon('auto_awesome', 'sm')}</a>` : ''}<a class="btn sm ghost" href="#/traceability?tab=signoff&q=${encodeURIComponent(s.key)}" title="Traceability & sign-off">${icon('account_tree', 'sm')}</a></td></tr>`)}</tbody></table>`
      : empty('view_kanban', ss.length ? 'No stories match' : 'No stories yet', ss.length ? 'Change the filters.' : ready().length ? 'Import epics and stories from your board.' : html`Link Jira or GitHub Issues under <a href="#/settings/integrations">Settings › Jira &amp; GitHub</a>, then import.`));
  };
  draw();

  root.addEventListener('input', (e) => { if ('q' in e.target.dataset) { f.q = e.target.value.toLowerCase(); draw(); } });
  root.addEventListener('change', (e) => { if (e.target.dataset.sel === 'epic') { f.epic = e.target.value; draw(); } });
  root.addEventListener('click', async (e) => {
    const seg = e.target.closest('[data-f] button');
    if (seg) { f.cov = seg.dataset.v; $$('[data-f] button', root).forEach((b) => b.setAttribute('aria-pressed', String(b === seg))); return draw(); }
    if (e.target.closest('[data-import]')) {
      if (!ready().length) return toast('No board is connected. An admin links Jira or GitHub Issues in Settings.', 'warning');
      if (await importDialog(data)) { data = await api(pp('/backlog')); draw(); }
    }
  });
}

async function importDialog(data) {
  const trackers = data.trackers.filter((t) => t.ready);
  let tracker = data.board?.kind && trackers.some((t) => t.id === data.board.kind) ? data.board.kind : trackers[0].id;
  let epics = [];
  let epic = null;
  let stories = [];
  let done = false;
  return modal({
    title: 'Import from board', subtitle: 'Pick an epic and its stories, or import every epic at once.', wide: true, submitLabel: 'Import selected',
    body: html`<div class="row gap-md" style="margin-bottom:12px">
        ${trackers.length > 1 ? html`<select class="select" data-tr style="width:180px">${trackers.map((t) => html`<option value="${t.id}" ${t.id === tracker ? 'selected' : ''}>${t.name}</option>`)}</select>` : html`<span class="chip">${trackers[0].name}</span>`}
        <label class="check"><input type="checkbox" data-done> Include done</label><label class="check"><input type="checkbox" name="createBranches"> Create story branches</label>
        <span class="spacer"></span><button type="button" class="btn" data-all>${icon('select_all', 'sm')} Import all epics</button></div>
      <div class="grid g2" style="height:360px;min-height:0"><div class="list card scroll" data-epics></div><div class="list card scroll" data-stories></div></div>`,
    onMount: (form, close) => {
      const ep = $('[data-epics]', form);
      const st = $('[data-stories]', form);
      const loadEpics = async () => {
        render(ep, loading('Loading epics…')); render(st, '');
        try { epics = await api(pp(`/backlog/epics?tracker=${tracker}${done ? '&done=1' : ''}`)); } catch (e) { return render(ep, empty('error', 'Could not load epics', e.message)); }
        render(ep, epics.length ? epics.map((x) => html`<button type="button" class="list-item" data-epic="${x.key}">${icon('flag', 'sm muted')}<span class="grow col" style="gap:0"><span class="mono-sm">${x.key}</span><span class="truncate body-sm">${x.title}</span></span>${x.status ? badge(x.status, '') : ''}</button>`) : empty('flag', 'No epics', 'Nothing open on this board.'));
      };
      const pick = async (key) => {
        epic = key;
        $$('[data-epic]', ep).forEach((b) => b.classList.toggle('selected', b.dataset.epic === key));
        render(st, loading('Loading stories…'));
        try { stories = await api(pp(`/backlog/epics/${encodeURIComponent(key)}/stories?tracker=${tracker}`)); } catch (e) { return render(st, empty('error', 'Could not load stories', e.message)); }
        render(st, stories.length ? html`<label class="list-item"><input type="checkbox" data-allst checked><b>All ${stories.length} stories</b></label>${stories.map((s) => html`<label class="list-item"><input type="checkbox" name="stories[]" value="${s.key}" checked><span class="grow col" style="gap:0"><span class="mono-sm">${s.key}${s.imported ? html` <span class="muted label-sm">· already imported</span>` : ''}</span><span class="truncate body-sm">${s.title}</span></span>${s.assignee ? html`<span class="muted label-sm">${s.assignee}</span>` : ''}</label>`)}` : empty('description', 'No stories in this epic'));
        $('[data-allst]', st)?.addEventListener('change', (e) => $$('[name="stories[]"]', st).forEach((c) => { c.checked = e.target.checked; }));
      };
      ep.addEventListener('click', (e) => { const b = e.target.closest('[data-epic]'); if (b) pick(b.dataset.epic); });
      $('[data-tr]', form)?.addEventListener('change', (e) => { tracker = e.target.value; loadEpics(); });
      $('[data-done]', form).addEventListener('change', (e) => { done = e.target.checked; loadEpics(); });
      $('[data-all]', form).addEventListener('click', async (e) => {
        const r = await busy(e.currentTarget, () => api(pp('/backlog/import'), { method: 'POST', body: { tracker, all: true, includeDone: done, createBranches: form.elements.createBranches.checked } }));
        if (r) { toast(`Imported ${r.imported} stories from ${r.epics} epics`, 'success'); close(true); }
      });
      form.addEventListener('submit', async (e) => {
        if (!epic) { e.stopImmediatePropagation(); e.preventDefault(); return toast('Pick an epic first.', 'warning'); }
      }, true);
      loadEpics();
    },
    onSubmit: async (v) => {
      const keys = v.stories ?? [];
      if (!keys.length) throw new Error('Select at least one story.');
      const r = await api(pp('/backlog/import'), { method: 'POST', body: { tracker, epic, stories: keys, createBranches: !!v.createBranches } });
      toast(`Imported ${Array.isArray(r) ? r.length : r.imported ?? keys.length} stories`, 'success');
      return true;
    },
  });
}
