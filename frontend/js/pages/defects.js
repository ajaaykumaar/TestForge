// Defects: bugs from automation, manual execution and exploratory testing; file to Jira / GitHub, sync status,
// and close (verified fixed) or reopen after a retest. Detail opens in a drawer to keep the list in view.
import { $, $$, api, html, icon, render, on, busy, empty, fmtAgo, badge, drawer, modal, toast, confirmDialog } from '../lib.js';
import { pp, can } from '../state.js';
import { openDefectDialog, SEVERITY_OPTIONS } from '../components/defect-dialog.js';

const SEV = { critical: 'fail', major: 'fail', minor: 'flaky', trivial: '' };
const STATUS = { open: 'running', 'in-progress': 'running', resolved: 'info', closed: 'pass', reopened: 'fail' };
const SOURCE = { automation: ['Automation', 'smart_toy'], manual: ['Manual', 'touch_app'], exploratory: ['Exploratory', 'explore'], security: ['Security scan', 'shield'], api: ['API collection', 'api'], entry: ['Reported', 'edit_note'] };

export default async function defectsPage(root, ctx) {
  ctx.fill();
  let data = await api(pp('/defects'));
  const f = { status: ctx.query.status ?? 'active', severity: '', source: '', q: '' };

  render(root, html`${ctx.head('Defects', 'Every bug found while testing this project, linked to its test cases and tracker issue.', can('run') ? html`<button class="btn primary" data-new>${icon('add', 'sm')} Log bug</button>` : '')}
    <div class="row gap-md" data-kpis style="margin-bottom:12px"></div>
    <div class="row gap-md wrap" style="margin-bottom:12px">
      <div class="seg" data-f="status">${[['active', 'Active'], ['resolved', 'Resolved'], ['closed', 'Closed'], ['', 'All']].map(([v, l]) => html`<button type="button" data-v="${v}" aria-pressed="${f.status === v}">${l}</button>`)}</div>
      <select class="select" data-sel="severity" style="width:150px"><option value="">Any severity</option>${SEVERITY_OPTIONS.map(([v]) => html`<option value="${v}">${v}</option>`)}</select>
      <select class="select" data-sel="source" style="width:150px"><option value="">Any source</option>${Object.entries(SOURCE).map(([v, [l]]) => html`<option value="${v}">${l}</option>`)}</select>
      <div class="input-icon grow" style="max-width:320px">${icon('search', 'sm')}<input class="input" placeholder="Search title, id, case or issue key" data-q></div>
    </div>
    <section class="card grow"><div class="card-body flush scroll grow" data-table></div></section>`);

  const kpis = () => {
    const s = data.summary;
    const k = (l, v, c = '') => html`<div class="card kpi grow"><span class="label">${l}</span><span class="value ${c}">${v}</span></div>`;
    render($('[data-kpis]', root), html`${k('Open', s.open, s.open ? 'warn' : '')}${k('Critical open', s.critical, s.critical ? 'err' : '')}${k('Major open', s.bySeverity.major)}${k('Resolved, awaiting verification', s.byStatus.resolved, s.byStatus.resolved ? 'info' : '')}${k('Closed', s.byStatus.closed, 'ok')}`);
  };
  const rows = () => data.defects.filter((d) => (f.status === 'active' ? ['open', 'in-progress', 'reopened'].includes(d.status) : !f.status || d.status === f.status)
    && (!f.severity || d.severity === f.severity) && (!f.source || d.source.kind === f.source)
    && (!f.q || `${d.id} ${d.title} ${d.tcIds.join(' ')} ${d.tracker?.key ?? ''} ${d.storyKey ?? ''}`.toLowerCase().includes(f.q)));
  const table = () => {
    const rs = rows();
    render($('[data-table]', root), rs.length ? html`<table class="table interactive"><thead><tr><th>ID</th><th>Title</th><th>Severity</th><th>Status</th><th>Source</th><th>Cases</th><th>Tracker</th><th>Reported</th></tr></thead><tbody>
      ${rs.map((d) => html`<tr data-id="${d.id}"><td class="mono-sm">${d.id}</td><td class="truncate" style="max-width:380px">${d.title}</td><td>${badge(d.severity, SEV[d.severity])}</td><td>${badge(d.status, STATUS[d.status])}</td>
        <td><span class="row gap-xs">${icon(SOURCE[d.source.kind][1], 'sm muted')}${SOURCE[d.source.kind][0]}</span></td><td class="mono-sm">${d.tcIds.join(', ') || '–'}</td>
        <td>${d.tracker ? html`<a href="${d.tracker.url}" target="_blank" rel="noopener" data-stop>${d.tracker.key}</a><div class="muted label-sm">${d.tracker.status ?? ''}</div>` : html`<span class="muted">–</span>`}</td><td>${d.createdBy}<div class="muted label-sm">${fmtAgo(d.createdAt)}</div></td></tr>`)}</tbody></table>`
      : empty('bug_report', data.defects.length ? 'No defects match' : 'No defects yet', data.defects.length ? 'Change the filters.' : 'Log bugs from a failed run, a manual execution, or here.'));
  };
  const reload = async () => { data = await api(pp('/defects')); kpis(); table(); };
  kpis(); table();

  const open = (id) => {
    const d = data.defects.find((x) => x.id === id);
    if (!d) return;
    const ready = data.trackers.filter((t) => t.ready);
    const edit = can('run');
    const dr = drawer({
      title: `${d.id} · ${d.title}`, subtitle: `${SOURCE[d.source.kind][0]} · reported by ${d.createdBy} ${fmtAgo(d.createdAt)}`, wide: true,
      body: html`<div class="col gap-md">
        <div class="grid g3">
          <div class="field"><label>Severity</label><select class="select" data-dsev ${edit ? '' : 'disabled'}>${SEVERITY_OPTIONS.map(([v, l]) => html`<option value="${v}" ${v === d.severity ? 'selected' : ''}>${l}</option>`)}</select></div>
          <div class="field"><label>Status</label><select class="select" data-dstatus ${edit ? '' : 'disabled'}>${['open', 'in-progress', 'resolved', 'closed', 'reopened'].map((v) => html`<option value="${v}" ${v === d.status ? 'selected' : ''}>${v}</option>`)}</select></div>
          <div class="field"><label>Assignee</label><input class="input" data-dassignee value="${d.assignee ?? ''}" ${edit ? '' : 'disabled'}></div>
        </div>
        <div class="row gap-sm wrap">${d.tcIds.map((t) => html`<a class="chip mono-sm" href="#/repository?id=${t}">${t}</a>`)}${d.storyKey ? html`<span class="chip mono-sm">${d.storyKey}</span>` : ''}${d.source.runId ? html`<a class="chip" href="#/runs/${d.source.runId}${d.source.testId ? `?test=${encodeURIComponent(d.source.testId)}` : ''}">${icon('monitoring', 'sm')} ${d.source.runId}</a>` : ''}${d.environment ? html`<span class="chip">${d.environment}</span>` : ''}</div>
        ${d.tracker ? html`<div class="callout">${icon('link')}<span class="grow">Filed as <a href="${d.tracker.url}" target="_blank" rel="noopener">${d.tracker.key}</a>${d.tracker.status ? ` · ${d.tracker.status}` : ''}${d.tracker.syncedAt ? html` <span class="muted">(synced ${fmtAgo(d.tracker.syncedAt)})</span>` : ''}</span>${edit ? html`<button class="btn sm" data-dsync>${icon('sync', 'sm')} Sync</button>` : ''}</div>`
          : edit && ready.length ? html`<div class="callout">${icon('upload')}<span class="grow">Not in a tracker yet.</span>${ready.map((t) => html`<button class="btn sm" data-dfile="${t.id}">File in ${t.name}</button>`)}</div>` : ''}
        <pre class="term" style="margin:0;white-space:pre-wrap">${d.description || 'No description.'}</pre>
      </div>`,
      foot: edit ? html`<button class="btn danger" data-ddel>${icon('delete', 'sm')} Delete</button><span class="grow"></span>
        ${['resolved', 'open', 'in-progress', 'reopened'].includes(d.status) ? html`<button class="btn" data-dverify="reopen">${icon('replay', 'sm')} Still failing</button><button class="btn primary" data-dverify="close">${icon('task_alt', 'sm')} Verified fixed</button>` : ''}` : '',
      onMount: (el) => {
        const save = async (patch) => { try { await api(pp(`/defects/${d.id}`), { method: 'PATCH', body: patch }); await reload(); toast('Saved', 'success'); } catch (e) { toast(e.message, 'error'); } };
        el.querySelector('[data-dsev]')?.addEventListener('change', (e) => save({ severity: e.target.value }));
        el.querySelector('[data-dstatus]')?.addEventListener('change', (e) => save({ status: e.target.value }));
        el.querySelector('[data-dassignee]')?.addEventListener('change', (e) => save({ assignee: e.target.value }));
        el.querySelector('[data-dsync]')?.addEventListener('click', (e) => busy(e.currentTarget, async () => { await api(pp(`/defects/${d.id}/sync`), { method: 'POST' }); await reload(); dr.close?.(); open(id); }, 'Synced'));
        $$('[data-dfile]', el).forEach((b) => b.addEventListener('click', () => busy(b, async () => { await api(pp(`/defects/${d.id}/file`), { method: 'POST', body: { tracker: b.dataset.dfile } }); await reload(); dr.close?.(); open(id); }, 'Filed')));
        $$('[data-dverify]', el).forEach((b) => b.addEventListener('click', async () => {
          const v = await modal({ title: b.dataset.dverify === 'close' ? 'Close as verified fixed' : 'Reopen: still failing', subtitle: d.tracker ? `${d.tracker.key} is updated with your note.` : '', fields: [{ name: 'note', label: 'Note (build, environment, retest run)', type: 'textarea', rows: 4 }], submitLabel: b.dataset.dverify === 'close' ? 'Close' : 'Reopen' });
          if (!v) return;
          await busy(b, () => api(pp(`/defects/${d.id}/verify`), { method: 'POST', body: { verdict: b.dataset.dverify, note: v.note } }), b.dataset.dverify === 'close' ? 'Closed' : 'Reopened');
          await reload(); dr.close?.();
        }));
        el.querySelector('[data-ddel]')?.addEventListener('click', async () => { if (await confirmDialog(`Delete ${d.id}?`, 'The tracker issue, if any, is not touched.', { confirmLabel: 'Delete' })) { await api(pp(`/defects/${d.id}`), { method: 'DELETE' }); await reload(); dr.close?.(); } });
      },
    });
  };

  on(root, 'click', '[data-f=status] button', (_e, b) => { f.status = b.dataset.v; $$('[data-f=status] button', root).forEach((x) => x.setAttribute('aria-pressed', String(x === b))); table(); });
  on(root, 'change', '[data-sel]', (_e, el) => { f[el.dataset.sel] = el.value; table(); });
  on(root, 'input', '[data-q]', (e) => { f.q = e.target.value.toLowerCase(); table(); });
  on(root, 'click', 'tr[data-id]', (e, tr) => { if (e.target.closest('[data-stop]')) return; open(tr.dataset.id); });
  on(root, 'click', '[data-new]', async () => { if (await openDefectDialog()) reload(); });
  if (ctx.query.id) open(ctx.query.id);
}
