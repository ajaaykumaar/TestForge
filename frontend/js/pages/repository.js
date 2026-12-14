// Test repository: every test case of the project. Filter, review (approve/reject), bulk-edit, export.
import { $, $$, api, html, icon, render, on, badge, fmtAgo, busy, menu, confirmDialog, modal, download, empty, debounce } from '../lib.js';
import { state, pp, can } from '../state.js';
import { openCaseEditor } from '../components/tc-editor.js';
import { TYPE_LABEL } from './project-wizard.js';

const PRIO_CLS = { Critical: 'fail', High: 'flaky', Medium: '', Low: '' };

export default async function repository(root, ctx) {
  ctx.fill();
  const f = { q: ctx.query.q ?? '', type: ctx.query.type ?? '', status: ctx.query.status ?? '', priority: '', feature: ctx.query.feature ?? '', story: ctx.query.story ?? '', automation: '' };
  const sel = new Set();
  let data = { cases: [], summary: {} };
  const p = state.project;

  render(root, html`${ctx.head('Test repository', 'Single source of truth for manual and automated test cases. Feature files are generated from here.',
    html`<div class="row">${can('run') ? html`<button class="btn" data-import>${icon('upload', 'sm')} Import .feature</button><button class="btn primary" data-new>${icon('add', 'sm')} New test case</button>` : ''}</div>`)}
    <div class="row wrap" style="margin-bottom:12px" data-chips></div>
    <div class="card grow"><div class="card-head" style="gap:8px;flex-wrap:wrap">
      <div class="input-icon" style="width:260px">${icon('search', 'sm')}<input class="input" placeholder="Search id, title, story, tag" data-f="q" value="${f.q}"></div>
      <select class="select" style="width:auto" data-f="type"><option value="">All types</option>${p.testTypes.map((t) => html`<option value="${t}" ${f.type === t ? 'selected' : ''}>${TYPE_LABEL[t] ?? t}</option>`)}</select>
      <select class="select" style="width:auto" data-f="status"><option value="">All statuses</option>${['draft', 'reviewed', 'approved', 'rejected', 'obsolete'].map((s) => html`<option value="${s}" ${f.status === s ? 'selected' : ''}>${s[0].toUpperCase() + s.slice(1)}</option>`)}</select>
      <select class="select" style="width:auto" data-f="priority"><option value="">All priorities</option>${['Critical', 'High', 'Medium', 'Low'].map((s) => html`<option>${s}</option>`)}</select>
      <select class="select" style="width:auto" data-f="automation"><option value="">Manual + automated</option><option value="automated">Automated</option><option value="manual">Manual</option></select>
      <select class="select" style="width:auto;max-width:200px" data-f="feature"><option value="">All features</option></select>
      <span class="spacer"></span><span class="muted label-md" data-count></span></div>
      <div class="row" data-bulk hidden style="padding:8px 16px;border-bottom:1px solid var(--outline-variant);background:var(--surface-high)">
        <b class="label-lg" data-selcount></b><span class="spacer"></span>
        <button class="btn sm" data-bulkact="approved">${icon('verified', 'sm ok')} Approve</button><button class="btn sm" data-bulkact="reviewed">${icon('rate_review', 'sm')} Mark reviewed</button>
        <button class="btn sm" data-bulkact="rejected">${icon('block', 'sm')} Reject</button><button class="btn sm" data-bulkmore>${icon('more_horiz', 'sm')} More</button></div>
      <div class="card-body flush table-wrap grow" data-table></div></div>`);

  const filtered = () => data.cases.filter((c) => {
    if (f.type && c.type !== f.type) return false;
    if (f.status && c.status !== f.status) return false;
    if (f.priority && c.priority !== f.priority) return false;
    if (f.automation && c.automation !== f.automation) return false;
    if (f.feature && c.feature !== f.feature) return false;
    if (f.story && c.storyKey !== f.story) return false;
    if (f.q) { const q = f.q.toLowerCase(); return [c.id, c.title, c.storyKey, c.feature, ...c.tags].some((x) => String(x ?? '').toLowerCase().includes(q)); }
    return true;
  });
  const drawTable = () => {
    const rows = filtered();
    $('[data-count]', root).textContent = `${rows.length} of ${data.cases.length}`;
    for (const id of [...sel]) if (!data.cases.some((c) => c.id === id)) sel.delete(id);
    const bulk = $('[data-bulk]', root);
    bulk.hidden = !sel.size || !can('run');
    $('[data-selcount]', root).textContent = `${sel.size} selected`;
    render($('[data-table]', root), rows.length ? html`<table class="table interactive"><thead><tr><th class="sel"><input type="checkbox" data-all aria-label="Select all" ${rows.length && rows.every((r) => sel.has(r.id)) ? 'checked' : ''}></th>
      <th>ID</th><th>Title</th><th>Type</th><th>Priority</th><th>Status</th><th>Automation</th><th>Story</th><th>Last result</th><th>Updated</th></tr></thead><tbody>
      ${rows.map((c) => html`<tr data-id="${c.id}" class="${sel.has(c.id) ? 'selected' : ''}"><td class="sel"><input type="checkbox" data-sel="${c.id}" ${sel.has(c.id) ? 'checked' : ''} aria-label="Select ${c.id}"></td>
        <td class="mono-sm" style="white-space:nowrap">${c.id}</td><td style="max-width:380px"><div class="truncate label-lg">${c.title}</div><div class="muted label-sm truncate">${c.feature}${c.tags.length ? ` · ${c.tags.map((t) => '#' + t).join(' ')}` : ''}</div></td>
        <td>${TYPE_LABEL[c.type] ?? c.type}</td><td>${badge(c.priority, PRIO_CLS[c.priority])}</td><td>${badge(c.status)}</td>
        <td>${c.automation === 'automated' ? html`<span class="row gap-xs">${icon('smart_toy', 'sm info')}Auto</span>` : html`<span class="row gap-xs muted">${icon('person', 'sm')}${c.automation === 'manual' ? 'Manual' : 'N/A'}</span>`}</td>
        <td class="mono-sm">${c.storyKey ?? '—'}</td><td>${c.lastRun ? badge(c.lastRun.status) : c.lastManual ? badge(c.lastManual.result) : html`<span class="muted">—</span>`}</td><td class="muted" style="white-space:nowrap">${fmtAgo(c.updatedAt)}</td></tr>`)}</tbody></table>`
      : data.cases.length ? empty('filter_alt_off', 'No test cases match the filters') : empty('inventory_2', 'No test cases yet', 'Generate them with AI from stories or documents, or write one yourself.',
        html`<div class="row"><a class="btn primary" href="#${p.platforms.includes('web') ? '/web' : `/mobile/${p.platforms[0]}`}/generate">${icon('auto_awesome', 'sm')} Generate test cases</a></div>`));
  };
  const drawChips = () => {
    const s = data.summary;
    const chip = (label, n, key, val) => html`<button class="chip" data-chip="${key}:${val}" style="cursor:pointer;${f[key] === val ? 'border-color:var(--primary)' : ''}">${label} <b class="num">${n ?? 0}</b></button>`;
    render($('[data-chips]', root), html`${chip('All', s.total, 'status', '')}${chip('Draft', s.byStatus?.draft, 'status', 'draft')}${chip('Reviewed', s.byStatus?.reviewed, 'status', 'reviewed')}${chip('Approved', s.byStatus?.approved, 'status', 'approved')}
      <span class="muted label-md" style="margin-left:8px">${s.automated ?? 0} automated · ${(s.total ?? 0) - (s.automated ?? 0)} manual · last run: ${Object.entries(s.lastRun ?? {}).map(([k, v]) => `${v} ${k}`).join(', ') || '—'}</span>`);
    const feats = [...new Set(data.cases.map((c) => c.feature))].sort();
    render($('[data-f=feature]', root), html`<option value="">All features</option>${feats.map((x) => html`<option ${x === f.feature ? 'selected' : ''}>${x}</option>`)}`);
  };
  const load = async () => { data = await api(pp('/testcases')); drawChips(); drawTable(); };
  await load();
  if (ctx.query.id) { const c = data.cases.find((x) => x.id === ctx.query.id); if (c) openCaseEditor(c, { onSaved: load }); }

  on(root, 'input', '[data-f=q]', debounce((e) => { f.q = e.target.value; drawTable(); }, 150));
  on(root, 'change', 'select[data-f]', (_e, el) => { f[el.dataset.f] = el.value; drawTable(); drawChips(); });
  on(root, 'click', '[data-chip]', (_e, el) => { const [k, v] = el.dataset.chip.split(':'); f[k] = v; $(`[data-f=${k}]`, root).value = v; drawChips(); drawTable(); });
  on(root, 'change', '[data-sel]', (_e, el) => { el.checked ? sel.add(el.dataset.sel) : sel.delete(el.dataset.sel); drawTable(); });
  on(root, 'change', '[data-all]', (_e, el) => { for (const c of filtered()) el.checked ? sel.add(c.id) : sel.delete(c.id); drawTable(); });
  on(root, 'click', 'tr[data-id]', (e, tr) => { if (e.target.closest('input')) return; openCaseEditor(data.cases.find((c) => c.id === tr.dataset.id), { onSaved: load }); });
  on(root, 'click', '[data-new]', () => openCaseEditor({ feature: f.feature || undefined, type: f.type || undefined }, { onSaved: load }));
  on(root, 'click', '[data-bulkact]', async (_e, b) => { if (await busy(b, () => api(pp('/testcases/bulk'), { method: 'POST', body: { ids: [...sel], patch: { status: b.dataset.bulkact } } }), (r) => `${r.updated} case(s) marked ${b.dataset.bulkact}`)) { sel.clear(); load(); } });
  on(root, 'click', '[data-bulkmore]', (_e, b) => menu(b, [
    { label: 'Assign to…', icon: 'person_add', onClick: async () => { const v = await modal({ title: `Assign ${sel.size} case(s)`, fields: [{ name: 'assignee', label: 'Assignee (name)', placeholder: 'Leave empty to unassign' }], submitLabel: 'Assign' }); if (v) { await api(pp('/testcases/bulk'), { method: 'POST', body: { ids: [...sel], patch: { assignee: v.assignee } } }); load(); } } },
    { label: 'Move to feature…', icon: 'drive_file_move', onClick: async () => { const v = await modal({ title: 'Move to feature', fields: [{ name: 'feature', label: 'Feature / module', required: true }], submitLabel: 'Move' }); if (v) { await api(pp('/testcases/bulk'), { method: 'POST', body: { ids: [...sel], patch: { feature: v.feature } } }); load(); } } },
    { label: 'Mark obsolete', icon: 'archive', onClick: async () => { await api(pp('/testcases/bulk'), { method: 'POST', body: { ids: [...sel], patch: { status: 'obsolete' } } }); load(); } },
    '-',
    { label: 'Export selection (Excel)', icon: 'table_view', onClick: () => download(pp(`/exports/cases?format=xlsx&ids=${[...sel].join(',')}`)) },
    { label: 'Export selection (feature files)', icon: 'description', onClick: () => download(pp(`/exports/cases?format=feature&ids=${[...sel].join(',')}`)) },
    '-',
    { label: 'Delete', icon: 'delete', danger: true, onClick: async () => { if (await confirmDialog(`Delete ${sel.size} test case(s)?`, 'They are removed from the repository and their scenarios from the feature files.', { confirmLabel: 'Delete' })) { await api(pp('/testcases/bulk'), { method: 'POST', body: { ids: [...sel], delete: true } }); sel.clear(); load(); } } },
  ]));
  on(root, 'click', '[data-import]', async () => {
    const r = await modal({ title: 'Import a .feature file', subtitle: 'Each scenario becomes a test case (status: reviewed). Tags like @smoke, @story-KEY-1 and @priority-high are recognised.', wide: true,
      fields: [{ name: 'file', label: 'Feature file', type: 'file', accept: '.feature,text/plain' }, { name: 'text', label: '…or paste Gherkin', type: 'textarea', rows: 10, mono: true }, { name: 'feature', label: 'Feature name override' }],
      submitLabel: 'Import', onSubmit: async (v) => api(pp('/testcases/import-feature'), { method: 'POST', body: { text: v.file ? await v.file.text() : v.text, feature: v.feature } }) });
    if (r) { (await import('../lib.js')).toast(`${r.created.length} test case(s) imported${r.errors.length ? `, ${r.errors.length} skipped` : ''}`, 'success'); load(); }
  });
}
