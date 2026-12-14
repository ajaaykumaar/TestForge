// Run detail: live progress, per-test steps / errors / attachments / logs, trace viewer, retest, abort.
import { $, $$, api, html, icon, render, on, busy, empty, fmtAgo, fmtMs, runBadge, resultBar, badge, onSocket, subscribeRun, raw, esc, confirmDialog, debounce } from '../lib.js';
import { can, pp } from '../state.js';
import { openDefectDialog } from '../components/defect-dialog.js';

const OUTCOME = (t) => (t.state !== 'done' ? (t.state === 'queued' ? 'queued' : 'running') : t.outcome === 'flaky' ? 'flaky' : t.status === 'skipped' || t.outcome === 'skipped' ? 'skipped' : t.status === 'passed' ? 'passed' : 'failed');
const ICON = { passed: ['check_circle', 'ok'], failed: ['cancel', 'err'], flaky: ['change_circle', 'warn'], skipped: ['remove_circle', 'muted'], running: ['progress_activity', 'info'], queued: ['schedule', 'muted'] };
const tcOf = (t) => t.tags.map((g) => /^@?([A-Z][A-Z0-9]*-TC-\d+)$/i.exec(g)?.[1]).find(Boolean);

export default async function runPage(root, ctx) {
  ctx.fill();
  const id = ctx.params.id;
  let run = await api(`/runs/${encodeURIComponent(id)}`);
  let selected = ctx.query.test || null;
  let filter = 'all';
  let tab = 'test';
  let frame = null;

  const active = () => ['queued', 'running'].includes(run.status);

  render(root, html`<div data-head></div><div class="row gap-md wrap" data-kpis style="margin-bottom:12px"></div>
    <div class="split grow" style="grid-template-columns:minmax(300px,400px) minmax(0,1fr)">
      <section class="card"><div class="card-head"><div class="seg" data-filter>${[['all', 'All'], ['failed', 'Failed'], ['flaky', 'Flaky'], ['passed', 'Passed']].map(([v, l]) => html`<button type="button" data-v="${v}" aria-pressed="${v === filter}">${l}</button>`)}</div><span class="grow"></span><span class="muted label-md" data-n></span></div>
        <div class="card-body flush scroll grow" data-tests></div></section>
      <section class="card"><div class="tabs" role="tablist" style="padding:0 8px">${[['test', 'Test details', 'science'], ['log', 'Runner log', 'terminal']].map(([v, l, ic]) => html`<button role="tab" data-tab="${v}" aria-selected="${v === tab}">${icon(ic, 'sm')}${l}</button>`)}</div>
        <div class="card-body scroll grow" data-detail></div></section>
    </div>`);

  const drawHead = () => render($('[data-head]', root), ctx.head(run.label, html`<span class="mono-sm">${run.id}</span> · ${run.trigger} · ${run.request.actor ?? 'local'} · ${fmtAgo(run.createdAt)}`, html`
    ${active() && can('run') ? html`<button class="btn danger" data-abort>${icon('stop', 'sm')} Abort</button>` : ''}
    ${!active() && (run.counts.failed > 0) && can('run') ? html`<button class="btn" data-retest>${icon('replay', 'sm')} Retest failed</button>` : ''}
    ${run.reportUrl ? html`<a class="btn" href="${run.reportUrl}" target="_blank" rel="noopener">${icon('summarize', 'sm')} HTML report</a>` : ''}
    <a class="btn ghost" href="#/runs">${icon('arrow_back', 'sm')} Runs</a>`));

  const drawKpis = () => {
    const c = run.counts;
    const k = (label, value, cls = '') => html`<div class="card kpi" style="min-width:110px"><span class="label">${label}</span><span class="value ${cls}">${value}</span></div>`;
    render($('[data-kpis]', root), html`<div class="card kpi grow" style="min-width:260px"><span class="label">Status</span><span class="row gap-sm">${runBadge(run)}<span class="muted body-sm">${run.total ? `${c.passed + c.failed + c.flaky + c.skipped} / ${run.total}` : active() ? 'Preparing…' : ''}</span></span><div style="margin-top:6px">${resultBar(c)}</div></div>
      ${k('Passed', c.passed, 'ok')}${k('Failed', c.failed, c.failed ? 'err' : '')}${k('Flaky', c.flaky, c.flaky ? 'warn' : '')}${k('Skipped', c.skipped)}${k('Duration', fmtMs(run.durationMs ?? (run.startedAt ? Date.now() - run.startedAt : 0)))}
      <div class="card kpi grow" style="min-width:200px"><span class="label">Target</span><span class="body-sm truncate">${run.env.name} · ${run.env.baseURL}</span><span class="delta truncate">${run.projects.join(', ')} · ${run.workers} worker(s)</span></div>
      ${run.error ? html`<div class="callout error" style="flex-basis:100%">${icon('error')}<span class="grow">${run.error}</span></div>` : ''}`);
  };

  const tests = () => Object.values(run.tests).sort((a, b) => (a.file + a.line).localeCompare(b.file + b.line));
  const drawTests = () => {
    const all = tests();
    const rows = all.filter((t) => filter === 'all' || OUTCOME(t) === filter);
    $('[data-n]', root).textContent = `${rows.length} test${rows.length === 1 ? '' : 's'}`;
    if (!selected) selected = (all.find((t) => OUTCOME(t) === 'failed') ?? all[0])?.id ?? null;
    let lastGroup = '';
    render($('[data-tests]', root), rows.length ? html`<div class="list">${rows.map((t) => {
      const o = OUTCOME(t);
      const group = t.titlePath.length >= 2 ? t.titlePath[t.titlePath.length - 2] : t.file.replace(/^.*[\\/]/, '');
      const head = group !== lastGroup ? ((lastGroup = group), html`<div class="label-md muted" style="padding:10px 16px 4px">${group}</div>`) : '';
      return html`${head}<button class="list-item ${t.id === selected ? 'selected' : ''}" data-test="${t.id}">${icon(ICON[o][0], `sm ${ICON[o][1]}`)}
        <div class="col grow" style="gap:0;min-width:0"><span class="body-sm truncate">${t.title}</span><span class="muted label-sm truncate">${[tcOf(t), t.project, t.duration ? fmtMs(t.duration) : '', t.attempts.length > 1 ? `${t.attempts.length - 1} retr${t.attempts.length > 2 ? 'ies' : 'y'}` : ''].filter(Boolean).join(' · ')}</span></div></button>`;
    })}</div>` : empty('science', active() ? 'Waiting for tests…' : 'No tests', active() ? 'Specs are being generated and discovered.' : 'Nothing matched this filter.'));
  };

  const attachmentView = (a) => {
    if (!a.url) return '';
    if (a.contentType?.startsWith('image/')) return html`<a href="${a.url}" target="_blank" rel="noopener" title="${a.name}"><img src="${a.url}" alt="${a.name}" style="max-width:100%;max-height:260px;border:1px solid var(--outline-variant);border-radius:var(--r)"></a>`;
    if (a.contentType?.startsWith('video/')) return html`<video src="${a.url}" controls style="max-width:100%;max-height:260px;border-radius:var(--r)"></video>`;
    if (a.name === 'trace') return html`<a class="btn sm" href="/trace-viewer/index.html?trace=${encodeURIComponent(location.origin + a.url)}" target="_blank" rel="noopener">${icon('timeline', 'sm')} Open trace</a>`;
    return html`<a class="btn sm ghost" href="${a.url}" target="_blank" rel="noopener">${icon('attach_file', 'sm')} ${a.name}</a>`;
  };

  const stepTree = (steps) => {
    const kids = new Map();
    for (const s of steps.filter((s) => ['test.step', 'pw:api', 'expect'].includes(s.category) || s.category?.startsWith('test.step'))) kids.set(s.parentId ?? '', [...(kids.get(s.parentId ?? '') ?? []), s]);
    const walk = (pid, depth) => (kids.get(pid) ?? []).map((s) => html`<div class="row gap-xs" style="padding:3px 0 3px ${depth * 16}px">${icon(s.error ? 'cancel' : s.duration === undefined ? 'progress_activity' : 'check', `sm ${s.error ? 'err' : 'muted'}`)}<span class="body-sm grow ${depth ? 'muted' : ''}">${s.title}</span><span class="mono-sm muted">${s.duration !== undefined ? fmtMs(s.duration) : ''}</span></div>${depth < 2 ? walk(s.id, depth + 1) : ''}`);
    return walk('', 0);
  };

  const drawDetail = () => {
    const box = $('[data-detail]', root);
    $$('[data-tab]', root).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    if (tab === 'log') { render(box, html`<pre class="term" style="margin:0;min-height:100%">${run.log.join('\n') || 'No output yet.'}</pre>`); return; }
    const t = selected && run.tests[selected];
    if (!t) { render(box, empty('science', 'Select a test')); return; }
    const o = OUTCOME(t);
    const at = t.attempts[t.attempts.length - 1];
    const tc = tcOf(t);
    const evidence = (at?.attachments ?? []).filter((a) => a.url);
    const logs = (at?.logs ?? []).filter((l) => l.kind === 'console' || l.kind === 'pageerror' || (l.kind === 'network' && (l.failure || (l.status ?? 0) >= 400)));
    render(box, html`<div class="row top gap-sm" style="margin-bottom:12px">${icon(ICON[o][0], ICON[o][1])}<div class="col grow" style="gap:2px"><span class="h-sm">${t.title}</span>
        <span class="muted body-sm">${t.titlePath.slice(0, -1).join(' › ')} · ${t.project}${t.duration ? ` · ${fmtMs(t.duration)}` : ''}</span>
        <span class="row wrap gap-xs" style="margin-top:4px">${t.tags.map((g) => html`<span class="chip mono-sm">${g}</span>`)}</span></div>
        ${tc ? html`<a class="btn sm" href="#/repository?id=${tc}">${icon('inventory_2', 'sm')} ${tc}</a>` : ''}${badge(o)}</div>
      ${o === 'failed' && can('run') ? html`<div class="row gap-sm" style="margin-bottom:12px">${run.request.bdd && tc ? html`<button class="btn sm" data-heal>${icon('healing', 'sm')} Heal</button>` : ''}<button class="btn sm" data-bug>${icon('bug_report', 'sm')} Log bug</button></div>` : ''}
      ${o === 'running' && frame?.testId === t.id ? html`<img src="data:image/jpeg;base64,${frame.data}" alt="Live browser view" style="max-width:100%;max-height:320px;border:1px solid var(--outline-variant);border-radius:var(--r);margin-bottom:12px">` : ''}
      ${at?.errors.length ? html`<div class="label-md muted" style="margin:8px 0 4px">Error</div>${at.errors.map((e) => html`<pre class="term" style="margin:0 0 8px;max-height:240px">${e.message}${e.snippet ? '\n\n' + e.snippet : ''}</pre>`)}` : ''}
      ${t.attempts.length > 1 ? html`<div class="muted body-sm" style="margin-bottom:8px">${icon('replay', 'sm')} ${t.attempts.length} attempts: ${t.attempts.map((a) => a.status ?? '…').join(' → ')}</div>` : ''}
      <div class="label-md muted" style="margin:12px 0 4px">Steps</div>${at?.steps.length ? stepTree(at.steps) : html`<div class="muted body-sm">No steps recorded.</div>`}
      ${evidence.length ? html`<div class="label-md muted" style="margin:16px 0 6px">Evidence</div><div class="row wrap gap-sm top">${evidence.map(attachmentView)}</div>` : ''}
      ${logs.length ? html`<div class="label-md muted" style="margin:16px 0 6px">Console & network problems (${logs.length})</div><div class="term" style="max-height:200px">${raw(logs.slice(0, 200).map((l) => esc(l.kind === 'network' ? `${l.method} ${l.url} → ${l.status ?? l.failure}` : `[${l.level ?? l.kind}] ${l.text}`)).join('\n'))}</div>` : ''}`);
  };

  const drawAll = () => { drawHead(); drawKpis(); drawTests(); drawDetail(); };
  drawAll();

  on(root, 'click', '[data-test]', (_e, b) => { selected = b.dataset.test; tab = 'test'; drawTests(); drawDetail(); });
  on(root, 'click', '[data-filter] button', (_e, b) => { filter = b.dataset.v; $$('[data-filter] button', root).forEach((x) => x.setAttribute('aria-pressed', String(x === b))); drawTests(); });
  on(root, 'click', '[data-tab]', (_e, b) => { tab = b.dataset.tab; drawDetail(); });
  on(root, 'click', '[data-bug]', () => openDefectDialog({ runId: id, testId: selected }));
  on(root, 'click', '[data-heal]', (_e, b) => busy(b, async () => { const h = await api(pp('/healing/analyse'), { method: 'POST', body: { runId: id, testId: selected } }); ctx.navigate(`/healing?id=${h.id}`); }));
  on(root, 'click', '[data-abort]', async (_e, b) => { if (await confirmDialog('Abort this run?', 'Running tests stop immediately.', { confirmLabel: 'Abort' })) busy(b, () => api(`/runs/${id}/abort`, { method: 'POST' }), 'Abort requested'); });
  on(root, 'click', '[data-retest]', (_e, b) => busy(b, async () => { const r = await api(`/runs/${id}/retest`, { method: 'POST', body: {} }); ctx.navigate(`/runs/${r.id}`); }, (r) => 'Retest started'));

  const refresh = debounce(async () => { run = await api(`/runs/${encodeURIComponent(id)}`); drawAll(); }, 800);
  subscribeRun(id);
  const off = onSocket((m) => {
    if (m.channel !== 'run' || m.runId !== id) return;
    const ev = m.event;
    if (ev.type === 'live:frame') { frame = ev; if (selected === ev.testId && tab === 'test') drawDetail(); return; }
    if (ev.type === 'runner:log') { run.log.push(ev.text); if (tab === 'log') drawDetail(); return; }
    refresh();
  });
  const tick = setInterval(() => { if (active()) drawKpis(); }, 1000);
  return () => { off(); clearInterval(tick); };
}
