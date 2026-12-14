// Security scans: OWASP ZAP baseline scans (spider + passive rules, nothing is attacked) of the project URL or an
// environment. Alerts by risk with the fix; any alert becomes a defect in one click.
import { $, api, html, icon, render, busy, empty, badge, fmtAgo, fmtDate, fmtMs, modal, toast, onSocket } from '../lib.js';
import { state, pp, can } from '../state.js';

const STATUS = { passed: 'pass', failed: 'fail', error: 'fail', aborted: '', queued: '', running: 'running' };
const RISK = { high: ['High', 'fail'], medium: ['Medium', 'flaky'], low: ['Low', 'info'], info: ['Informational', ''] };
const FAIL_ON = [['high', 'High alerts'], ['medium', 'Medium or higher'], ['low', 'Low or higher'], ['info', 'Any alert'], ['none', 'Never (report only)']];

export default async function securityPage(root, ctx) {
  ctx.fill();
  const edit = can('run');
  let scans = [], sel = ctx.query.id, scan = null, zapReady = true, openAlert = null;

  render(root, html`${ctx.head('Security scans', 'OWASP ZAP baseline scans: ZAP crawls the site and applies its passive rules; nothing is attacked. Alerts come with the fix and can be logged as defects.',
    edit ? html`<button class="btn primary" data-new>${icon('shield', 'sm')} New scan</button>` : '')}
    <div data-tools></div><div class="grow" data-body style="min-height:0;display:flex;flex-direction:column"></div>`);
  const body = $('[data-body]', root);

  const load = async () => {
    const [list, tools] = await Promise.all([api(pp('/security/scans')), api('/tools').catch(() => [])]);
    scans = list;
    zapReady = !!tools.find((t) => t.id === 'zap')?.found;
    if (!scans.some((s) => s.id === sel)) sel = scans[0]?.id;
    scan = sel ? await api(pp(`/security/scans/${sel}`)) : null;
    draw();
  };

  const scanItem = (s) => html`<button type="button" class="list-item ${s.id === sel ? 'selected' : ''}" data-scan="${s.id}" style="align-items:flex-start">
    ${icon('shield', 'sm')}
    <span class="grow col" style="gap:2px;min-width:0"><span class="label-lg truncate">${s.target}</span>
      <span class="muted body-sm truncate">${s.counts ? `${s.counts.high} high · ${s.counts.medium} medium · ${s.counts.low} low · ${s.counts.info} info` : s.status === 'running' ? 'Scanning…' : s.error ?? s.status}</span>
      <span class="muted label-sm">${fmtDate(s.createdAt)} · ${s.actor}</span></span>
    ${badge(s.status, STATUS[s.status])}</button>`;

  const alertRow = (a) => html`<div class="list-item" data-alert="${a.ref}" style="align-items:flex-start;flex-direction:column;gap:6px;cursor:pointer">
    <div class="row gap-sm" style="width:100%">${badge(RISK[a.risk][0], RISK[a.risk][1])}<span class="label-lg grow">${a.name}</span>
      <span class="muted label-sm">${a.count} instance${a.count === 1 ? '' : 's'}${a.cwe ? ` · CWE-${a.cwe}` : ''} · ${a.confidence} confidence</span>
      ${a.defectId ? html`<a class="btn sm ghost" href="#/defects?id=${a.defectId}">${icon('bug_report', 'sm')} ${a.defectId}</a>` : edit ? html`<button class="btn sm" data-file="${a.ref}">${icon('bug_report', 'sm')} Log defect</button>` : ''}</div>
    ${openAlert === a.ref ? html`<div class="col gap-sm body-sm" style="width:100%">
      <div style="white-space:pre-wrap">${a.description}</div>
      ${a.instances.length ? html`<table class="table"><thead><tr><th>Method</th><th>URL</th><th>Parameter</th><th>Evidence</th></tr></thead><tbody>${a.instances.map((i) => html`<tr><td class="mono-sm">${i.method}</td><td class="mono-sm truncate" style="max-width:360px" title="${i.uri}">${i.uri}</td><td class="mono-sm">${i.param || '–'}</td><td class="mono-sm truncate" style="max-width:220px" title="${i.evidence}">${i.evidence || '–'}</td></tr>`)}</tbody></table>` : ''}
      ${a.solution ? html`<div><span class="label-lg">Fix</span><div style="white-space:pre-wrap">${a.solution}</div></div>` : ''}
      ${a.references.length ? html`<div class="col" style="gap:2px">${a.references.map((r) => html`<a href="${r}" target="_blank" rel="noopener noreferrer" class="mono-sm truncate">${r}</a>`)}</div>` : ''}
    </div>` : ''}</div>`;

  const draw = () => {
    render($('[data-tools]', root), zapReady ? '' : html`<div class="callout warning" style="margin-bottom:12px">${icon('construction')}<div class="grow body-sm">OWASP ZAP is not installed on the TestForge server, so scans cannot run yet. <a href="#/tools">See Test tools</a>.</div></div>`);
    if (!scans.length) { render(body, html`<section class="card grow">${empty('shield', 'No scans yet', 'Run a baseline scan of the project URL or one of your environments.', edit ? html`<button class="btn primary" data-new>${icon('shield', 'sm')} New scan</button>` : '')}</section>`); return; }
    const s = scan;
    const c = s?.counts;
    render(body, html`<div class="grid grow" style="grid-template-columns:minmax(260px,340px) 1fr;min-height:0;gap:12px">
      <section class="card" style="min-height:0;display:flex;flex-direction:column"><div class="card-head">${icon('history', 'sm')}<span class="h-sm grow">Scans</span>${badge(String(scans.length), 'info')}</div>
        <div class="list scroll grow">${scans.map(scanItem)}</div></section>
      ${s ? html`<section class="card" style="min-height:0;display:flex;flex-direction:column">
        <div class="card-head">${icon('shield', 'sm')}<span class="grow col" style="gap:0;min-width:0"><span class="h-sm truncate">${s.verdict ?? (s.status === 'queued' ? 'Waiting for the scanner' : 'Scanning…')}</span>
          <span class="muted label-sm truncate">${s.target}${s.readOnly ? ' · read-only (no form submission)' : ''} · spider ${s.options.spiderMinutes} min · fails on ${FAIL_ON.find((f) => f[0] === s.options.failOn)?.[1].toLowerCase()}${s.zapVersion ? ` · ZAP ${s.zapVersion}` : ''}</span></span>
          ${s.report ? html`<a class="btn sm" href="/api${pp(`/security/scans/${s.id}/report/`)}" target="_blank" rel="noopener">${icon('open_in_new', 'sm')} ZAP report</a>` : ''}
          ${(s.status === 'running' || s.status === 'queued') && edit ? html`<button class="btn sm danger" data-abort>${icon('stop', 'sm')} Abort</button>` : ''}</div>
        <div class="card-body scroll grow col gap-md">
          ${s.error ? html`<div class="callout error">${icon('error')}<div class="grow body-sm">${s.error}</div></div>` : ''}
          ${s.status === 'running' ? html`<div class="callout info">${icon('hourglass_top')}<div class="grow body-sm">Scanning since ${fmtAgo(s.startedAt)}. A baseline scan usually takes a minute or two more than the spider limit.</div></div>` : ''}
          ${c ? html`<div class="row gap-sm wrap">${['high', 'medium', 'low', 'info'].map((r) => html`<div class="card kpi grow"><span class="label">${badge(RISK[r][0], RISK[r][1])}</span><span class="value ${r === 'high' && c.high ? 'err' : ''}">${c[r]}</span></div>`)}</div>` : ''}
          ${s.alerts?.length ? html`<div class="list">${s.alerts.map(alertRow)}</div>` : s.alerts ? empty('verified_user', 'No alerts', 'ZAP found nothing to report on the pages it reached.') : ''}
          <div class="muted body-sm">${s.trigger} · ${s.actor} · ${fmtDate(s.createdAt)}${s.startedAt && s.finishedAt ? ` · took ${fmtMs(s.finishedAt - s.startedAt)}` : ''}</div>
          ${s.log?.length ? html`<details><summary class="label-md" style="cursor:pointer">ZAP output (last ${s.log.length} lines)</summary><pre class="term" style="max-height:260px;overflow:auto;white-space:pre-wrap">${s.log.join('\n')}</pre></details>` : ''}
        </div></section>` : ''}</div>`);
  };

  await load();
  const off = onSocket((m) => {
    if (!root.isConnected) return off();
    if (m.channel === 'global' && m.event?.type === 'security:scan' && m.event.scan?.projectId === state.project?.id) { clearTimeout(off.t); off.t = setTimeout(load, 300); }
  });

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button,a,[data-alert]');
    if (!b) return;
    if (b.dataset.scan) { sel = b.dataset.scan; openAlert = null; return load(); }
    if ('new' in b.dataset) { const r = await scanDialog(); if (r) { sel = r.id; toast('Scan started', 'success'); load(); } return; }
    if ('abort' in b.dataset) { await busy(b, () => api(pp(`/security/scans/${sel}/abort`), { method: 'POST' })); return load(); }
    if (b.dataset.file) {
      const r = await busy(b, () => api(pp(`/security/scans/${sel}/alerts/${encodeURIComponent(b.dataset.file)}/defect`), { method: 'POST', body: {} }));
      if (r) { toast(r.existing ? `Already logged as ${r.defect.id}` : `Logged ${r.defect.id}`, 'success'); load(); }
      return;
    }
    if (b.dataset.alert && b.tagName !== 'A' && !e.target.closest('a')) { openAlert = openAlert === b.dataset.alert ? null : b.dataset.alert; draw(); }
  });
}

