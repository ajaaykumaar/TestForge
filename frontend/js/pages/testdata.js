// Test data: named data sets with rows per environment. Scenarios load a row with
//   Given I use the test data "users"            (first row)
//   Given I use row 2 of the test data "users"
//   Given I use the test data "users" where "role" is "admin"
// and use its columns as <column> in later steps. Secret columns are encrypted and never shown again.
import { $, $$, api, html, icon, render, on, busy, empty, fmtAgo, modal, toast, confirmDialog } from '../lib.js';
import { pp, can } from '../state.js';

/** Minimal CSV: quotes, escaped quotes, commas and newlines inside quotes. */
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export default async function testdata(root, ctx) {
  ctx.fill();
  const edit = can('run');
  let [{ sets }, envs] = await Promise.all([api(pp('/testdata')), api('/environments').catch(() => [])]);
  let sel = sets[0]?.id ?? null;
  let draft = null; // working copy of the selected set
  let envTab = '*';
  let dirty = false;

  const pick = (id) => {
    sel = id;
    const s = sets.find((x) => x.id === id);
    draft = s ? structuredClone(s) : null;
    envTab = draft && !draft.variants['*'] && Object.keys(draft.variants)[0] ? Object.keys(draft.variants)[0] : '*';
    dirty = false;
  };
  pick(sel);

  render(root, html`<div data-head></div><div class="split grow" style="grid-template-columns:minmax(240px,300px) minmax(0,1fr)">
    <section class="card"><div class="card-head">${icon('dataset', 'sm')}<span class="h-sm grow">Data sets</span>${edit ? html`<button class="btn sm" data-new>${icon('add', 'sm')} New</button>` : ''}</div><div class="card-body flush scroll grow" data-list></div></section>
    <section class="card" data-editor style="min-width:0"></section></div>`);
  render($('[data-head]', root), ctx.head('Test data', html`Data sets per environment for Cucumber scenarios: <code>Given I use the test data "users"</code>, then <code>&lt;username&gt;</code> in later steps.`));

  const envName = (id) => (id === '*' ? 'Any environment' : envs.find((e) => e.id === id)?.name ?? id);

  const drawList = () => {
    render($('[data-list]', root), sets.length ? html`<div class="list">${sets.map((s) => html`<button class="list-item ${s.id === sel ? 'selected' : ''}" data-set="${s.id}">${icon('table', 'sm')}<div class="col grow" style="gap:0;min-width:0"><span class="body-sm mono-sm truncate">${s.name}</span><span class="muted label-sm">${s.columns.length} columns · ${s.rows} rows · ${Object.keys(s.variants).length} env</span></div></button>`)}</div>`
      : empty('dataset', 'No data sets', 'Create one for users, cards, products… with rows per environment.', edit ? html`<button class="btn primary" data-new>${icon('add', 'sm')} New data set</button>` : ''));
  };

  const drawEditor = () => {
    const box = $('[data-editor]', root);
    if (!draft) { render(box, html`<div class="card-body grow">${empty('table', 'Pick a data set')}</div>`); return; }
    const rows = draft.variants[envTab] ?? [];
    const tabs = ['*', ...envs.map((e) => e.id)];
    const secret = new Set(draft.secretColumns);
    render(box, html`<div class="card-head" style="flex-wrap:wrap;gap:8px">${icon('table', 'sm')}<div class="col grow" style="gap:0"><span class="h-sm mono-sm">${draft.name}</span><span class="muted body-sm">${draft.description || 'No description'} · updated by ${draft.updatedBy} ${fmtAgo(draft.updatedAt)}</span></div>
        ${dirty ? html`<span class="badge warn">UNSAVED</span>` : ''}
        ${edit ? html`<button class="btn sm" data-props>${icon('view_column', 'sm')} Columns & name</button><button class="btn sm" data-csv>${icon('upload', 'sm')} Paste CSV</button><button class="btn ghost sm" data-del>${icon('delete', 'sm')}</button><button class="btn sm primary" data-save ${dirty ? '' : 'disabled'}>${icon('save', 'sm')} Save</button>` : ''}</div>
      <div class="tabs" role="tablist" style="padding:0 12px">${tabs.map((t) => html`<button class="btn ghost" role="tab" aria-selected="${t === envTab}" data-env="${t}" style="border-radius:0;border-bottom:2px solid ${t === envTab ? 'var(--primary)' : 'transparent'}">${envName(t)} <span class="muted label-sm">${(draft.variants[t] ?? []).length}</span></button>`)}</div>
      <div class="card-body scroll grow col gap-sm">
        ${envTab !== '*' && !rows.length ? html`<div class="callout info">${icon('info')}<span class="body-sm">No rows for ${envName(envTab)}: runs there use the <b>Any environment</b> rows.</span></div>` : ''}
        <table class="table" style="table-layout:fixed"><thead><tr><th style="width:44px">#</th>${draft.columns.map((c) => html`<th>${c}${secret.has(c) ? html` ${icon('lock', 'sm muted')}` : ''}</th>`)}${edit ? html`<th style="width:44px"></th>` : ''}</tr></thead><tbody>
          ${rows.map((r, ri) => html`<tr><td class="muted mono-sm">${ri + 1}</td>${draft.columns.map((c, ci) => html`<td style="padding:2px 4px">${edit
            ? html`<input class="input mono" style="height:30px;width:100%" data-cell="${ri}:${ci}" value="${r[ci] ?? ''}" type="${secret.has(c) ? 'password' : 'text'}" autocomplete="off" aria-label="Row ${ri + 1} ${c}">`
            : html`<span class="mono-sm">${r[ci] ?? ''}</span>`}</td>`)}${edit ? html`<td><button class="btn ghost icon-only sm" data-delrow="${ri}" aria-label="Delete row ${ri + 1}">${icon('close', 'sm')}</button></td>` : ''}</tr>`)}
        </tbody></table>
        ${edit ? html`<div><button class="btn sm" data-addrow>${icon('add', 'sm')} Add row</button></div>` : ''}
        <div class="callout">${icon('code')}<div class="col gap-xs body-sm"><b class="label-md">Use it in a scenario</b>
          <code>Given I use the test data "${draft.name}"</code><code>Given I use row 2 of the test data "${draft.name}"</code><code>Given I use the test data "${draft.name}" where "${draft.columns[0]}" is "…"</code>
          <span class="muted">Then refer to ${draft.columns.slice(0, 3).map((c) => `<${c}>`).join(', ')} in later steps.</span></div></div>
      </div>`);
  };

  const refreshAll = () => { drawList(); drawEditor(); };
  refreshAll();

  const leave = async () => !dirty || confirmDialog('Discard changes?', 'Your unsaved edits to this data set are lost.', { confirmLabel: 'Discard' });

  on(root, 'click', '[data-set]', async (_e, b) => { if (b.dataset.set === sel || !(await leave())) return; pick(b.dataset.set); refreshAll(); });
  on(root, 'click', '[data-env]', (_e, b) => { envTab = b.dataset.env; drawEditor(); });
  on(root, 'input', '[data-cell]', (_e, inp) => {
    const [ri, ci] = inp.dataset.cell.split(':').map(Number);
    draft.variants[envTab][ri][ci] = inp.value;
    if (!dirty) { dirty = true; const s = $('[data-save]', root); if (s) s.disabled = false; }
  });
  on(root, 'click', '[data-addrow]', () => { (draft.variants[envTab] ??= []).push(draft.columns.map(() => '')); dirty = true; drawEditor(); $$('[data-cell]', root).at(-draft.columns.length)?.focus(); });
  on(root, 'click', '[data-delrow]', (_e, b) => { draft.variants[envTab].splice(Number(b.dataset.delrow), 1); if (!draft.variants[envTab].length) delete draft.variants[envTab]; dirty = true; drawEditor(); });

  const save = async (body) => {
    const s = await api(pp(`/testdata/${draft.id}`), { method: 'PUT', body });
    sets = sets.map((x) => (x.id === s.id ? s : x));
    pick(s.id); refreshAll();
    return s;
  };
  on(root, 'click', '[data-save]', (_e, b) => busy(b, () => save({ variants: draft.variants }), 'Data set saved'));

  const props = (s) => [
    { name: 'name', label: 'Name', required: true, value: s?.name, placeholder: 'users', hint: 'Used in steps: lower case, digits, - and _', mono: true },
    { name: 'columns', label: 'Columns', required: true, value: s?.columns.join(', '), placeholder: 'username, password, role', hint: 'Comma-separated. Renaming keeps values by position.', mono: true },
    { name: 'secretColumns', label: 'Secret columns', value: s?.secretColumns.join(', '), placeholder: 'password', hint: 'Encrypted at rest and never shown again', mono: true },
    { name: 'description', label: 'Description', value: s?.description },
  ];
  const split = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  on(root, 'click', '[data-new]', async () => {
    if (!(await leave())) return;
    const s = await modal({ title: 'New data set', fields: props(), submitLabel: 'Create',
      onSubmit: (v) => api(pp('/testdata'), { method: 'POST', body: { ...v, columns: split(v.columns), secretColumns: split(v.secretColumns), variants: { '*': [split(v.columns).map(() => '')] } } }) });
    if (!s) return;
    sets.push(s); pick(s.id); refreshAll(); toast('Data set created: add rows, then save', 'ok');
  });
  on(root, 'click', '[data-props]', async () => {
    if (dirty && !(await confirmDialog('Save rows first?', 'Changing columns saves the data set, including unsaved rows.', { confirmLabel: 'Continue', danger: false }))) return;
    const before = draft.columns;
    const r = await modal({ title: `Edit ${draft.name}`, fields: props(draft),
      onSubmit: (v) => {
        const cols = split(v.columns);
        // Keep values by position; new columns start empty.
        const variants = Object.fromEntries(Object.entries(draft.variants).map(([env, rows]) => [env, rows.map((row) => cols.map((_, i) => (i < before.length ? row[i] ?? '' : '')))]));
        return save({ name: v.name, description: v.description, columns: cols, secretColumns: split(v.secretColumns), variants });
      } });
    if (r) toast('Data set saved', 'ok');
  });
  on(root, 'click', '[data-csv]', async () => {
    const r = await modal({
      title: `Paste CSV into ${envName(envTab)}`, subtitle: `First line: column names (${draft.columns.join(', ')}). Rows replace the ${envName(envTab)} rows; save afterwards.`,
      fields: [{ name: 'csv', label: 'CSV or tab-separated', type: 'textarea', rows: 10, mono: true, required: true }],
      submitLabel: 'Replace rows',
      onSubmit: (v) => {
        const rows = parseCsv(v.csv);
        if (rows.length < 2) throw new Error('Give a header line and at least one row');
        const head = rows[0].map((h) => h.trim());
        const idx = draft.columns.map((c) => head.indexOf(c));
        const missing = draft.columns.filter((_, i) => idx[i] < 0);
        if (missing.length === draft.columns.length) throw new Error(`The header has none of the columns ${draft.columns.join(', ')}`);
        return { rows: rows.slice(1).map((row) => idx.map((j) => (j < 0 ? '' : row[j] ?? ''))), missing };
      },
    });
    if (!r) return;
    draft.variants[envTab] = r.rows; dirty = true; drawEditor();
    toast(`${r.rows.length} rows ready${r.missing.length ? ` (no ${r.missing.join(', ')} in the CSV)` : ''}: save to keep them`, 'ok');
  });
  on(root, 'click', '[data-del]', async () => {
    if (!(await confirmDialog(`Delete ${draft.name}?`, 'Scenarios that use it will fail with "Unknown test data set".', { confirmLabel: 'Delete' }))) return;
    await api(pp(`/testdata/${draft.id}`), { method: 'DELETE' });
    sets = sets.filter((x) => x.id !== draft.id); pick(sets[0]?.id ?? null); refreshAll();
  });
}
