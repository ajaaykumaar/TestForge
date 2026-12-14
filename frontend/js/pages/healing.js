// Self-healing: failing Cucumber cases → classified failure → proposed step fix (rules from the page snapshot, or AI)
// → approve → case updated and re-run → verified. Probable product bugs are routed to Defects, never healed.
import { $, api, html, icon, render, on, busy, empty, fmtAgo, badge, toast, raw, esc } from '../lib.js';
import { pp, can, state } from '../state.js';
import { wfBase } from '../components/workflow.js';
import { openDefectDialog } from '../components/defect-dialog.js';

const CAT = { locator: ['Locator / label changed', 'ads_click'], timing: ['Timing', 'timer'], assertion: ['Assertion mismatch', 'rule'], environment: ['Environment', 'cloud_off'], unknown: ['Unclassified', 'help'] };
const VERDICT = { heal: ['Heal the test', 'pass'], 'product-bug': ['Probable product bug', 'fail'], environment: ['Environment problem', 'flaky'], unknown: ['Needs a person', ''] };
const STATUS = { proposed: 'running', applied: 'running', verified: 'pass', failed: 'fail', rejected: '', reverted: '', 'not-healable': 'flaky' };

export default async function healingPage(root, ctx) {
  ctx.fill();
  let data = await api(pp('/healing'));
  const providers = (await api('/ai/providers').catch(() => [])).filter((x) => x.ready);
  let sel = ctx.query.id ? { kind: 'proposal', id: ctx.query.id } : null;

  render(root, html`${ctx.head('Self-healing', 'Failing scenarios are classified and repaired from the page at the moment of failure. You approve every change; a rerun verifies it.',
      html`<span class="muted body-sm">${providers.length ? html`${icon('psychology', 'sm')} AI: ${providers.map((x) => x.name).join(', ')}` : html`${icon('rule', 'sm')} Rules only · <a href="#/settings/ai">connect AI</a> for deeper analysis`}</span>`)}
    <div class="row gap-md" data-kpis style="margin-bottom:12px"></div>
    <div class="split grow" style="grid-template-columns:minmax(320px,400px) minmax(0,1fr)">
      <section class="card"><div class="card-body flush scroll grow" data-list></div></section>
      <section class="card" data-detail></section>
    </div>`);

  const kpis = () => {
    const k = (l, v, c = '', sub = '') => html`<div class="card kpi grow"><span class="label">${l}</span><span class="value ${c}">${v}</span>${sub ? html`<span class="delta">${sub}</span>` : ''}</div>`;
    const ps = data.proposals;
    render($('[data-kpis]', root), html`${k('Failing cases', data.candidates.length, data.candidates.length ? 'err' : '', 'latest result failed')}${k('Awaiting approval', ps.filter((p) => p.status === 'proposed').length, '', 'proposed fixes')}
      ${k('Verified heals', ps.filter((p) => p.status === 'verified').length, 'ok', 'rerun passed')}${k('Probable product bugs', ps.filter((p) => p.verdict === 'product-bug').length, '', 'routed to Defects')}`);
  };

  const list = () => {
    const open = data.proposals.filter((p) => ['proposed', 'applied', 'failed'].includes(p.status));
    const done = data.proposals.filter((p) => !['proposed', 'applied', 'failed'].includes(p.status));
    const withProposal = new Set(open.map((p) => `${p.runId}:${p.testId}`));
    const cands = data.candidates.filter((c) => !withProposal.has(`${c.runId}:${c.testId}`));
    if (!sel) sel = open[0] ? { kind: 'proposal', id: open[0].id } : cands[0] ? { kind: 'candidate', id: `${cands[0].runId}:${cands[0].testId}` } : null;
    const head = (t, n) => html`<div class="label-md muted row" style="padding:12px 16px 6px"><span class="grow">${t}</span><span>${n}</span></div>`;
    const item = (kind, id, ic, cls, title, sub, right) => html`<button class="list-item ${sel?.kind === kind && sel.id === id ? 'selected' : ''}" data-sel="${kind}|${id}">${icon(ic, `sm ${cls}`)}<div class="col grow" style="gap:0;min-width:0"><span class="body-sm truncate">${title}</span><span class="muted label-sm truncate">${sub}</span></div>${right ?? ''}</button>`;
    render($('[data-list]', root), html`
      ${head('Needs analysis', cands.length)}${cands.length ? html`<div class="list">${cands.map((c) => item('candidate', `${c.runId}:${c.testId}`, CAT[c.category][1], 'err', c.title, `${c.tcId} · ${CAT[c.category][0]} · ${fmtAgo(c.at)}`))}</div>` : html`<div class="muted body-sm" style="padding:0 16px 8px">No failing cases.</div>`}
      ${head('In progress', open.length)}${open.length ? html`<div class="list">${open.map((p) => item('proposal', p.id, 'healing', 'info', p.title, `${p.tcId} · ${p.engine} · ${fmtAgo(p.createdAt)}`, badge(p.status, STATUS[p.status])))}</div>` : html`<div class="muted body-sm" style="padding:0 16px 8px">Nothing waiting.</div>`}
      ${done.length ? html`${head('History', done.length)}<div class="list">${done.slice(0, 50).map((p) => item('proposal', p.id, p.status === 'verified' ? 'check_circle' : 'history', p.status === 'verified' ? 'ok' : 'muted', p.title, `${p.tcId} · ${VERDICT[p.verdict][0]} · ${fmtAgo(p.updatedAt)}`, badge(p.status, STATUS[p.status])))}</div>` : ''}
      ${!cands.length && !open.length && !done.length ? empty('healing', 'Nothing to heal', 'Failed scenarios from Cucumber runs appear here.') : ''}`);
  };

  const detail = () => {
    const box = $('[data-detail]', root);
    if (!sel) { render(box, html`<div class="card-body grow">${empty('healing', 'Select a failing case')}</div>`); return; }
    if (sel.kind === 'candidate') {
      const [runId, testId] = sel.id.split(':');
      const c = data.candidates.find((x) => x.runId === runId && x.testId === testId);
      if (!c) { sel = null; return detail(); }
      render(box, html`<div class="card-head">${icon(CAT[c.category][1], 'sm')}<div class="col grow" style="gap:0"><span class="h-sm">${c.title}</span><span class="muted body-sm">${c.tcId} · ${c.project} · <a href="#/runs/${c.runId}?test=${encodeURIComponent(c.testId)}">${c.runId}</a></span></div>${badge(CAT[c.category][0], c.category === 'assertion' ? 'fail' : 'flaky')}</div>
        <div class="card-body scroll grow col gap-md"><pre class="term" style="margin:0">${c.error}</pre>
          <div class="callout">${icon('info')}<span class="grow body-sm">Analysis reads the failing step, the error and the accessibility snapshot of the page at the moment of failure, then proposes the smallest change to the step. ${c.category === 'assertion' ? 'Assertion mismatches are usually product bugs; analysis will say so rather than change the expectation.' : ''}</span></div></div>
        <div class="card-foot"><span class="grow"></span>${can('run') ? html`${providers.length ? html`<select class="select" data-provider style="width:200px"><option value="">Rules, then default AI</option>${providers.map((x) => html`<option value="${x.id}">${x.name}</option>`)}</select>` : ''}
          <button class="btn" data-bug="${c.runId}|${c.testId}">${icon('bug_report', 'sm')} Log bug</button><button class="btn primary" data-analyse="${c.runId}|${c.testId}">${icon('troubleshoot', 'sm')} Analyse</button>` : ''}</div>`);
      return;
    }
    const p = data.proposals.find((x) => x.id === sel.id);
    if (!p) { sel = null; return detail(); }
    const editable = p.status === 'proposed' && can('run');
    render(box, html`<div class="card-head">${icon('healing', 'sm')}<div class="col grow" style="gap:0"><span class="h-sm">${p.title}</span><span class="muted body-sm">${p.tcId} · from <a href="#/runs/${p.runId}?test=${encodeURIComponent(p.testId)}">${p.runId}</a> · ${p.engine} · confidence ${Math.round(p.confidence * 100)}%</span></div>${badge(p.status, STATUS[p.status])}</div>
      <div class="card-body scroll grow col gap-md">
        <div class="row gap-sm">${badge(CAT[p.category][0], 'info')}${badge(VERDICT[p.verdict][0], VERDICT[p.verdict][1])}</div>
        <p class="body-sm" style="margin:0">${p.rationale}</p>
        ${p.before ? html`<div class="col gap-xs"><span class="label-md muted">Change to step ${p.lineIndex + 1}</span>
          <div class="term" style="margin:0">${raw(`<span style="color:#fda4af">- ${esc(p.before.trim())}</span>${p.after ? `\n<span style="color:#86efac">+ ${esc(p.after.trim())}</span>` : ''}`)}</div>
          ${editable ? html`<div class="field"><label>Proposed step (edit if needed)</label><input class="input mono" data-after value="${p.after ?? ''}"></div>` : ''}</div>` : ''}
        <div class="col gap-xs"><span class="label-md muted">Error</span><pre class="term" style="margin:0;max-height:160px">${p.error}</pre></div>
        ${p.rerunId ? html`<div class="callout ${p.status === 'verified' ? 'success' : p.status === 'failed' ? 'error' : ''}">${icon(p.status === 'verified' ? 'check_circle' : p.status === 'failed' ? 'error' : 'progress_activity')}<span class="grow">${p.status === 'verified' ? 'Verification run passed. The fix is in the repository and goes out with the next pull request.' : p.status === 'failed' ? 'Verification run still fails. Revert, edit the step, or log a bug.' : 'Verification run in progress…'}</span><a class="btn sm" href="#/runs/${p.rerunId}">Open run</a></div>` : ''}
      </div>
      <div class="card-foot"><span class="grow"></span>${can('run') ? html`
        ${p.verdict === 'product-bug' || p.status === 'failed' ? html`<button class="btn" data-bug="${p.runId}|${p.testId}">${icon('bug_report', 'sm')} Log bug</button>` : ''}
        ${['applied', 'failed', 'verified'].includes(p.status) ? html`<button class="btn" data-revert="${p.id}">${icon('undo', 'sm')} Revert</button>` : ''}
        ${p.status === 'verified' ? html`<a class="btn primary" href="#${wfBase(state.project.platforms[0])}/pr">${icon('merge', 'sm')} Raise PR</a>` : ''}
        ${p.status === 'proposed' ? html`<button class="btn" data-reject="${p.id}">${icon('close', 'sm')} Reject</button><button class="btn primary" data-apply="${p.id}">${icon('check', 'sm')} Apply & verify</button>` : ''}` : ''}</div>`);
  };

  const reload = async () => { data = await api(pp('/healing')); kpis(); list(); detail(); };
  kpis(); list(); detail();

  on(root, 'click', '[data-sel]', (_e, b) => { const [kind, id] = b.dataset.sel.split('|'); sel = { kind, id }; list(); detail(); });
  on(root, 'click', '[data-analyse]', (_e, b) => busy(b, async () => {
    const [runId, testId] = b.dataset.analyse.split('|');
    const p = await api(pp('/healing/analyse'), { method: 'POST', body: { runId, testId, provider: $('[data-provider]', root)?.value || undefined } });
    sel = { kind: 'proposal', id: p.id };
    await reload();
  }));
  on(root, 'click', '[data-apply]', (_e, b) => busy(b, async () => {
    await api(pp(`/healing/${b.dataset.apply}/apply`), { method: 'POST', body: { after: $('[data-after]', root)?.value } });
    await reload();
    const poll = setInterval(async () => { if (!root.isConnected) return clearInterval(poll); const p = data.proposals.find((x) => x.id === sel?.id); if (p?.status !== 'applied') return clearInterval(poll); await reload(); }, 4000);
  }, 'Applied. Verification run started.'));
  on(root, 'click', '[data-reject]', (_e, b) => busy(b, async () => { await api(pp(`/healing/${b.dataset.reject}/reject`), { method: 'POST' }); await reload(); }));
  on(root, 'click', '[data-revert]', (_e, b) => busy(b, async () => { await api(pp(`/healing/${b.dataset.revert}/revert`), { method: 'POST' }); await reload(); }, 'Original step restored'));
  on(root, 'click', '[data-bug]', async (_e, b) => { const [runId, testId] = b.dataset.bug.split('|'); const d = await openDefectDialog({ runId, testId }); if (d) toast('Linked to Defects', 'success'); });
}
