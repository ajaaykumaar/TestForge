// Step 3: Execute. Runs the project's Cucumber suite (playwright-bdd) on browsers / emulated devices (web) or on
// Device Lab targets via Appium (Android / iOS). Live progress streams over the WebSocket; results update the test cases.
import { $, $$, api, html, icon, render, on, busy, empty, fmtAgo, fmtMs, formValues, runBadge, resultBar, onSocket, confirmDialog, toast } from '../lib.js';
import { state, pp, can } from '../state.js';
import { workflowBar, PLATFORM_LABEL, wfBase } from '../components/workflow.js';
import { TYPE_LABEL } from './project-wizard.js';

const BROWSERS = [['chromium', 'Chromium'], ['firefox', 'Firefox'], ['webkit', 'WebKit (Safari)'], ['chrome', 'Google Chrome'], ['edge', 'Microsoft Edge'], ['mobile-chrome', 'Pixel 7 (Chrome)'], ['mobile-safari', 'iPhone 15 (Safari)']];

export default async function execute(root, ctx) {
  ctx.fill();
  const platform = ctx.params.platform;
  const mobile = platform !== 'web';
  const p = state.project;
  const [tcs, envs, delivery, lab] = await Promise.all([
    api(pp('/testcases')), api('/environments').catch(() => []), api(pp('/delivery')).catch(() => null),
    mobile ? api('/devices/lab').catch(() => ({ targets: [], builds: [] })) : null,
  ]);
  const catalogue = mobile ? [] : await api('/devices').catch(() => []);
  const automated = tcs.cases.filter((c) => c.automation === 'automated' && !['rejected', 'obsolete'].includes(c.status) && (!mobile || c.platforms.includes(platform)));
  const targets = mobile ? (lab.targets ?? []).filter((t) => t.platform === platform) : [];
  const builds = mobile ? (lab.builds ?? []).filter((b) => b.platform === platform) : [];
  const types = [...new Set(automated.map((c) => c.type))];
  let scope = ctx.query.tc ? 'cases' : 'all';
  const picked = new Set(ctx.query.tc ? String(ctx.query.tc).split(',') : []);
  let runsList = await api(pp('/runs?limit=30'));

  const gate = delivery?.gate;
  render(root, html`${ctx.head(`${PLATFORM_LABEL[platform]} · Execute`, mobile ? `Cucumber scenarios on ${PLATFORM_LABEL[platform]} devices through Appium.` : 'Cucumber scenarios on real browser engines with Playwright. Results update each test case.')}
    ${workflowBar(platform, 'execute')}
    ${gate && !gate.validation?.ok ? html`<div class="callout warning" style="margin-bottom:12px">${icon('warning')}<span class="grow">${gate.problems[0] ?? 'Run the Test validator before executing.'}</span><a class="btn sm" href="#${wfBase(platform)}/validate">Validate</a></div>` : ''}
    <div class="split grow" style="grid-template-columns:minmax(360px,420px) minmax(0,1fr)">
      <form class="card" novalidate>
        <div class="card-head">${icon('tune', 'sm')}<span class="h-sm grow">Run configuration</span><span class="muted label-md">${automated.length} automated</span></div>
        <div class="card-body scroll grow col gap-md">
          <div class="field"><span class="label">Scope</span><div class="seg">${[['all', 'All'], ['types', 'By type'], ['cases', 'Pick cases']].map(([v, l]) => html`<button type="button" data-scope="${v}" aria-pressed="${scope === v}">${l}</button>`)}</div></div>
          <div data-scope-body></div>
          <label class="check"><input type="checkbox" name="approvedOnly" checked> Skip draft cases (approved and reviewed only)</label>
          ${mobile ? html`
            <div class="field"><label>App build *</label><select class="select" name="buildId">${builds.length ? builds.map((b) => html`<option value="${b.id}">${b.name} · ${b.kind === 'installed' ? (b.appPackage || b.bundleId) : 'uploaded ' + fmtAgo(b.uploadedAt)}</option>`) : html`<option value="">No ${PLATFORM_LABEL[platform]} builds uploaded</option>`}</select><span class="hint"><a href="#${wfBase(platform)}/devices">Upload a build</a></span></div>
            <div class="field"><span class="label">Devices *</span>${targets.length ? html`<div class="col gap-xs">${targets.map((t) => html`<label class="check"><input type="checkbox" name="targets[]" value="${t.id}" ${t.state === 'offline' ? 'disabled' : ''} ${ctx.query.target === t.id || targets.length === 1 ? 'checked' : ''}> ${t.name} <span class="muted body-sm">${t.kind ?? ''} ${t.osVersion ?? ''}</span></label>`)}</div>`
              : html`<div class="callout">${icon('info')}<span class="grow">No ${PLATFORM_LABEL[platform]} devices found. Start an emulator or simulator, connect a device, or link BrowserStack.</span><a class="btn sm" href="#${wfBase(platform)}/devices">Devices</a></div>`}</div>`
          : html`
            <div class="field"><label>Target</label><select class="select" name="envId"><option value="">Project URL · ${p.baseUrl || 'not set'}</option>${envs.map((e) => html`<option value="${e.id}">${e.name} · ${e.baseURL}${e.readOnly ? ' (read-only)' : ''}</option>`)}</select></div>
            <div class="field"><span class="label">Browsers</span><div class="grid g2" style="gap:4px 12px">${BROWSERS.map(([v, l]) => html`<label class="check"><input type="checkbox" name="browsers[]" value="${v}" ${v === 'chromium' ? 'checked' : ''}> ${l}</label>`)}</div></div>
            <details class="field"><summary class="label" style="cursor:pointer">Emulated devices <span class="muted" data-devn></span></summary>
              <div class="input-icon" style="margin-top:6px">${icon('search', 'sm')}<input class="input" placeholder="Filter ${catalogue.length} devices (Galaxy, iPad, Pixel…)" data-dq></div>
              <div class="list card" style="max-height:180px;overflow:auto;margin-top:6px">${catalogue.filter((d) => d.orientation === 'portrait').map((d) => html`<label class="list-item" data-dev><input type="checkbox" name="devices[]" value="${d.id}"><span class="body-sm grow truncate">${d.name}</span><span class="muted label-sm">${d.descriptor.viewport.width}×${d.descriptor.viewport.height}</span></label>`)}</div>
              <span class="hint">Each device runs as its own project. <a href="#/device-lab?tab=browser">Add a custom device</a></span></details>`}
          <div class="grid g3">
            <div class="field"><label>Workers</label><input class="input" type="number" name="workers" value="2" min="1" max="16"></div>
            <div class="field"><label>Retries</label><input class="input" type="number" name="retries" value="1" min="0" max="5"></div>
            <div class="field"><label>Trace</label><select class="select" name="trace"><option value="retain-on-failure">On failure</option><option value="on">Always</option><option value="off">Off</option></select></div>
          </div>
          ${mobile ? '' : html`<label class="check"><input type="checkbox" name="headed"> Show the browser (headed, local runs only)</label>`}
        </div>
        <div class="card-foot"><span class="muted body-sm grow" data-summary></span>${can('run') ? html`<button class="btn primary" type="submit">${icon('play_arrow', 'sm')} Run</button>` : ''}</div>
      </form>
      <section class="card"><div class="card-head">${icon('history', 'sm')}<span class="h-sm grow">Runs</span><a class="label-md" href="#/runs">All runs</a></div>
        <div class="card-body" data-live hidden style="border-bottom:1px solid var(--outline-variant)"></div>
        <div class="card-body flush scroll grow" data-runs></div>
        <div class="card-foot" data-next hidden><span class="muted body-sm grow">All green? Deliver the suite as a pull request.</span><a class="btn primary" href="#${wfBase(platform)}/pr">${icon('merge', 'sm')} Raise PR</a></div></section>
    </div>`);
  const form = $('form', root);

  const drawScope = () => {
    $$('[data-scope]', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === scope)));
    const box = $('[data-scope-body]', root);
    if (scope === 'all') render(box, html`<div class="muted body-sm">${icon('select_all', 'sm')} Every automated scenario in ${p.name}.</div>`);
    else if (scope === 'types') render(box, types.length ? html`<div class="row wrap gap-md">${types.map((t) => html`<label class="check"><input type="checkbox" name="types[]" value="${t}" ${['smoke'].includes(t) ? 'checked' : ''}> ${TYPE_LABEL[t] ?? t}</label>`)}</div>` : html`<div class="muted body-sm">No automated cases yet.</div>`);
    else render(box, html`<div class="input-icon">${icon('search', 'sm')}<input class="input" placeholder="Filter by id, title or tag" data-q></div>
      <div class="list card" style="max-height:240px;overflow:auto;margin-top:6px">${automated.map((c) => html`<label class="list-item" data-row><input type="checkbox" name="tcIds[]" value="${c.id}" ${picked.has(c.id) ? 'checked' : ''}>
        <span class="mono-sm" style="flex:none">${c.id}</span><span class="body-sm truncate grow">${c.title}</span>${c.lastRun ? html`<span class="dot ${c.lastRun.status === 'passed' ? 'pass' : c.lastRun.status === 'flaky' ? 'warn' : 'fail'}" title="Last run: ${c.lastRun.status}"></span>` : ''}</label>`)}</div>`);
    summarise();
  };
  const summarise = () => {
    const v = formValues(form);
    const n = scope === 'cases' ? (v.tcIds ?? []).length : scope === 'types' ? automated.filter((c) => (v.types ?? []).includes(c.type)).length : automated.length;
    const where = mobile ? `${(v.targets ?? []).length} device(s)` : `${((v.browsers ?? []).length + (v.devices ?? []).length) || 1} browser/device project(s)`;
    const dn = $('[data-devn]', root);
    if (dn) dn.textContent = (v.devices ?? []).length ? `(${v.devices.length} selected)` : '';
    $('[data-summary]', root).textContent = `${n} case${n === 1 ? '' : 's'} × ${where}`;
  };
  drawScope();
  on(root, 'click', '[data-scope]', (_e, b) => { scope = b.dataset.scope; drawScope(); });
  on(root, 'input', '[data-dq]', (e) => { const q = e.target.value.toLowerCase(); $('[data-dev]', root).forEach((r) => { r.hidden = !r.textContent.toLowerCase().includes(q); }); });
  on(root, 'input', '[data-q]', (e) => { const q = e.target.value.toLowerCase(); $$('[data-row]', root).forEach((r) => { r.hidden = !r.textContent.toLowerCase().includes(q); }); });
  form.addEventListener('change', summarise);

  // ── Runs list + live panel ──
  let live = runsList.find((r) => ['queued', 'running'].includes(r.status))?.id;
  const drawRuns = () => {
    render($('[data-runs]', root), runsList.length ? html`<table class="table interactive"><thead><tr><th>Run</th><th>Status</th><th>Result</th><th>Target</th><th>By</th><th class="num">Duration</th><th>When</th></tr></thead><tbody>
      ${runsList.map((r) => html`<tr data-href="#/runs/${r.id}"><td><div class="col" style="gap:0"><span class="label-lg truncate" style="max-width:260px">${r.label}</span><span class="mono-sm muted">${r.id}</span></div></td><td>${runBadge(r)}</td>
        <td style="min-width:120px">${resultBar(r.counts)}<span class="muted body-sm">${r.counts.passed}/${r.total || 0} passed</span></td><td class="truncate" style="max-width:160px">${(r.projects ?? []).join(', ')}</td><td>${r.actor ?? '–'}</td><td class="num">${fmtMs(r.durationMs)}</td><td>${fmtAgo(r.createdAt)}</td></tr>`)}</tbody></table>`
      : empty('play_circle', 'No runs yet', 'Configure a run on the left and press Run.'));
    const lr = runsList.find((r) => r.id === live);
    const box = $('[data-live]', root);
    box.hidden = !lr;
    if (lr) render(box, html`<div class="row gap-md"><span class="spinner" ${['queued', 'running'].includes(lr.status) ? '' : 'hidden'}></span><div class="col grow" style="gap:2px"><span class="label-lg">${lr.label}</span>
        <span class="muted body-sm">${lr.status === 'queued' ? 'Queued' : lr.total ? `${lr.counts.passed + lr.counts.failed + lr.counts.flaky + lr.counts.skipped} of ${lr.total} done` : 'Generating specs from features…'} · ${fmtMs(lr.durationMs)}</span></div>${runBadge(lr)}<a class="btn sm" href="#/runs/${lr.id}">${icon('open_in_new', 'sm')} Live view</a></div>
      <div style="margin-top:8px">${resultBar(lr.counts)}</div>`);
    const latest = runsList[0];
    $('[data-next]', root).hidden = !(latest && latest.status === 'passed');
  };
  drawRuns();
  on(root, 'click', 'tr[data-href]', (_e, tr) => ctx.navigate(tr.dataset.href.slice(1)));

  const off = onSocket((m) => {
    if (m.channel !== 'global' || m.event?.type !== 'run:summary') return;
    const r = m.event.run;
    const i = runsList.findIndex((x) => x.id === r.id);
    if (i < 0) return;
    runsList[i] = r;
    drawRuns();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = formValues(form);
    const body = {
      approvedOnly: !!v.approvedOnly, workers: Number(v.workers), retries: Number(v.retries), trace: v.trace, headed: !!v.headed,
      types: scope === 'types' ? v.types ?? [] : [], tcIds: scope === 'cases' ? v.tcIds ?? [] : [],
      ...(mobile ? { buildId: v.buildId, targets: v.targets ?? [] } : { envId: v.envId || undefined, browsers: v.browsers ?? [], devices: v.devices ?? [] }),
    };
    if (scope === 'types' && !body.types.length) return toast('Pick at least one type of testing.', 'warning');
    if (scope === 'cases' && !body.tcIds.length) return toast('Pick at least one test case.', 'warning');
    if (gate && !gate.validation?.ok && !(await confirmDialog('Run without a passing validation?', 'The Test validator has not passed for the current scenarios. Undefined steps or syntax errors will fail the run at generation.', { confirmLabel: 'Run anyway', danger: false }))) return;
    await busy($('button[type=submit]', form), async () => {
      const r = await api(pp('/runs'), { method: 'POST', body });
      live = r.id;
      runsList = await api(pp('/runs?limit=30'));
      drawRuns();
    }, 'Run started');
  });

  return () => off();
}