async function scanDialog() {
  const p = state.project;
  const envs = await api('/environments').catch(() => []);
  return modal({
    title: 'New security scan', subtitle: 'Baseline: ZAP crawls the site and checks responses with its passive rules. Forms are never POSTed; on read-only environments they are not submitted at all.', wide: true, submitLabel: 'Start scan',
    fields: [
      { name: 'envId', label: 'Target', type: 'select', options: [['', `Project URL · ${p.baseUrl || 'not set'}`], ...envs.map((e) => [e.id, `${e.name} · ${e.baseURL}${e.readOnly ? ' (read-only)' : ''}`])] },
      { name: 'failOn', label: 'Fail the scan on', type: 'select', value: 'medium', options: FAIL_ON },
      { name: 'spiderMinutes', label: 'Spider time limit (minutes)', type: 'number', value: 2, min: 1 },
      { name: 'maxDepth', label: 'Crawl depth', type: 'number', value: 5, min: 1 },
      { name: 'seeds', label: 'Extra start pages (optional)', type: 'textarea', rows: 3, full: true, mono: true, placeholder: '/checkout\n/account/settings', hint: 'Paths or URLs on the same site, one per line, for pages the crawler cannot reach by links.' },
    ],
    onSubmit: (v) => api(pp('/security/scans'), { method: 'POST', body: { envId: v.envId || '', options: { failOn: v.failOn, spiderMinutes: Number(v.spiderMinutes), maxDepth: Number(v.maxDepth), seeds: v.seeds.split(/\s+/).filter(Boolean) } } }),
  });
}
