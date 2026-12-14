// Releases & test cycles: a release groups cycles; a cycle has a scope of test cases, an owner and per-case
// assignees, results (from runs it started or attached, and manual entries), exit criteria and a sign-off
// that freezes the evidence.
import { $, $$, api, html, icon, render, on, busy, empty, fmtAgo, fmtDate, modal, toast, resultBar, badge, confirmDialog, onSocket, debounce, menu, drawer } from '../lib.js';
import { state, pp, can } from '../state.js';

const RESULTS = [['passed', 'Passed', 'check_circle', 'ok'], ['failed', 'Failed', 'cancel', 'err'], ['blocked', 'Blocked', 'block', 'warn'], ['skipped', 'Skipped', 'remove_circle', 'muted']];
const RES = Object.fromEntries(RESULTS.map(([v, l, ic, cls]) => [v, { l, ic, cls }]));
const day = (iso) => (iso ? iso.slice(0, 10) : '');

export default async function releases(root, ctx) {
  ctx.fill();
  let data = { releases: [], cycles: [] };
  let cases = []; let members = []; let envs = [];
  let cycle = null;
  let filter = '';
  let selected = ctx.query.cycle || localStorage.getItem(`tf-cycle-${state.project.id}`) || '';

  const load = async () => { data = await api(pp('/releases')); };
  const loadCycle = async () => {
    if (!selected || !data.cycles.some((c) => c.id === selected)) selected = data.cycles[0]?.id ?? '';
    cycle = selected ? await api(pp(`/cycles/${selected}`)).catch(() => null) : null;
    if (selected) localStorage.setItem(`tf-cycle-${state.project.id}`, selected);
  };
  [, { cases }, { members }, envs] = await Promise.all([load(), api(pp('/testcases')), api(pp('/members')).catch(() => ({ members: [] })), api('/environments').catch(() => [])]);
  await loadCycle();
  const byId = Object.fromEntries(cases.map((c) => [c.id, c]));
  const who = (id) => members.find((m) => m.id === id)?.name ?? (id ? 'former member' : '');

  render(root, html`<div data-head></div><div class="split grow" style="grid-template-columns:minmax(280px,340px) minmax(0,1fr)">
    <section class="card"><div class="card-head">${icon('rocket_launch', 'sm')}<span class="h-sm grow">Releases</span>${can('run') ? html`<button class="btn sm" data-new-release>${icon('add', 'sm')} Release</button>` : ''}</div><div class="card-body flush scroll grow" data-tree></div></section>
    <section class="card" data-detail style="min-width:0"></section></div>`);

  render($('[data-head]', root), ctx.head('Releases & test cycles', 'Plan what is tested for a release, track results against exit criteria, and sign it off with the evidence.'));

  const drawTree = () => {
    const box = $('[data-tree]', root);
    if (!data.releases.length) { render(box, empty('rocket_launch', 'No releases yet', 'Create a release, then add test cycles to it.', can('run') ? html`<button class="btn primary" data-new-release>${icon('add', 'sm')} New release</button>` : '')); return; }
    render(box, html`${data.releases.map((r) => {
      const cs = data.cycles.filter((c) => c.releaseId === r.id);
      return html`<div class="col" style="border-bottom:1px solid var(--outline-variant);padding:8px 0">
        <div class="row" style="padding:0 12px;gap:6px"><b class="label-lg grow truncate" title="${r.description}">${r.name}</b>${r.status === 'archived' ? badge('archived', 'muted') : ''}
          ${r.targetDate ? html`<span class="muted label-sm">${day(r.targetDate)}</span>` : ''}
          ${can('run') ? html`<button class="btn ghost icon-only sm" data-release-menu="${r.id}" aria-label="Release actions">${icon('more_vert', 'sm')}</button>` : ''}</div>
        <div class="list">${cs.map((c) => html`<button class="list-item ${c.id === selected ? 'selected' : ''}" data-cycle="${c.id}">
          ${icon(c.status === 'signed-off' ? 'verified' : c.evaluation.ready ? 'task_alt' : 'pending', `sm ${c.status === 'signed-off' ? 'ok' : c.evaluation.ready ? 'ok' : 'muted'}`)}
          <div class="col grow" style="gap:0;min-width:0"><span class="body-sm truncate">${c.name}</span>
            <span class="muted label-sm">${c.evaluation.counts.total} cases · ${c.evaluation.passRate == null ? 'not started' : `${c.evaluation.passRate}% pass`}${c.status === 'signed-off' ? ' · signed off' : ''}</span></div></button>`)}
          ${can('run') && r.status !== 'archived' ? html`<button class="list-item muted" data-new-cycle="${r.id}">${icon('add', 'sm')}<span class="body-sm">New test cycle</span></button>` : ''}</div></div>`;
    })}`);
  };

  const evalCard = (c) => {
    const e = c.evaluation;
    return html`<div class="card" style="box-shadow:none;flex:none"><div class="card-head">${icon('rule', 'sm')}<span class="h-sm grow">Exit criteria</span>${e.ready ? badge('met', 'ok') : badge('not met', 'warn')}
        ${can('run') && c.status !== 'signed-off' ? html`<button class="btn ghost sm" data-edit-exit>${icon('tune', 'sm')} Change</button>` : ''}</div>
      <div class="card-body flush"><table class="table"><thead><tr><th>Criterion</th><th>Required</th><th>Actual</th><th style="width:40px"></th></tr></thead><tbody>
        ${e.checks.map((k) => html`<tr><td>${k.label}</td><td class="mono-sm">${k.expected}</td><td class="mono-sm">${k.actual}</td><td>${icon(k.ok ? 'check_circle' : 'cancel', `sm ${k.ok ? 'ok' : 'err'}`)}</td></tr>`)}</tbody></table></div></div>`;
  };

  const drawDetail = () => {
    const box = $('[data-detail]', root);
    const c = cycle;
    if (!c) { render(box, html`<div class="card-body grow">${empty('event_available', data.releases.length ? 'No test cycle selected' : 'Start with a release', data.releases.length ? 'Pick a cycle on the left, or create one in a release.' : 'A release (e.g. 2.4.0) groups the test cycles that decide whether it ships.')}</div>`); return; }
    const rel = data.releases.find((r) => r.id === c.releaseId);
    const e = c.evaluation;
    const locked = c.status === 'signed-off';
    const env = envs.find((x) => x.id === c.envId);
    const rows = c.tcIds.map((id) => ({ id, tc: byId[id], r: c.results[id], a: c.assignees[id] }))
      .filter((x) => !filter || `${x.id} ${x.tc?.title ?? ''} ${who(x.a)} ${x.r?.status ?? 'untested'}`.toLowerCase().includes(filter));
    const last = c.signOffs[c.signOffs.length - 1];
    render(box, html`<div class="card-head" style="flex-wrap:wrap;gap:8px">${icon('event_available', 'sm')}
        <div class="col grow" style="gap:0;min-width:200px"><span class="h-sm truncate">${c.name}</span>
          <span class="muted body-sm">${rel?.name ?? ''}${env ? ` · ${env.name}` : ''}${c.startAt || c.endAt ? ` · ${day(c.startAt) || '…'} → ${day(c.endAt) || '…'}` : ''}${c.owner ? ` · owner ${who(c.owner)}` : ''}</span></div>
        ${locked ? badge('signed off', 'ok') : badge('open', 'info')}
        ${can('run') && !locked ? html`<button class="btn sm" data-edit-cycle>${icon('edit', 'sm')} Edit</button>
          <button class="btn sm" data-attach>${icon('link', 'sm')} Attach run</button>
          <button class="btn sm primary" data-run>${icon('play_arrow', 'sm')} Run automated</button>` : ''}
        ${can('admin') ? (locked ? html`<button class="btn sm" data-reopen>${icon('lock_open', 'sm')} Reopen</button>` : html`<button class="btn sm ${e.ready ? 'primary' : ''}" data-signoff>${icon('verified', 'sm')} Sign off</button>`) : ''}</div>
      <div class="card-body scroll grow col gap-md">
        ${c.description ? html`<p class="body-sm" style="margin:0;white-space:pre-wrap">${c.description}</p>` : ''}
        ${last && last.decision !== 'reopened' ? html`<div class="callout ${last.decision === 'approved' ? (last.waived ? 'warn' : 'ok') : 'error'}">${icon(last.decision === 'approved' ? 'verified' : 'gpp_bad')}<div class="col gap-xs grow">
          <b class="label-md">${last.decision === 'approved' ? (last.waived ? 'Signed off with a waiver' : 'Signed off') : 'Rejected'} by ${last.by} · ${fmtDate(last.at)}</b>${last.comment ? html`<span class="body-sm" style="white-space:pre-wrap">${last.comment}</span>` : ''}</div>
          ${last.evidence ? html`<button class="btn ghost sm" data-evidence="${c.signOffs.length - 1}">${icon('inventory', 'sm')} Evidence</button>` : ''}</div>` : ''}
        <div class="grid g2" style="align-items:start;flex:none">
          <div class="card" style="box-shadow:none;flex:none"><div class="card-head">${icon('donut_small', 'sm')}<span class="h-sm grow">Progress</span><span class="muted body-sm">${e.passRate == null ? '' : `${e.passRate}% pass rate`}</span></div>
            <div class="card-body col gap-sm">${resultBar({ passed: e.counts.passed, failed: e.counts.failed, flaky: e.counts.blocked, skipped: e.counts.skipped + e.counts.untested })}
              <dl class="kv"><dt>Passed</dt><dd>${e.counts.passed}</dd><dt>Failed</dt><dd>${e.counts.failed}</dd><dt>Blocked</dt><dd>${e.counts.blocked}</dd><dt>Skipped</dt><dd>${e.counts.skipped}</dd><dt>Not run</dt><dd>${e.counts.untested}</dd>
                <dt>Open defects</dt><dd>${e.openDefects.critical} critical · ${e.openDefects.major} major · ${e.openDefects.minor + e.openDefects.trivial} other</dd>
                <dt>Runs</dt><dd>${c.runIds.length ? c.runIds.slice(-5).map((id) => html`<a class="mono-sm" href="#/runs/${id}" style="margin-right:6px">${id}</a>`) : '—'}</dd></dl></div></div>
          ${evalCard(c)}</div>
        <div class="card" style="box-shadow:none;flex:none"><div class="card-head">${icon('checklist', 'sm')}<span class="h-sm grow">Test cases (${c.tcIds.length})</span>
            <input class="input" style="width:220px;height:32px" placeholder="Filter cases, people, results" data-filter value="${filter}" aria-label="Filter cases">
            ${can('run') && !locked ? html`<button class="btn ghost sm" data-assign>${icon('assignment_ind', 'sm')} Assign</button>` : ''}</div>
          <div class="card-body flush">${c.tcIds.length ? html`<table class="table"><thead><tr><th style="width:130px">Case</th><th>Title</th><th style="width:150px">Assignee</th><th style="width:130px">Result</th><th style="width:170px">Source</th>${can('run') && !locked ? html`<th style="width:150px">Set result</th>` : ''}</tr></thead><tbody>
            ${rows.map(({ id, tc, r, a }) => html`<tr><td class="mono-sm">${id}</td><td class="truncate" style="max-width:360px" title="${tc?.title ?? ''}">${tc?.title ?? html`<span class="muted">deleted case</span>`}${tc?.automation === 'automated' ? html` <span class="chip" title="Automated">${icon('smart_toy', 'sm')}</span>` : ''}</td>
              <td>${a ? who(a) : html`<span class="muted">—</span>`}</td>
              <td>${r ? html`<span class="row gap-xs">${icon(RES[r.status].ic, `sm ${RES[r.status].cls}`)}${RES[r.status].l}</span>` : html`<span class="muted">Not run</span>`}${r?.note ? html`<div class="muted label-sm truncate" title="${r.note}">${r.note}</div>` : ''}</td>
              <td class="muted label-sm">${r ? html`${r.source === 'run' ? html`<a class="mono-sm" href="#/runs/${r.runId}">${r.runId}</a>` : `manual · ${r.by}`}<div>${fmtAgo(r.at)}</div>` : ''}</td>
              ${can('run') && !locked ? html`<td><select class="select" style="height:30px" data-result="${id}" aria-label="Result for ${id}"><option value="">${r ? 'Clear result' : '—'}</option>${RESULTS.map(([v, l]) => html`<option value="${v}" ${r?.status === v && r.source === 'manual' ? 'selected' : ''}>${l}</option>`)}</select></td>` : ''}</tr>`)}
            </tbody></table>` : empty('playlist_add', 'No cases in scope', 'Edit the cycle to choose its test cases.')}</div></div>
        ${c.signOffs.length ? html`<div class="card" style="box-shadow:none;flex:none"><div class="card-head">${icon('history', 'sm')}<span class="h-sm">Sign-off history</span></div><div class="card-body flush"><table class="table"><tbody>
          ${c.signOffs.map((s, i) => html`<tr><td style="width:180px">${fmtDate(s.at)}</td><td style="width:200px">${s.decision === 'approved' ? (s.waived ? 'Approved (waiver)' : 'Approved') : s.decision === 'rejected' ? 'Rejected' : 'Reopened'}</td><td>${s.by}</td><td class="body-sm">${s.comment}</td><td class="actions">${s.evidence ? html`<button class="btn ghost sm" data-evidence="${i}">Evidence</button>` : ''}</td></tr>`).reverse()}
        </tbody></table></div></div>` : ''}
      </div>`);
  };

  const refresh = async () => { await load(); await loadCycle(); drawTree(); drawDetail(); };
  drawTree(); drawDetail();

  // ── Release actions ──
  const releaseForm = (r) => [
    { name: 'name', label: 'Name', required: true, value: r?.name, placeholder: '2.4.0' },
    { name: 'targetDate', label: 'Target date', type: 'date', value: day(r?.targetDate) },
    { name: 'description', label: 'Notes', type: 'textarea', rows: 3, value: r?.description },
  ];
  on(root, 'click', '[data-new-release]', async () => {
    const r = await modal({ title: 'New release', fields: releaseForm(), submitLabel: 'Create', onSubmit: (v) => api(pp('/releases'), { method: 'POST', body: v }) });
    if (r) { toast('Release created', 'ok'); await refresh(); }
  });
  on(root, 'click', '[data-release-menu]', async (_e, b) => {
    const r = data.releases.find((x) => x.id === b.dataset.releaseMenu);
    menu(b, [
      { label: 'Edit', icon: 'edit', onClick: async () => { if (await modal({ title: `Edit ${r.name}`, fields: releaseForm(r), onSubmit: (v) => api(pp(`/releases/${r.id}`), { method: 'PATCH', body: v }) })) refresh(); } },
      { label: r.status === 'archived' ? 'Unarchive' : 'Archive', icon: 'archive', onClick: async () => { await api(pp(`/releases/${r.id}`), { method: 'PATCH', body: { status: r.status === 'archived' ? 'active' : 'archived' } }); refresh(); } },
      ...(can('admin') ? [{ label: 'Delete', icon: 'delete', danger: true, onClick: async () => {
        if (!(await confirmDialog(`Delete ${r.name}?`, 'Its open test cycles are deleted too. Releases with signed-off cycles can only be archived.', { confirmLabel: 'Delete' }))) return;
        try { await api(pp(`/releases/${r.id}`), { method: 'DELETE' }); refresh(); } catch (err) { toast(err.message, 'error'); }
      } }] : []),
    ]);
  });

  // ── Cycle create / edit ──
  const cycleDialog = async (releaseId, c) => {
    const types = [...new Set(cases.map((x) => x.type))].sort();
    const scope = new Set(c?.tcIds ?? []);
    const body = html`<div class="field"><label>Scope</label>
      <div class="row wrap gap-sm" style="margin-bottom:6px"><input class="input" style="flex:1;min-width:160px" placeholder="Filter by id, title, feature" data-scope-filter aria-label="Filter test cases">
        <select class="select" style="width:150px" data-scope-type aria-label="Type"><option value="">All types</option>${types.map((t) => html`<option>${t}</option>`)}</select>
        <button type="button" class="btn sm" data-scope-all>Select shown</button><button type="button" class="btn ghost sm" data-scope-none>Clear shown</button></div>
      <div class="scroll" style="max-height:260px;border:1px solid var(--outline-variant);border-radius:8px" data-scope-list>${cases.map((x) => html`<label class="check" style="display:flex;padding:4px 8px" data-row="${x.id}" data-type="${x.type}" data-text="${`${x.id} ${x.title} ${x.feature}`.toLowerCase()}"><input type="checkbox" name="tcIds[]" value="${x.id}" ${scope.has(x.id) ? 'checked' : ''}> <span class="mono-sm" style="width:120px">${x.id}</span><span class="body-sm truncate">${x.title}</span><span class="muted label-sm" style="margin-left:auto">${x.type}${x.automation === 'automated' ? ' · auto' : ''}</span></label>`)}</div>
      <span class="hint" data-scope-count></span></div>`;
    return modal({
      title: c ? `Edit ${c.name}` : 'New test cycle', wide: true, body, submitLabel: c ? 'Save' : 'Create',
      fields: [
        { name: 'name', label: 'Name', required: true, value: c?.name, placeholder: 'Regression · RC1' },
        { name: 'envId', label: 'Environment', type: 'select', value: c?.envId ?? '', options: [['', 'Project URL'], ...envs.map((x) => [x.id, x.name])] },
        { name: 'owner', label: 'Owner', type: 'select', value: c?.owner ?? '', options: [['', 'Nobody'], ...members.map((m) => [m.id, m.name])] },
        { name: 'startAt', label: 'Starts', type: 'date', value: day(c?.startAt) },
        { name: 'endAt', label: 'Due', type: 'date', value: day(c?.endAt) },
        { name: 'description', label: 'Notes', type: 'textarea', rows: 2, value: c?.description, full: true },
      ],
      onMount: (form) => {
        const shown = () => $$('[data-row]', form).filter((r) => !r.hidden);
        const count = () => { $('[data-scope-count]', form).textContent = `${$$('[name="tcIds[]"]:checked', form).length} of ${cases.length} cases selected`; };
        const apply = () => {
          const q = $('[data-scope-filter]', form).value.toLowerCase(); const t = $('[data-scope-type]', form).value;
          for (const r of $$('[data-row]', form)) r.hidden = (q && !r.dataset.text.includes(q)) || (t && r.dataset.type !== t);
        };
        $('[data-scope-filter]', form).addEventListener('input', debounce(apply, 120));
        $('[data-scope-type]', form).addEventListener('change', apply);
        $('[data-scope-all]', form).addEventListener('click', () => { shown().forEach((r) => { $('input', r).checked = true; }); count(); });
        $('[data-scope-none]', form).addEventListener('click', () => { shown().forEach((r) => { $('input', r).checked = false; }); count(); });
        $('[data-scope-list]', form).addEventListener('change', count);
        count();
      },
      onSubmit: (v) => (c ? api(pp(`/cycles/${c.id}`), { method: 'PATCH', body: v }) : api(pp('/cycles'), { method: 'POST', body: { ...v, releaseId } })),
    });
  };
  on(root, 'click', '[data-new-cycle]', async (_e, b) => {
    const c = await cycleDialog(b.dataset.newCycle);
    if (c) { selected = c.id; toast('Test cycle created', 'ok'); await refresh(); }
  });
  on(root, 'click', '[data-edit-cycle]', async () => { if (await cycleDialog(cycle.releaseId, cycle)) refresh(); });
  on(root, 'click', '[data-cycle]', async (_e, b) => { selected = b.dataset.cycle; filter = ''; await loadCycle(); drawTree(); drawDetail(); });

  on(root, 'click', '[data-edit-exit]', async () => {
    const x = cycle.exit;
    const r = await modal({
      title: 'Exit criteria', subtitle: 'The cycle is ready to sign off when every criterion holds. -1 removes a defect limit.',
      fields: [
        { name: 'minPassRate', label: 'Minimum pass rate (%)', type: 'number', value: x.minPassRate, min: 0, hint: 'Passed ÷ executed (passed, failed, blocked)' },
        { name: 'maxOpenCritical', label: 'Open critical defects, at most', type: 'number', value: x.maxOpenCritical },
        { name: 'maxOpenMajor', label: 'Open major defects, at most', type: 'number', value: x.maxOpenMajor },
        { name: 'allExecuted', label: 'Every case has a result', type: 'switch', value: x.allExecuted },
        { name: 'noBlocked', label: 'No blocked cases', type: 'switch', value: x.noBlocked },
      ],
      onSubmit: (v) => api(pp(`/cycles/${cycle.id}`), { method: 'PATCH', body: { exit: v } }),
    });
    if (r) refresh();
  });

  on(root, 'click', '[data-assign]', async () => {
    const ids = cycle.tcIds;
    const r = await modal({
      title: 'Assign test cases', subtitle: 'Assignees get a notification with their cases.',
      fields: [
        { name: 'user', label: 'Assign to', type: 'select', required: true, options: [['', 'Pick someone'], ...members.map((m) => [m.id, m.name]), ['-', 'Unassign']] },
        { name: 'which', label: 'Which cases', type: 'select', value: 'unassigned', options: [['unassigned', 'All unassigned cases'], ['untested', 'All cases not run yet'], ['failed', 'All failed or blocked cases'], ['all', 'Every case'], ['list', 'These case ids…']] },
        { name: 'list', label: 'Case ids (for "These case ids")', placeholder: 'SHOP-TC-0001, SHOP-TC-0002' },
      ],
      onSubmit: (v) => {
        const pick = {
          unassigned: ids.filter((id) => !cycle.assignees[id]), untested: ids.filter((id) => !cycle.results[id]),
          failed: ids.filter((id) => ['failed', 'blocked'].includes(cycle.results[id]?.status)), all: ids,
          list: v.list.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter((s) => ids.includes(s)),
        }[v.which];
        if (!pick.length) throw new Error('No cases match');
        return api(pp(`/cycles/${cycle.id}`), { method: 'PATCH', body: v.user === '-' ? { unassign: pick } : { assignees: Object.fromEntries(pick.map((id) => [id, v.user])) } });
      },
    });
    if (r) { toast('Assignments saved', 'ok'); refresh(); }
  });

  on(root, 'change', '[data-result]', async (_e, sel) => {
    const tc = sel.dataset.result;
    let note = '';
    if (['failed', 'blocked'].includes(sel.value)) {
      const v = await modal({ title: `${RES[sel.value].l}: ${tc}`, fields: [{ name: 'note', label: 'What happened?', type: 'textarea', rows: 3 }, { name: 'defect', label: 'Defect key (optional)', placeholder: 'SHOP-BUG-0004' }], submitLabel: 'Save result' });
      if (!v) { drawDetail(); return; }
      note = v.note;
      cycle = await api(pp(`/cycles/${cycle.id}/results/${tc}`), { method: 'PUT', body: { status: sel.value, note, defect: v.defect } }).catch((err) => { toast(err.message, 'error'); return cycle; });
    } else {
      cycle = await api(pp(`/cycles/${cycle.id}/results/${tc}`), { method: 'PUT', body: { status: sel.value || null } }).catch((err) => { toast(err.message, 'error'); return cycle; });
    }
    await load(); drawTree(); drawDetail();
  });

  on(root, 'click', '[data-run]', async (_e, b) => {
    const auto = cycle.tcIds.filter((id) => byId[id]?.automation === 'automated');
    if (!auto.length) { toast('No automated test cases in this cycle', 'error'); return; }
    const mobile = !state.project.platforms.includes('web');
    if (mobile) { toast('Start mobile cycle runs from Execute, then attach the run here.', 'info'); return; }
    if (!(await confirmDialog(`Run ${auto.length} automated case${auto.length > 1 ? 's' : ''}?`, `They run on ${envs.find((x) => x.id === cycle.envId)?.name ?? 'the project URL'} in Chromium. Results land in this cycle when the run finishes.`, { confirmLabel: 'Run', danger: false }))) return;
    await busy(b, async () => { const r = await api(pp(`/cycles/${cycle.id}/run`), { method: 'POST', body: { browsers: ['chromium'] } }); toast(html`Run <a href="#/runs/${r.id}">${r.id}</a> started`, 'ok'); await refresh(); });
  });

  on(root, 'click', '[data-attach]', async () => {
    const list = await api(pp('/runs?limit=30')).catch(() => ({ runs: [] }));
    const done = (list.runs ?? list).filter((r) => !['queued', 'running'].includes(r.status));
    if (!done.length) { toast('No finished runs in this project', 'info'); return; }
    const r = await modal({
      title: 'Attach a run', subtitle: 'Results of cases in this cycle are taken from the run, unless a newer result is already recorded.',
      fields: [{ name: 'runId', label: 'Run', type: 'select', options: done.map((x) => [x.id, `${x.label} · ${x.status} · ${fmtAgo(x.createdAt)}`]) }],
      submitLabel: 'Attach', onSubmit: (v) => api(pp(`/cycles/${cycle.id}/attach-run`), { method: 'POST', body: v }),
    });
    if (r) { toast(`${r.applied} result${r.applied === 1 ? '' : 's'} taken from the run`, 'ok'); refresh(); }
  });

  on(root, 'click', '[data-signoff]', async () => {
    const e = cycle.evaluation;
    const unmet = e.checks.filter((k) => !k.ok);
    const r = await modal({
      title: `Sign off ${cycle.name}`,
      body: unmet.length ? html`<div class="callout warn">${icon('warning')}<div class="col gap-xs"><b class="label-md">Exit criteria not met</b>${unmet.map((k) => html`<span class="body-sm">${k.label}: ${k.actual} (required ${k.expected})</span>`)}</div></div>`
        : html`<div class="callout ok">${icon('task_alt')}<span class="body-sm">Every exit criterion is met. The results, criteria, runs and linked defects are saved with the decision.</span></div>`,
      fields: [
        { name: 'decision', label: 'Decision', type: 'select', value: unmet.length ? 'rejected' : 'approved', options: [['approved', 'Approve'], ['rejected', 'Reject']] },
        ...(unmet.length ? [{ name: 'waive', label: 'Approve anyway: I waive the unmet criteria', type: 'checkbox' }] : []),
        { name: 'comment', label: unmet.length ? 'Comment (required to reject or waive)' : 'Comment', type: 'textarea', rows: 3 },
      ],
      submitLabel: 'Record decision',
      onSubmit: (v) => api(pp(`/cycles/${cycle.id}/signoff`), { method: 'POST', body: v }),
    });
    if (r) { toast(r.status === 'signed-off' ? 'Cycle signed off' : 'Decision recorded', 'ok'); refresh(); }
  });
  on(root, 'click', '[data-reopen]', async () => {
    const r = await modal({ title: `Reopen ${cycle.name}?`, subtitle: 'The sign-off stays in the history; results can change again.', fields: [{ name: 'reason', label: 'Why?', type: 'textarea', rows: 2, required: true }], submitLabel: 'Reopen',
      onSubmit: (v) => api(pp(`/cycles/${cycle.id}/reopen`), { method: 'POST', body: v }) });
    if (r) refresh();
  });

  on(root, 'click', '[data-evidence]', async (_e, b) => {
    const s = cycle.signOffs[Number(b.dataset.evidence)];
    const ev = s.evidence;
    drawer({
      title: `Evidence · ${cycle.name}`, subtitle: `${s.decision}${s.waived ? ' with waiver' : ''} by ${s.by}, ${fmtDate(s.at)}`, wide: true,
      body: html`<div class="col gap-md">
        <dl class="kv"><dt>Pass rate</dt><dd>${ev.passRate ?? '—'}%</dd><dt>Results</dt><dd>${ev.counts.passed} passed · ${ev.counts.failed} failed · ${ev.counts.blocked} blocked · ${ev.counts.skipped} skipped · ${ev.counts.untested} not run</dd>
          <dt>Runs</dt><dd>${ev.runIds.length ? ev.runIds.map((id) => html`<a class="mono-sm" href="#/runs/${id}" style="margin-right:6px">${id}</a>`) : '—'}</dd>${s.comment ? html`<dt>Comment</dt><dd style="white-space:pre-wrap">${s.comment}</dd>` : ''}</dl>
        <table class="table"><thead><tr><th>Criterion</th><th>Required</th><th>Actual</th><th></th></tr></thead><tbody>${ev.checks.map((k) => html`<tr><td>${k.label}</td><td>${k.expected}</td><td>${k.actual}</td><td>${icon(k.ok ? 'check_circle' : 'cancel', `sm ${k.ok ? 'ok' : 'err'}`)}</td></tr>`)}</tbody></table>
        <b class="label-lg">Defects linked to the scope (${ev.defects.length})</b>
        ${ev.defects.length ? html`<table class="table"><tbody>${ev.defects.map((d) => html`<tr><td class="mono-sm">${d.key}</td><td>${d.title}</td><td>${badge(d.severity)}</td><td>${d.status}</td></tr>`)}</tbody></table>` : html`<span class="muted body-sm">None</span>`}
        <b class="label-lg">Results</b>
        <table class="table"><tbody>${Object.entries(ev.results).map(([id, r]) => html`<tr><td class="mono-sm">${id}</td><td>${RES[r.status]?.l ?? r.status}</td><td class="muted label-sm">${r.source === 'run' ? r.runId : `manual · ${r.by}`}</td><td class="muted label-sm">${fmtDate(r.at)}</td></tr>`)}</tbody></table></div>`,
    });
  });

  on(root, 'input', '[data-filter]', debounce((_e, inp) => { filter = inp.value.toLowerCase(); const pos = inp.selectionStart; drawDetail(); const n = $('[data-filter]', root); n.focus(); n.setSelectionRange(pos, pos); }, 200));

  let timer;
  const off = onSocket((m) => {
    if (m.channel !== 'global' || m.event?.type !== 'cycle:updated' || m.event.projectId !== state.project.id) return;
    clearTimeout(timer);
    timer = setTimeout(async () => { await load(); if (m.event.cycleId === selected) await loadCycle(); drawTree(); drawDetail(); }, 400);
  });
  return () => { clearTimeout(timer); off(); };
}
