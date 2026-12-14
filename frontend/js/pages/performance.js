// Performance testing: k6 scripts and JMeter plans for this project, run against the project URL or an environment,
// with thresholds (p95, error rate, throughput), a p95 trend across runs and a drill-down per run.
import { $, api, html, icon, render, busy, empty, badge, fmtAgo, fmtDate, fmtMs, fmtNum, modal, toast, confirmDialog, onSocket, drawer } from '../lib.js';
import { state, pp, can } from '../state.js';
import { lineChart, wireTooltips } from '../charts.js';

const TOOL = { k6: 'k6', jmeter: 'JMeter' };
const STATUS = { passed: 'pass', failed: 'fail', error: 'fail', aborted: '', queued: '', running: 'running' };
const loadText = (l) => `${l.vus} VUs · ${fmtMs(l.durationSec * 1000)}${l.rampUpSec ? ` · ramp ${l.rampUpSec}s` : ''}`;
const limits = (t) => [t.p95Ms ? `p95 ≤ ${t.p95Ms} ms` : '', `errors ≤ ${t.errorRatePct}%`, t.minRps ? `≥ ${t.minRps} req/s` : ''].filter(Boolean).join(' · ');

export default async function performancePage(root, ctx) {
  ctx.fill();
  const edit = can('run');
  let tests = [], runs = [], toolInfo = [];
  let sel = ctx.query.id;

  render(root, html`${ctx.head('Performance testing', 'Load tests with k6 or JMeter against the project URL or an environment. Each run is checked against its thresholds; agents can run them after the functional suites.',
    edit ? html`<button class="btn primary" data-new>${icon('add', 'sm')} New performance test</button>` : '')}
    <div data-tools></div>
    <div class="grow" data-body style="min-height:0;display:flex;flex-direction:column"></div>`);
  const body = $('[data-body]', root);

  const load = async () => {
    [tests, toolInfo] = await Promise.all([api(pp('/perf/tests')), api('/tools').catch(() => [])]);
    if (!tests.some((t) => t.id === sel)) sel = tests[0]?.id;
    runs = sel ? await api(pp(`/perf/runs?testId=${encodeURIComponent(sel)}&limit=30`)) : [];
    draw();
  };

  const drawTools = () => {
    const missing = toolInfo.filter((t) => !t.found && (t.id === 'k6' || t.id === 'jmeter'));
    render($('[data-tools]', root), missing.length ? html`<div class="callout warning" style="margin-bottom:12px">${icon('construction')}<div class="grow body-sm">${missing.map((t) => t.name).join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not installed on the TestForge server, so ${missing.length > 1 ? 'those tests' : 'that tool\'s tests'} cannot run yet. <a href="#/tools">See Test tools</a>.</div></div>` : '');
  };

  const testItem = (t) => html`<button type="button" class="list-item ${t.id === sel ? 'selected' : ''}" data-test="${t.id}" style="align-items:flex-start">
    ${icon('speed', 'sm')}
    <span class="grow col" style="gap:2px;min-width:0"><span class="label-lg truncate">${t.name}</span>
      <span class="muted body-sm truncate">${TOOL[t.tool]} · ${loadText(t.load)}</span>
      <span class="muted label-sm truncate">${t.last?.metrics ? `p95 ${t.last.metrics.p95Ms} ms · ${t.last.metrics.errorRatePct}% errors · ${fmtAgo(t.last.createdAt)}` : t.last ? fmtAgo(t.last.createdAt) : 'Never run'}</span></span>
    ${t.last ? badge(t.last.status, STATUS[t.last.status]) : badge('new', '')}</button>`;

  const kpi = (label, value, sub = '', cls = '') => html`<div class="card kpi grow"><span class="label">${label}</span><span class="value ${cls}">${value}</span>${sub ? html`<span class="delta">${sub}</span>` : ''}</div>`;

  const draw = () => {
    drawTools();
    const t = tests.find((x) => x.id === sel);
    if (!tests.length) {
      render(body, html`<section class="card grow">${empty('speed', 'No performance tests yet', 'Generate a k6 script from your API test cases, upload a k6 script or JMeter plan, or start from a template.', edit ? html`<button class="btn primary" data-new>${icon('add', 'sm')} New performance test</button>` : '')}</section>`);
      return;
    }
    const last = runs.find((r) => r.metrics);
    const active = runs.find((r) => r.status === 'running' || r.status === 'queued');
    const done = runs.filter((r) => r.metrics).slice().reverse();
    render(body, html`<div class="grid grow" style="grid-template-columns:minmax(260px,340px) 1fr;min-height:0;gap:12px">
      <section class="card" style="min-height:0;display:flex;flex-direction:column"><div class="card-head">${icon('speed', 'sm')}<span class="h-sm grow">Tests</span>${badge(String(tests.length), 'info')}</div>
        <div class="list scroll grow">${tests.map(testItem)}</div></section>
      <section class="card" style="min-height:0;display:flex;flex-direction:column">
        <div class="card-head">${icon('speed', 'sm')}<span class="grow col" style="gap:0;min-width:0"><span class="h-sm truncate">${t.name}</span><span class="muted label-sm truncate">${TOOL[t.tool]} · ${t.file} · ${loadText(t.load)} · ${limits(t.thresholds)}</span></span>
          <button class="btn sm ghost" data-script>${icon('code', 'sm')} Script</button>
          ${edit ? html`<button class="btn sm ghost" data-edit>${icon('edit', 'sm')} Edit</button><button class="btn sm ghost icon-only" data-del aria-label="Delete">${icon('delete', 'sm')}</button>
            ${active ? html`<button class="btn sm danger" data-abort="${active.id}">${icon('stop', 'sm')} Abort</button>` : html`<button class="btn sm primary" data-run>${icon('play_arrow', 'sm')} Run</button>`}` : ''}</div>
        <div class="card-body scroll grow col gap-md">
          ${active ? html`<div class="callout info">${icon('hourglass_top')}<div class="grow body-sm">${active.status === 'queued' ? 'Queued: load tests run one at a time.' : html`Running against <span class="mono-sm">${active.baseURL}</span> since ${fmtAgo(active.startedAt)} (planned ${fmtMs((active.load.durationSec + active.load.rampUpSec) * 1000)}).`}</div></div>` : ''}
          ${last ? html`<div class="row gap-sm wrap">
            ${kpi('p95 response', `${last.metrics.p95Ms} ms`, `p50 ${last.metrics.p50Ms} · p99 ${last.metrics.p99Ms} ms`, t.thresholds.p95Ms && last.metrics.p95Ms > t.thresholds.p95Ms ? 'err' : '')}
            ${kpi('Error rate', `${last.metrics.errorRatePct}%`, `${fmtNum(last.metrics.errors)} of ${fmtNum(last.metrics.requests)} requests`, last.metrics.errorRatePct > t.thresholds.errorRatePct ? 'err' : '')}
            ${kpi('Throughput', `${last.metrics.rps} req/s`, `over ${fmtMs(last.metrics.durationSec * 1000)}`, t.thresholds.minRps && last.metrics.rps < t.thresholds.minRps ? 'err' : '')}
            ${kpi('Last run', html`${badge(last.status, STATUS[last.status])}`, fmtDate(last.createdAt))}</div>` : ''}
          ${done.length ? html`<div class="grid g2" style="gap:12px"><div data-chart="p95"></div><div data-chart="err"></div></div>` : !active ? empty('play_circle', 'Not run yet', edit ? 'Run it to see response times, errors and throughput.' : '') : ''}
          ${runs.length ? html`<div class="col gap-xs"><span class="h-sm">History</span><table class="table"><thead><tr><th>When</th><th>Result</th><th class="num">p95</th><th class="num">Errors</th><th class="num">Req/s</th><th class="num">Requests</th><th>Trigger</th></tr></thead><tbody>
            ${runs.map((r) => html`<tr data-run-row="${r.id}" style="cursor:pointer"><td>${fmtDate(r.createdAt)}</td><td>${badge(r.status, STATUS[r.status])}</td>
              <td class="num">${r.metrics ? `${r.metrics.p95Ms} ms` : '—'}</td><td class="num">${r.metrics ? `${r.metrics.errorRatePct}%` : '—'}</td><td class="num">${r.metrics?.rps ?? '—'}</td><td class="num">${fmtNum(r.metrics?.requests)}</td>
              <td class="muted body-sm truncate" style="max-width:200px">${r.trigger} · ${r.actor}</td></tr>`)}</tbody></table></div>` : ''}
        </div></section></div>`);
    const p95 = $('[data-chart="p95"]', body), err = $('[data-chart="err"]', body);
    if (p95) {
      const rows = (k) => done.map((r, i) => ({ label: `#${i + 1}`, value: r.metrics[k], note: `${fmtDate(r.createdAt)} · ${r.load.vus} VUs` }));
      p95.innerHTML = lineChart(rows('p95Ms'), { title: 'p95 response time per run', unit: 'ms', width: p95.clientWidth, limit: t.thresholds.p95Ms, limitLabel: 'Threshold' });
      err.innerHTML = lineChart(rows('errorRatePct'), { title: 'Error rate per run', unit: '%', width: err.clientWidth, limit: t.thresholds.errorRatePct, limitLabel: 'Threshold', fmt: (v) => `${v}%` });
      wireTooltips(body);
    }
  };

  await load();

  const off = onSocket((m) => {
    if (!root.isConnected) return off();
    if (m.channel === 'global' && m.event?.type === 'perf:run' && m.event.run?.projectId === state.project?.id) { clearTimeout(off.t); off.t = setTimeout(load, 300); }
  });

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button,[data-run-row]');
    if (!b) return;
    if (b.dataset.test) { sel = b.dataset.test; return load(); }
    if (b.dataset.runRow) return openRun(b.dataset.runRow, load);
    if ('new' in b.dataset) { const t = await testDialog(); if (t) { sel = t.id; toast('Performance test created', 'success'); load(); } return; }
    const t = tests.find((x) => x.id === sel);
    if (!t) return;
    if ('run' in b.dataset) {
      const r = await busy(b, () => api(pp(`/perf/tests/${t.id}/run`), { method: 'POST', body: {} }));
      if (r) { toast(r.status === 'queued' ? 'Queued' : 'Started', 'success'); load(); }
      return;
    }
    if (b.dataset.abort) { await busy(b, () => api(pp(`/perf/runs/${b.dataset.abort}/abort`), { method: 'POST' })); return load(); }
    if ('edit' in b.dataset) { if (await testDialog(t)) { toast('Saved', 'success'); load(); } return; }
    if ('script' in b.dataset) return openScript(t, edit, load);
    if ('del' in b.dataset && await confirmDialog(`Delete ${t.name}?`, `The script ${t.file} is removed from the project. Run history is kept.`, { confirmLabel: 'Delete' })) {
      await api(pp(`/perf/tests/${t.id}`), { method: 'DELETE' }); toast('Deleted', 'success'); sel = undefined; load();
    }
  });
}

