// Exploratory testing: a seeded crawler and form fuzzer walks the app as each role, checking for console
// errors, failed requests, broken links, accessibility violations and slow pages. Findings become defects.
import { $, api, html, icon, render, busy, empty, badge, fmtAgo, fmtMs, onSocket, formValues } from '../lib.js';
import { state, pp, can } from '../state.js';
import { openDefectDialog } from '../components/defect-dialog.js';

const SEV = { critical: 'fail', major: 'fail', minor: 'flaky' };
const ROLES = [['anonymous', 'Signed out'], ['customer', 'Customer'], ['admin', 'Admin']];

export default async function explorePage(root, ctx) {
  ctx.fill();
  const p = state.project;
  if (!p.platforms.includes('web')) {
    return render(root, html`${ctx.head('Exploratory testing', '')}${empty('travel_explore', 'Web projects only', 'The explorer crawls web pages in a browser. For native apps, use manual execution with exploratory charters, and log bugs from there.', html`<a class="btn" href="#/manual">Manual execution</a>`)}`);
  }
  const [envs, list0] = await Promise.all([api('/environments').catch(() => []), api(pp('/explore'))]);
  let list = list0;
  let sel = ctx.query.run ?? list[0]?.id;
  let detail = null;

  render(root, html`${ctx.head('Exploratory testing', 'A seeded crawler explores the app as each role and reports console errors, failed requests, broken links, accessibility issues and slow pages.')}
    <div class="grid grow" style="grid-template-columns:340px 1fr;gap:12px;min-height:0">
      <div class="col gap-md" style="min-height:0">
        <form class="card" data-form novalidate><div class="card-head">${icon('travel_explore', 'sm')}<span class="h-sm">New session</span></div><div class="card-body col gap-sm">
          <div class="field"><label>Target</label><select class="select" name="envId"><option value="">Project URL · ${p.baseUrl || 'not set'}</option>${envs.map((e) => html`<option value="${e.id}">${e.name}${e.readOnly ? ' (read-only)' : ''}</option>`)}</select></div>
          <div class="field"><span class="label">Explore as</span><div class="row gap-md">${ROLES.map(([v, l]) => html`<label class="check"><input type="checkbox" name="roles[]" value="${v}" ${v === 'anonymous' ? 'checked' : ''}> ${l}</label>`)}</div><span class="hint">Customer / Admin sign in with the environment's saved credentials.</span></div>
          <div class="field"><label>Start pages</label><input class="input mono" name="start" value="/" placeholder="/ /catalog /account"></div>
          <div class="grid g2"><div class="field"><label>Max pages</label><input class="input" type="number" name="maxPages" value="25" min="1" max="200"></div><div class="field"><label>Browser</label><select class="select" name="browser"><option value="chromium">Chromium</option><option value="firefox">Firefox</option><option value="webkit">WebKit</option></select></div></div>
          <div class="row gap-md wrap"><label class="check"><input type="checkbox" name="fuzz" checked> Fuzz forms</label><label class="check"><input type="checkbox" name="a11y" checked> Accessibility scan</label><label class="check" title="Clicks delete / pay / submit-order style buttons. Never on read-only environments."><input type="checkbox" name="allowDestructive"> Destructive actions</label></div>
          <div class="field"><label>Seed (replay a session)</label><input class="input mono" name="seed" placeholder="random"></div>
          ${can('run') ? html`<button class="btn primary" type="submit">${icon('play_arrow', 'sm')} Start exploring</button>` : ''}
        </div></form>
        <section class="card grow" style="min-height:0;display:flex;flex-direction:column"><div class="card-head">${icon('history', 'sm')}<span class="h-sm grow">Sessions</span></div><div class="list scroll grow" data-list></div></section>
      </div>
      <section class="card" style="min-height:0;display:flex;flex-direction:column" data-detail></section>
    </div>`);

  const drawList = () => render($('[data-list]', root), list.length ? list.map((r) => html`<button type="button" class="list-item ${r.id === sel ? 'selected' : ''}" data-run="${r.id}">
      ${badge(r.status)}<span class="grow col" style="gap:0"><span class="body-sm truncate">${r.explore.roles.join(', ')} · ${r.explore.maxPages} pages</span><span class="muted label-sm">${fmtAgo(r.createdAt)} · seed ${r.explore.seed}</span></span>
      ${['queued', 'running'].includes(r.status) ? '' : html`<span class="row gap-xs">${r.findings.critical ? badge(String(r.findings.critical), 'fail') : ''}${r.findings.major ? badge(String(r.findings.major), 'fail') : ''}${r.findings.minor ? badge(String(r.findings.minor), 'flaky') : ''}${!r.findings.critical && !r.findings.major && !r.findings.minor ? badge('clean', 'pass') : ''}</span>`}</button>`)
    : html`<div class="muted body-sm" style="padding:12px">No sessions yet.</div>`);

  const drawDetail = async () => {
    const box = $('[data-detail]', root);
    const r = list.find((x) => x.id === sel);
    if (!r) return render(box, empty('travel_explore', 'Start a session', 'Pick roles and start pages on the left. Each session is reproducible with its seed.'));
    if (['queued', 'running'].includes(r.status)) return render(box, html`<div class="card-head">${icon('travel_explore', 'sm')}<span class="h-sm grow">${r.label}</span>${badge(r.status)}<a class="btn sm" href="#/runs/${r.id}">${icon('visibility', 'sm')} Watch live</a></div>${empty('progress_activity', 'Exploring…', 'Findings appear here when the session ends.')}`);
    detail = await api(pp(`/explore/${r.id}`));
    const c = detail.counts;
    render(box, html`<div class="card-head">${icon('travel_explore', 'sm')}<span class="h-sm grow truncate">${r.label}</span><span class="muted label-sm">${fmtMs(r.durationMs)}</span><a class="btn sm ghost" href="#/runs/${r.id}">${icon('monitoring', 'sm')} Run</a></div>
      <div class="card-body row gap-md" style="border-bottom:1px solid var(--outline-variant)">
        ${detail.summary.map((s) => html`<span class="chip">${s.role}: ${s.pages} pages · ${s.actions} actions</span>`)}<span class="spacer"></span>
        ${badge(`${c.critical} critical`, c.critical ? 'fail' : '')}${badge(`${c.major} major`, c.major ? 'fail' : '')}${badge(`${c.minor} minor`, c.minor ? 'flaky' : '')}</div>
      <div class="scroll grow">${detail.findings.length ? html`<table class="table"><thead><tr><th>Severity</th><th>Finding</th><th>Page</th><th>Role</th><th></th></tr></thead><tbody>
        ${detail.findings.map((f, i) => html`<tr><td>${badge(f.severity, SEV[f.severity])}</td><td><span class="label-lg">${f.title}</span><div class="muted body-sm">${f.kind}${f.detail ? ` · ${f.detail.slice(0, 160)}` : ''}</div></td>
          <td class="mono-sm truncate" style="max-width:240px" title="${f.url}">${f.url}</td><td>${f.role}</td>
          <td class="row gap-xs" style="justify-content:flex-end">${f.screenshotUrl ? html`<a class="btn sm ghost icon-only" href="${f.screenshotUrl}" target="_blank" rel="noopener" aria-label="Screenshot">${icon('image', 'sm')}</a>` : ''}${can('run') ? html`<button class="btn sm" data-bug="${i}">${icon('bug_report', 'sm')} Log bug</button>` : ''}</td></tr>`)}</tbody></table>`
        : empty('verified', 'No findings', 'The explorer did not find errors on the pages it visited.')}</div>`);
  };
  drawList();
  await drawDetail();

  const reload = async () => { list = await api(pp('/explore')); drawList(); await drawDetail(); };
  const off = onSocket((m) => {
    if (!root.isConnected) return off();
    if (m.channel === 'global' && m.event?.type === 'run:summary' && list.some((r) => r.id === m.event.run.id && r.status !== m.event.run.status)) reload();
  });

  $('[data-form]', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    if (!v.roles?.length) return;
    const r = await busy($('[type=submit]', e.target), () => api(pp('/explore'), { method: 'POST', body: { ...v, fuzz: !!v.fuzz, a11y: !!v.a11y, allowDestructive: !!v.allowDestructive, seed: v.seed?.trim() || undefined } }), 'Exploring');
    if (r) { sel = r.id; await reload(); }
  });
  root.addEventListener('click', async (e) => {
    const run = e.target.closest('[data-run]');
    if (run) { sel = run.dataset.run; drawList(); return drawDetail(); }
    const b = e.target.closest('[data-bug]');
    if (b && detail) {
      const f = detail.findings[Number(b.dataset.bug)];
      await openDefectDialog({ draft: {
        title: f.title, severity: f.severity === 'critical' ? 'critical' : f.severity === 'major' ? 'major' : 'minor', tcIds: [],
        source: { kind: 'exploratory', runId: detail.runId },
        description: [`**Found by exploratory testing** (${f.kind}) as **${f.role}**`, `**Page:** ${f.url}`, '', f.detail ? `**Detail:**\n\n\`\`\`\n${f.detail}\n\`\`\`` : '', f.steps?.length ? `**Steps to reproduce:**\n${f.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}` : '', '', `Replay: seed ${detail.explore?.seed ?? '?'}, run ${detail.runId}.`].filter((x) => x !== '').join('\n'),
      } });
    }
  });
}
