// Manual execution: create a manual run (cases picked by type or the non-automated ones), then step through each case
// marking every step pass / fail / blocked. Results are saved on the case (lastManual) and roll up into the run.
import { $, $$, api, html, icon, render, on, busy, empty, fmtAgo, modal, toast, resultBar, badge, confirmDialog } from '../lib.js';
import { state, pp, can } from '../state.js';
import { TYPE_LABEL } from './project-wizard.js';
import { openDefectDialog } from '../components/defect-dialog.js';

const RES = [['pass', 'Pass', 'check_circle', 'ok'], ['fail', 'Fail', 'cancel', 'err'], ['blocked', 'Blocked', 'block', 'warn'], ['skipped', 'Skip', 'remove_circle', 'muted']];
const RES_ICON = Object.fromEntries(RES.map(([v, , ic, cls]) => [v, [ic, cls]]));

export default async function manual(root, ctx) {
  ctx.fill();
  const p = state.project;
  let { runs } = await api(pp('/manual-runs'));
  let current = null;
  let caseId = null;
  let stepRes = [];

  render(root, html`<div data-head></div><div class="split grow" style="grid-template-columns:minmax(300px,380px) minmax(0,1fr)">
      <section class="card"><div class="card-head" data-summary></div><div class="card-body flush scroll grow" data-cases></div></section>
      <section class="card" data-exec></section></div>`);

  const drawHead = () => render($('[data-head]', root), ctx.head('Manual execution', 'Execute test cases by hand, step by step. Results update each case and its traceability.', html`
    ${runs.length ? html`<select class="select" data-pick style="width:280px">${runs.map((r) => html`<option value="${r.id}" ${r.id === current?.id ? 'selected' : ''}>${r.name} · ${r.status === 'closed' ? 'closed' : `${r.counts.pending} pending`}</option>`)}</select>` : ''}
    ${current && can('run') ? html`<button class="btn" data-close>${icon(current.status === 'closed' ? 'lock_open' : 'lock', 'sm')} ${current.status === 'closed' ? 'Reopen' : 'Close run'}</button>` : ''}
    ${can('run') ? html`<button class="btn primary" data-new>${icon('add', 'sm')} New manual run</button>` : ''}`));

  const drawCases = () => {
    if (!current) {
      render($('[data-summary]', root), html`${icon('checklist', 'sm')}<span class="h-sm">No run selected</span>`);
      render($('[data-cases]', root), empty('checklist', 'No manual runs yet', 'Create a manual run to execute cases by hand.', can('run') ? html`<button class="btn primary" data-new>${icon('add', 'sm')} New manual run</button>` : ''));
      return;
    }
    const c = current.counts;
    render($('[data-summary]', root), html`<div class="col grow" style="gap:4px"><span class="row gap-sm"><span class="h-sm grow truncate">${current.name}</span>${badge(current.status)}</span>
      ${resultBar({ passed: c.pass, failed: c.fail, flaky: c.blocked, skipped: c.skipped })}<span class="muted body-sm">${c.pass} pass · ${c.fail} fail · ${c.blocked} blocked · ${c.pending} pending${current.environment ? ` · ${current.environment}` : ''}${current.build ? ` · build ${current.build}` : ''}</span></div>`);
    render($('[data-cases]', root), html`<div class="list">${current.cases.map((tc) => {
      const r = current.results[tc.id];
      const [ic, cls] = r ? RES_ICON[r.result] : ['radio_button_unchecked', 'muted'];
      return html`<button class="list-item ${tc.id === caseId ? 'selected' : ''}" data-case="${tc.id}">${icon(ic, `sm ${cls}`)}<div class="col grow" style="gap:0;min-width:0"><span class="body-sm truncate">${tc.title}</span>
        <span class="muted label-sm">${tc.id} · ${TYPE_LABEL[tc.type] ?? tc.type} · ${tc.priority}${r?.defect ? ` · ${r.defect}` : ''}</span></div></button>`;
    })}</div>`);
  };

  const steps = (tc) => (tc.steps?.length ? tc.steps : tc.gherkin.filter((l) => /^(Given|When|Then|And|But|\*)\s/.test(l.trim())).map((l) => ({ action: l.trim(), expected: '' })));

  const drawExec = () => {
    const box = $('[data-exec]', root);
    const tc = current?.cases.find((x) => x.id === caseId);
    if (!tc) { render(box, html`<div class="card-body grow">${empty('touch_app', 'Pick a case', 'Select a test case on the left to execute it.')}</div>`); return; }
    const prev = current.results[tc.id];
    const st = steps(tc);
    stepRes = st.map((_, i) => prev?.steps?.[i] ?? null);
    const locked = current.status === 'closed' || !can('run');
    render(box, html`<div class="card-head">${icon('science', 'sm')}<div class="col grow" style="gap:0"><span class="h-sm truncate">${tc.title}</span><span class="muted body-sm">${tc.id}${tc.storyKey ? ` · ${tc.storyKey}` : ''} · ${TYPE_LABEL[tc.type] ?? tc.type} · ${tc.priority}</span></div>
        ${prev ? html`<span class="muted body-sm">Last: ${prev.result} by ${prev.by} ${fmtAgo(prev.at)}</span>` : ''}</div>
      <div class="card-body scroll grow col gap-md">
        ${tc.description ? html`<p class="body-sm" style="margin:0">${tc.description}</p>` : ''}
        ${tc.preconditions ? html`<div class="callout">${icon('flag')}<div class="col gap-xs grow"><b class="label-md">Preconditions</b><span class="body-sm" style="white-space:pre-wrap">${tc.preconditions}</span></div></div>` : ''}
        <table class="table"><thead><tr><th style="width:32px">#</th><th>Action</th><th>Expected result</th><th style="width:176px">Result</th></tr></thead><tbody>
          ${st.map((s, i) => html`<tr><td class="mono-sm muted">${i + 1}</td><td class="body-sm" style="white-space:pre-wrap">${s.action}</td><td class="body-sm muted" style="white-space:pre-wrap">${s.expected || '–'}</td>
            <td><div class="seg" data-step="${i}">${RES.slice(0, 3).map(([v, l, ic]) => html`<button type="button" data-v="${v}" aria-pressed="${stepRes[i] === v}" title="${l}" ${locked ? 'disabled' : ''}>${icon(ic, 'sm')}</button>`)}</div></td></tr>`)}</tbody></table>
        <div class="grid g2"><div class="field"><label>Notes / actual result</label><textarea class="textarea" rows="3" data-notes ${locked ? 'disabled' : ''}>${prev?.notes ?? ''}</textarea></div>
          <div class="field"><label>Defect</label><input class="input" data-defect placeholder="e.g. ACME-142" value="${prev?.defect ?? ''}" ${locked ? 'disabled' : ''}><span class="hint">Link an existing bug, or <a href="#" data-log-bug>log a new one</a>.</span></div></div>
      </div>
      <div class="card-foot"><span class="grow"></span>${locked ? html`<span class="muted body-sm">${current.status === 'closed' ? 'This run is closed.' : 'Read-only access.'}</span>`
        : html`${RES.map(([v, l, ic]) => html`<button class="btn ${v === 'pass' ? 'primary' : v === 'fail' ? 'danger' : ''}" data-result="${v}">${icon(ic, 'sm')} ${l}</button>`)}`}</div>`);
    // A failed step suggests the overall result.
  };

  const select = async (id) => {
    current = id ? await api(pp(`/manual-runs/${id}`)) : null;
    caseId = current ? (current.cases.find((c) => !current.results[c.id]) ?? current.cases[0])?.id : null;
    drawHead(); drawCases(); drawExec();
  };
  await select(ctx.query.run || runs.find((r) => r.status === 'open')?.id || runs[0]?.id);

  on(root, 'change', '[data-pick]', (e) => select(e.target.value));
  on(root, 'click', '[data-case]', (_e, b) => { caseId = b.dataset.case; drawCases(); drawExec(); });
  on(root, 'click', '[data-step] button', (_e, b) => {
    const i = Number(b.closest('[data-step]').dataset.step);
    stepRes[i] = stepRes[i] === b.dataset.v ? null : b.dataset.v;
    $$('button', b.closest('[data-step]')).forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.v === stepRes[i])));
  });
  on(root, 'click', '[data-result]', (_e, b) => busy(b, async () => {
    const result = b.dataset.result;
    if (result === 'pass' && stepRes.some((s) => s === 'fail')) throw new Error('A step is marked failed. Mark the case as Fail, or correct the step result.');
    const filled = stepRes.map((s) => s ?? (result === 'pass' ? 'pass' : null));
    const r = await api(pp(`/manual-runs/${current.id}/results/${caseId}`), { method: 'PUT', body: { result, steps: filled, notes: $('[data-notes]', root).value, defect: $('[data-defect]', root).value.trim() || undefined } });
    Object.assign(current, { results: r.results, counts: r.counts });
    runs = runs.map((x) => (x.id === r.id ? { ...x, counts: r.counts } : x));
    const idx = current.cases.findIndex((c) => c.id === caseId);
    const ordered = [...current.cases.slice(idx + 1), ...current.cases.slice(0, idx)];
    const next = ordered.find((c) => !current.results[c.id]);
    const failedCase = result === 'fail' && !$('[data-defect]', root).value.trim() ? caseId : null;
    caseId = next?.id ?? current.cases[idx + 1]?.id ?? caseId;
    drawHead(); drawCases(); drawExec();
    if (failedCase && (await confirmDialog('Log a bug for this failure?', 'The report is prefilled with the case steps and your notes.', { confirmLabel: 'Log bug', danger: false }))) await logBug(failedCase, r.results[failedCase]?.notes);
    else if (!next) toast('All cases in this run have a result. Close the run when you are done.', 'success');
  }));
  const logBug = async (tcId, notes) => {
    const d = await openDefectDialog({ tcId, notes, manualRunId: current.id, environment: current.environment });
    if (d) await select(current.id).then(() => { caseId = tcId; drawCases(); drawExec(); });
  };
  on(root, 'click', '[data-log-bug]', (e) => { e.preventDefault(); logBug(caseId, $('[data-notes]', root).value); });
  on(root, 'click', '[data-close]', (_e, b) => busy(b, async () => {
    const reopen = current.status === 'closed';
    if (!reopen && current.counts.pending && !(await confirmDialog('Close with pending cases?', `${current.counts.pending} case(s) have no result yet.`, { confirmLabel: 'Close run', danger: false }))) return;
    await api(pp(`/manual-runs/${current.id}/close`), { method: 'POST', body: { reopen } });
    runs = (await api(pp('/manual-runs'))).runs;
    await select(current.id);
  }));
  on(root, 'click', '[data-new]', async () => {
    const { cases } = await api(pp('/testcases'));
    const types = [...new Set(cases.map((c) => c.type))];
    const manualCount = cases.filter((c) => c.automation !== 'automated').length;
    const r = await modal({
      title: 'New manual run', subtitle: `${cases.length} cases in ${p.name}`,
      fields: [
        { name: 'name', label: 'Name', value: `Manual run ${new Date().toISOString().slice(0, 10)}`, required: true },
        { name: 'scope', label: 'Cases', type: 'select', options: [['manual', `Manual (not automated) cases · ${manualCount}`], ['types', 'By type of testing'], ['all', `All active cases · ${cases.length}`]] },
        { name: 'types', label: 'Types (when "By type")', type: 'multi', options: types.map((t) => [t, TYPE_LABEL[t] ?? t]) },
        { name: 'environment', label: 'Environment', placeholder: 'e.g. Staging' },
        { name: 'build', label: 'Build / version', placeholder: 'e.g. 2.14.0' },
      ],
      submitLabel: 'Create',
      onSubmit: (v) => api(pp('/manual-runs'), { method: 'POST', body: {
        name: v.name, environment: v.environment, build: v.build,
        types: v.scope === 'types' ? v.types ?? [] : [],
        caseIds: v.scope === 'all' ? cases.filter((c) => !['rejected', 'obsolete'].includes(c.status)).map((c) => c.id) : [],
      } }),
    });
    if (!r) return;
    runs = (await api(pp('/manual-runs'))).runs;
    await select(r.id);
  });
}
