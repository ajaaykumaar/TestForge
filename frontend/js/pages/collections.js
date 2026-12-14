// API collections: Postman collections run with Newman against the project URL or an environment ({{baseUrl}}).
// Generated collections are rebuilt from the project's API test cases before each run; uploaded ones run as they are.
import { $, api, html, icon, render, busy, empty, badge, fmtAgo, fmtDate, fmtMs, fmtNum, modal, toast, confirmDialog, onSocket, drawer } from '../lib.js';
import { state, pp, can } from '../state.js';

const STATUS = { passed: 'pass', failed: 'fail', error: 'fail', aborted: '', queued: '', running: 'running' };

export default async function collectionsPage(root, ctx) {
  ctx.fill();
  const edit = can('run');
  let cols = [], runs = [], sel = ctx.query.id;

  render(root, html`${ctx.head('API collections', 'Postman collections run with Newman. Generate one from your API test cases or upload your own; {{baseUrl}} points at the project URL or the chosen environment.',
    edit ? html`<button class="btn primary" data-new>${icon('add', 'sm')} New collection</button>` : '')}
    <div class="grow" data-body style="min-height:0;display:flex;flex-direction:column"></div>`);
  const body = $('[data-body]', root);

  const load = async () => {
    cols = await api(pp('/collections'));
    if (!cols.some((c) => c.id === sel)) sel = cols[0]?.id;
    runs = sel ? await api(pp(`/collections/runs?collectionId=${encodeURIComponent(sel)}&limit=30`)) : [];
    draw();
  };

  const draw = () => {
    if (!cols.length) { render(body, html`<section class="card grow">${empty('api', 'No collections yet', 'Generate a collection from the project\'s API test cases, or upload a Postman v2.1 collection.', edit ? html`<button class="btn primary" data-new>${icon('add', 'sm')} New collection</button>` : '')}</section>`); return; }
    const c = cols.find((x) => x.id === sel);
    const active = runs.find((r) => r.status === 'running' || r.status === 'queued');
    render(body, html`<div class="grid grow" style="grid-template-columns:minmax(260px,340px) 1fr;min-height:0;gap:12px">
      <section class="card" style="min-height:0;display:flex;flex-direction:column"><div class="card-head">${icon('api', 'sm')}<span class="h-sm grow">Collections</span>${badge(String(cols.length), 'info')}</div>
        <div class="list scroll grow">${cols.map((x) => html`<button type="button" class="list-item ${x.id === sel ? 'selected' : ''}" data-col="${x.id}" style="align-items:flex-start">${icon('api', 'sm')}
          <span class="grow col" style="gap:2px;min-width:0"><span class="label-lg truncate">${x.name}</span><span class="muted body-sm truncate">${x.source === 'generated' ? 'From API test cases' : 'Uploaded'} · ${x.requests} request${x.requests === 1 ? '' : 's'}</span>
          <span class="muted label-sm">${x.last ? `${x.last.verdict ?? x.last.status} · ${fmtAgo(x.last.createdAt)}` : 'Never run'}</span></span>${x.last ? badge(x.last.status, STATUS[x.last.status]) : badge('new', '')}</button>`)}</div></section>
      <section class="card" style="min-height:0;display:flex;flex-direction:column">
        <div class="card-head">${icon('api', 'sm')}<span class="grow col" style="gap:0;min-width:0"><span class="h-sm truncate">${c.name}</span><span class="muted label-sm truncate">${c.file} · ${c.source === 'generated' ? 'rebuilt from the API test cases before each run' : 'uploaded'}${Object.keys(c.variables).length ? ` · ${Object.keys(c.variables).length} variable(s)` : ''}</span></span>
          <button class="btn sm ghost" data-content>${icon('data_object', 'sm')} JSON</button>
          ${edit ? html`<button class="btn sm ghost" data-edit>${icon('edit', 'sm')} Edit</button><button class="btn sm ghost icon-only" data-del aria-label="Delete">${icon('delete', 'sm')}</button>
            ${active ? html`<button class="btn sm danger" data-abort="${active.id}">${icon('stop', 'sm')} Abort</button>` : html`<button class="btn sm primary" data-run>${icon('play_arrow', 'sm')} Run</button>`}` : ''}</div>
        <div class="card-body scroll grow col gap-md">
          ${runs.length ? html`<table class="table"><thead><tr><th>When</th><th>Result</th><th class="num">Requests</th><th class="num">Assertions</th><th class="num">Avg</th><th>Target</th><th>Trigger</th></tr></thead><tbody>
            ${runs.map((r) => html`<tr data-run-row="${r.id}" style="cursor:pointer"><td>${fmtDate(r.createdAt)}</td><td>${badge(r.status, STATUS[r.status])}</td>
              <td class="num">${r.stats ? fmtNum(r.stats.requests) : '—'}</td><td class="num ${r.stats?.failedAssertions ? 'err' : ''}">${r.stats ? `${r.stats.assertions - r.stats.failedAssertions}/${r.stats.assertions}` : '—'}</td>
              <td class="num">${r.stats ? `${r.stats.avgMs} ms` : '—'}</td><td class="mono-sm truncate" style="max-width:200px">${r.target}</td><td class="muted body-sm truncate" style="max-width:180px">${r.trigger} · ${r.actor}</td></tr>`)}</tbody></table>`
            : empty('play_circle', 'Not run yet', edit ? 'Run it to see each request and assertion.' : '')}
        </div></section></div>`);
  };

  await load();
  const off = onSocket((m) => {
    if (!root.isConnected) return off();
    if (m.channel === 'global' && m.event?.type === 'collection:run' && m.event.run?.projectId === state.project?.id) { clearTimeout(off.t); off.t = setTimeout(load, 300); }
  });

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button,[data-run-row]');
    if (!b) return;
    if (b.dataset.col) { sel = b.dataset.col; return load(); }
    if (b.dataset.runRow) return openRun(b.dataset.runRow, load);
    if ('new' in b.dataset) { const c = await collectionDialog(); if (c) { sel = c.id; toast('Collection added', 'success'); load(); } return; }
    const c = cols.find((x) => x.id === sel);
    if (!c) return;
    if ('run' in b.dataset) { if (await busy(b, () => api(pp(`/collections/${c.id}/run`), { method: 'POST', body: {} }))) load(); return; }
    if (b.dataset.abort) { await busy(b, () => api(pp(`/collections/runs/${b.dataset.abort}/abort`), { method: 'POST' })); return load(); }
    if ('edit' in b.dataset) { if (await collectionDialog(c)) { toast('Saved', 'success'); load(); } return; }
    if ('content' in b.dataset) return openContent(c, edit, load);
    if ('del' in b.dataset && await confirmDialog(`Delete ${c.name}?`, `${c.file} is removed from the project. Run history is kept.`, { confirmLabel: 'Delete' })) {
      await api(pp(`/collections/${c.id}`), { method: 'DELETE' }); sel = undefined; load();
    }
  });
}