async function testDialog(t) {
  const p = state.project;
  const [envs, casesRes] = await Promise.all([api('/environments').catch(() => []), t ? null : api(pp('/testcases')).catch(() => [])]);
  const apiCases = t ? [] : (casesRes?.cases ?? casesRes ?? []).filter((c) => c.type === 'api' && !['obsolete', 'rejected'].includes(c.status));
  const v = t ?? { name: '', tool: 'k6', load: { vus: 10, durationSec: 60, rampUpSec: 10, override: false }, thresholds: { p95Ms: 800, errorRatePct: 1, minRps: 0 }, envId: '' };
  return modal({
    title: t ? `Edit ${t.name}` : 'New performance test', wide: true, submitLabel: t ? 'Save' : 'Create',
    subtitle: t ? `${TOOL[t.tool]} · ${t.file}` : `${p.name} · scripts are saved under framework/projects/${p.id}/perf and go out with the project's pull requests`,
    body: html`<div class="grid g2">
      <div class="field"><label>Name *</label><input class="input" name="name" value="${v.name}" required maxlength="120" placeholder="Checkout API load"></div>
      <div class="field"><label>Target</label><select class="select" name="envId"><option value="">Project URL · ${p.baseUrl || 'not set'}</option>${envs.map((e) => html`<option value="${e.id}" ${v.envId === e.id ? 'selected' : ''}>${e.name} · ${e.baseURL}</option>`)}</select></div>
      ${t ? '' : html`<div class="field"><label>Tool</label><div class="seg" data-tool>${['k6', 'jmeter'].map((x) => html`<button type="button" data-v="${x}" aria-pressed="${x === v.tool}">${TOOL[x]}</button>`)}</div><input type="hidden" name="tool" value="${v.tool}"></div>
        <div class="field"><label>Start from</label><select class="select" name="source">
          <option value="generate" data-k6>API test cases (generate a k6 script)</option><option value="upload">Upload a script / plan</option><option value="starter">Starter template</option></select></div>
        <div class="field" style="grid-column:1/-1" data-src="generate"><span class="label">API test cases <span class="muted">(none ticked = all ${apiCases.length})</span></span>
          <div class="row wrap gap-md scroll" style="max-height:120px">${apiCases.length ? apiCases.map((c) => html`<label class="check"><input type="checkbox" name="tcIds[]" value="${c.id}"> <span class="mono-sm">${c.id}</span> ${c.title}</label>`) : html`<span class="muted body-sm">This project has no API test cases. Upload a script or use the starter.</span>`}</div></div>
        <div class="field" style="grid-column:1/-1" data-src="upload" hidden><label>File</label><input type="file" class="input" style="padding-top:5px" name="file" accept=".js,.ts,.mjs,.jmx">
          <span class="hint" data-hint></span></div>`}
      <div class="field"><label>Virtual users · duration (s) · ramp-up (s)</label><div class="row gap-sm"><input class="input" type="number" min="1" max="2000" name="vus" value="${v.load.vus}"><input class="input" type="number" min="5" name="durationSec" value="${v.load.durationSec}"><input class="input" type="number" min="0" name="rampUpSec" value="${v.load.rampUpSec}"></div>
        <span class="hint">Passed as TF_VUS / TF_DURATION / TF_RAMP_UP (k6) or -Jthreads / -Jduration / -Jrampup (JMeter).</span></div>
      <div class="field"><label>Thresholds: p95 ms · error % · min req/s</label><div class="row gap-sm"><input class="input" type="number" min="0" name="p95Ms" value="${v.thresholds.p95Ms}"><input class="input" type="number" min="0" max="100" step="0.1" name="errorRatePct" value="${v.thresholds.errorRatePct}"><input class="input" type="number" min="0" step="0.1" name="minRps" value="${v.thresholds.minRps}"></div>
        <span class="hint">0 turns p95 and throughput off. A crossed threshold fails the run.</span></div>
      <label class="check" style="grid-column:1/-1" data-override><input type="checkbox" name="override" ${v.load.override ? 'checked' : ''}> Override the script's own load with --vus / --duration (k6 scripts that don't read TF_VUS)</label>
    </div>`,
    onMount: (form) => {
      if (t) { $('[data-override]', form).hidden = t.tool !== 'k6'; return; }
      const sync = () => {
        const tool = form.elements.tool.value, src = form.elements.source.value;
        $('[data-k6]', form).disabled = tool !== 'k6';
        if (tool !== 'k6' && src === 'generate') form.elements.source.value = 'upload';
        const s = form.elements.source.value;
        form.querySelectorAll('[data-src]').forEach((el) => { el.hidden = el.dataset.src !== s; });
        $('[data-override]', form).hidden = tool !== 'k6' || s !== 'upload';
        $('[data-hint]', form).textContent = tool === 'k6' ? 'A k6 script (.js). Read the target from __ENV.BASE_URL.' : 'A JMeter plan (.jmx). Use ${__P(host)}, ${__P(port)}, ${__P(protocol)} and ${__P(threads)} for the target and load.';
      };
      $('[data-tool]', form).addEventListener('click', (e) => {
        const b = e.target.closest('[data-v]'); if (!b) return;
        form.elements.tool.value = b.dataset.v;
        form.querySelectorAll('[data-tool] button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        sync();
      });
      form.elements.source.addEventListener('change', sync);
      if (!apiCases.length) form.elements.source.value = 'starter';
      sync();
    },
    onSubmit: async (f, form) => {
      if (!f.name?.trim()) throw new Error('Name is required.');
      const body = {
        name: f.name.trim(), envId: f.envId || '',
        load: { vus: Number(f.vus), durationSec: Number(f.durationSec), rampUpSec: Number(f.rampUpSec), override: !!f.override },
        thresholds: { p95Ms: Number(f.p95Ms), errorRatePct: Number(f.errorRatePct), minRps: Number(f.minRps) },
      };
      if (t) return api(pp(`/perf/tests/${t.id}`), { method: 'PUT', body });
      body.tool = f.tool;
      if (f.source === 'generate') body.generate = { tcIds: f.tcIds ?? [] };
      if (f.source === 'upload') {
        const file = form.elements.file.files?.[0];
        if (!file) throw new Error('Choose a file to upload.');
        if (file.size > 900_000) throw new Error('The file is larger than 900 KB.');
        body.content = await file.text();
      }
      return api(pp('/perf/tests'), { method: 'POST', body });
    },
  });
}

async function openScript(t, edit, onSaved) {
  const s = await api(pp(`/perf/tests/${t.id}/script`));
  const d = drawer({
    title: t.name, subtitle: `framework/projects/${t.projectId}/perf/${s.file}`, wide: true,
    body: html`<textarea class="textarea mono" data-code spellcheck="false" style="width:100%;height:100%;min-height:60vh;resize:none" ${edit ? '' : 'readonly'}>${s.content}</textarea>`,
    foot: edit ? html`<span class="muted body-sm grow">Saved scripts are validated (k6: an exported default function; JMeter: a test plan with a thread group).</span><button class="btn primary" data-save>${icon('save', 'sm')} Save script</button>` : '',
  });
  $('[data-save]', d.el)?.addEventListener('click', async (e) => {
    const ok = await busy(e.currentTarget, () => api(pp(`/perf/tests/${t.id}`), { method: 'PUT', body: { content: $('[data-code]', d.el).value } }), 'Script saved');
    if (ok) { d.close(); onSaved(); }
  });
}

async function openRun(id, onChange) {
  const r = await api(pp(`/perf/runs/${id}`));
  const m = r.metrics;
  const reportUrl = `/api${pp(`/perf/runs/${r.id}/report/`)}`;
  const d = drawer({
    title: `${r.testName} · ${fmtDate(r.createdAt)}`, subtitle: `${r.id} · ${TOOL[r.tool]} · ${r.baseURL}`, wide: true,
    body: html`<div class="col gap-md">
      <div class="row gap-sm">${badge(r.status, STATUS[r.status])}<span class="label-lg grow">${r.verdict ?? (r.status === 'queued' ? 'Waiting for the runner' : 'Running…')}</span>
        ${r.report ? html`<a class="btn sm" href="${reportUrl}" target="_blank" rel="noopener">${icon('open_in_new', 'sm')} ${r.tool === 'k6' ? 'k6 dashboard' : 'JMeter report'}</a>` : ''}
        ${(r.status === 'running' || r.status === 'queued') && can('run') ? html`<button class="btn sm danger" data-abort>${icon('stop', 'sm')} Abort</button>` : ''}</div>
      <div class="muted body-sm">${r.trigger} · ${r.actor} · ${loadText(r.load)}${r.startedAt && r.finishedAt ? ` · took ${fmtMs(r.finishedAt - r.startedAt)}` : ''}</div>
      ${r.error ? html`<div class="callout error">${icon('error')}<div class="grow body-sm">${r.error}</div></div>` : ''}
      ${m ? html`<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px">
        ${[['Requests', fmtNum(m.requests)], ['Errors', `${fmtNum(m.errors)} · ${m.errorRatePct}%`], ['Throughput', `${m.rps} req/s`], ['Average', `${m.avgMs} ms`], ['p50', `${m.p50Ms} ms`], ['p90', `${m.p90Ms} ms`], ['p95', `${m.p95Ms} ms`], ['p99', `${m.p99Ms} ms`], ['Max', `${m.maxMs} ms`]]
          .map(([l, v]) => html`<div class="card kpi"><span class="label">${l}</span><span class="value" style="font-size:18px;line-height:24px">${v}</span></div>`)}</div>` : ''}
      ${r.checks?.length ? html`<div class="col gap-xs"><span class="h-sm">Thresholds</span>${r.checks.map((c) => html`<div class="row gap-sm">${icon(c.ok ? 'check_circle' : 'cancel', `sm ${c.ok ? 'ok' : 'err'}`)}<span class="grow body-sm">${c.label}</span><span class="mono-sm">${c.actual}</span><span class="muted mono-sm">${c.limit}</span></div>`)}</div>` : ''}
      ${r.series?.length ? html`<div class="grid g2" style="gap:12px"><div data-ts="rps"></div><div data-ts="avg"></div></div>` : ''}
      ${r.labels?.length ? html`<div class="col gap-xs"><span class="h-sm">Requests</span><table class="table"><thead><tr><th>Request</th><th class="num">Count</th><th class="num">Errors</th><th class="num">Avg</th><th class="num">p95</th><th class="num">Max</th></tr></thead><tbody>
        ${r.labels.map((l) => html`<tr><td class="mono-sm truncate" style="max-width:320px" title="${l.label}">${l.label}</td><td class="num">${fmtNum(l.count)}</td><td class="num ${l.errors ? 'err' : ''}">${fmtNum(l.errors)}</td><td class="num">${l.avgMs} ms</td><td class="num">${l.p95Ms} ms</td><td class="num">${l.maxMs} ms</td></tr>`)}</tbody></table></div>` : ''}
      ${r.log?.length ? html`<details><summary class="label-md" style="cursor:pointer">Tool output (last ${r.log.length} lines)</summary><pre class="term" style="max-height:300px;overflow:auto;white-space:pre-wrap">${r.log.join('\n')}</pre></details>` : ''}
    </div>`,
  });
  const ts = (k) => r.series.map((p) => ({ label: `${p.t}s`, value: p[k], note: p.errors ? `${p.errors} errors` : '' }));
  const a = $('[data-ts="rps"]', d.el), b = $('[data-ts="avg"]', d.el);
  if (a) {
    a.innerHTML = lineChart(ts('rps'), { title: 'Throughput over the run', unit: 'req/s', width: a.clientWidth });
    b.innerHTML = lineChart(ts('avgMs'), { title: 'Average response time over the run', unit: 'ms', width: b.clientWidth });
    wireTooltips(d.el);
  }
  $('[data-abort]', d.el)?.addEventListener('click', async (e) => {
    if (await busy(e.currentTarget, () => api(pp(`/perf/runs/${r.id}/abort`), { method: 'POST' }), 'Abort requested')) { d.close(); onChange(); }
  });
}