const varsText = (v) => Object.entries(v ?? {}).map(([k, x]) => `${k}=${x}`).join('\n');
function parseVars(text) {
  const out = {};
  for (const line of String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) {
    const i = line.indexOf('=');
    if (i < 1) throw new Error(`Write variables as name=value: ${line}`);
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

async function collectionDialog(c) {
  const p = state.project;
  const envs = await api('/environments').catch(() => []);
  return modal({
    title: c ? `Edit ${c.name}` : 'New API collection', wide: true, submitLabel: c ? 'Save' : 'Add collection',
    subtitle: c ? c.file : `Saved under framework/projects/${p.id}/postman. Secrets are used by name: {{SHOP_API_KEY}} reads the secret SHOP_API_KEY.`,
    fields: [
      { name: 'name', label: 'Name', value: c?.name, placeholder: c ? '' : 'Defaults to the collection\'s own name' },
      { name: 'envId', label: 'Target ({{baseUrl}})', type: 'select', value: c?.envId ?? '', options: [['', `Project URL · ${p.baseUrl || 'not set'}`], ...envs.map((e) => [e.id, `${e.name} · ${e.baseURL}`])] },
      ...(c ? [] : [{ name: 'file', label: 'Postman collection (.json)', type: 'file', accept: '.json', full: true, hint: 'Leave empty to generate the collection from the project\'s API test cases.' }]),
      { name: 'variables', label: 'Variables (name=value, one per line; not for secrets)', type: 'textarea', rows: 3, mono: true, full: true, value: varsText(c?.variables) },
    ],
    onSubmit: async (v) => {
      const body = { envId: v.envId || '', variables: parseVars(v.variables), ...(v.name?.trim() ? { name: v.name.trim() } : {}) };
      if (c) return api(pp(`/collections/${c.id}`), { method: 'PUT', body });
      if (v.file) { if (v.file.size > 900_000) throw new Error('The file is larger than 900 KB.'); body.content = await v.file.text(); }
      return api(pp('/collections'), { method: 'POST', body });
    },
  });
}

async function openContent(c, edit, onSaved) {
  const r = await api(pp(`/collections/${c.id}/content`));
  const canEdit = edit && c.source === 'upload';
  const d = drawer({
    title: c.name, subtitle: `framework/projects/${c.projectId}/postman/${r.file}`, wide: true,
    body: html`<textarea class="textarea mono" data-code spellcheck="false" style="width:100%;height:100%;min-height:60vh;resize:none" ${canEdit ? '' : 'readonly'}>${r.content}</textarea>`,
    foot: canEdit ? html`<span class="muted body-sm grow">Postman Collection v2.0 / v2.1 JSON.</span><button class="btn primary" data-save>${icon('save', 'sm')} Save</button>` : html`<span class="muted body-sm">${c.source === 'generated' ? 'Generated from the API test cases: edit the cases instead.' : ''}</span>`,
  });
  $('[data-save]', d.el)?.addEventListener('click', async (e) => {
    if (await busy(e.currentTarget, () => api(pp(`/collections/${c.id}`), { method: 'PUT', body: { content: $('[data-code]', d.el).value } }), 'Saved')) { d.close(); onSaved(); }
  });
}

async function openRun(id, onChange) {
  let r = await api(pp(`/collections/runs/${id}`));
  const d = drawer({ title: `${r.name} · ${fmtDate(r.createdAt)}`, subtitle: `${r.id} · ${r.target}`, wide: true, body: '' });
  const draw = () => render(d.body, html`<div class="col gap-md">
    <div class="row gap-sm">${badge(r.status, STATUS[r.status])}<span class="label-lg grow">${r.verdict ?? 'Running…'}</span></div>
    <div class="muted body-sm">${r.trigger} · ${r.actor}${r.startedAt && r.finishedAt ? ` · took ${fmtMs(r.finishedAt - r.startedAt)}` : ''}</div>
    ${r.error ? html`<div class="callout error">${icon('error')}<div class="grow body-sm">${r.error}</div></div>` : ''}
    ${r.requests?.length ? html`<table class="table"><thead><tr><th>Request</th><th>Response</th><th class="num">Time</th><th>Assertions</th><th></th></tr></thead><tbody>
      ${r.requests.map((q, i) => html`<tr><td><div class="label-lg">${q.folder ? html`<span class="muted">${q.folder} / </span>` : ''}${q.name}</div><div class="mono-sm muted truncate" style="max-width:340px" title="${q.url}">${q.method} ${q.url}</div></td>
        <td>${q.code ? badge(String(q.code), q.code < 400 ? 'pass' : 'fail') : badge('no response', 'fail')}</td><td class="num" style="white-space:nowrap">${q.ms != null ? `${q.ms} ms` : '—'}</td>
        <td class="body-sm">${q.error ? html`<div class="err">${q.error}</div>` : ''}${q.assertions.map((a) => html`<div class="row gap-xs">${icon(a.ok ? 'check_circle' : 'cancel', `sm ${a.ok ? 'ok' : 'err'}`)}<span>${a.name}${a.error ? html`<span class="muted">: ${a.error}</span>` : ''}</span></div>`)}${!q.error && !q.assertions.length ? html`<span class="muted">none</span>` : ''}</td>
        <td>${q.failed ? (q.defectId ? html`<a class="btn sm ghost" href="#/defects?id=${q.defectId}">${q.defectId}</a>` : can('run') ? html`<button class="btn sm" data-file="${i}">${icon('bug_report', 'sm')} Log defect</button>` : '') : ''}</td></tr>`)}</tbody></table>` : ''}
    ${r.log?.length ? html`<details><summary class="label-md" style="cursor:pointer">Newman output (last ${r.log.length} lines)</summary><pre class="term" style="max-height:300px;overflow:auto;white-space:pre-wrap">${r.log.join('\n')}</pre></details>` : ''}
  </div>`);
  draw();
  d.body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-file]');
    if (!b) return;
    const res = await busy(b, () => api(pp(`/collections/runs/${r.id}/requests/${b.dataset.file}/defect`), { method: 'POST', body: {} }));
    if (res) { toast(res.existing ? `Already logged as ${res.defect.id}` : `Logged ${res.defect.id}`, 'success'); r = await api(pp(`/collections/runs/${id}`)); draw(); onChange(); }
  });
}
