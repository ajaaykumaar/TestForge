// Step 2: the Test validator. Fast checks per feature (syntax, structure & tags, content, step bindings) and
// deep project checks (step-definition code, bddgen generation, Playwright discovery). A passing deep run unlocks Raise PR.
import { $, api, html, icon, render, on, busy, empty, fmtAgo, fmtMs, esc, raw, toast } from '../lib.js';
import { state, pp, can } from '../state.js';
import { workflowBar, PLATFORM_LABEL, wfBase } from '../components/workflow.js';
import { checksView } from '../components/tc-editor.js';

export default async function validate(root, ctx) {
  ctx.fill();
  const platform = ctx.params.platform;
  const p = state.project;
  const [{ features }, { runs: history }] = await Promise.all([api(pp('/bdd/features')), api(pp('/bdd/validations')).catch(() => ({ runs: [] }))]);
  let result = history[0] ?? null;
  let selected = ctx.query.file || result?.features.find((f) => !f.ok)?.file || features[0]?.file;

  render(root, html`${ctx.head(`${PLATFORM_LABEL[platform]} · Validate test cases & scripts`, 'The Test validator checks every scenario and step definition before anything runs or reaches a pull request.',
      can('run') ? html`<label class="check" title="Step code (TypeScript), generation (bddgen) and discovery (playwright --list). Takes a few seconds."><input type="checkbox" data-deep checked> Deep checks</label><button class="btn primary" data-run>${icon('fact_check', 'sm')} Run validator</button>` : '')}
    ${workflowBar(platform, 'validate')}
    <div class="row gap-md" data-kpis style="margin-bottom:12px"></div>
    <div class="split grow" style="grid-template-columns:minmax(300px,380px) minmax(0,1fr)">
      <section class="card"><div class="card-head">${icon('description', 'sm')}<span class="h-sm grow">Feature files</span><span class="muted label-md">${features.length}</span></div>
        <div class="card-body flush scroll grow" data-list></div>
        <div class="card-body" data-project style="border-top:1px solid var(--outline-variant)"></div></section>
      <section class="card" data-detail></section>
    </div>`);

  const featureResult = (file) => result?.features.find((f) => f.file === file);

  const drawKpis = () => {
    const errs = result ? result.features.reduce((n, f) => n + f.errors, 0) + (result.project?.checks ?? []).reduce((n, c) => n + c.issues.filter((i) => i.level === 'error').length, 0) : null;
    const warns = result ? result.features.reduce((n, f) => n + f.warnings, 0) : null;
    const kpi = (label, value, cls = '', sub = '') => html`<div class="card kpi grow"><span class="label">${label}</span><span class="value ${cls}">${value}</span>${sub ? html`<span class="delta">${sub}</span>` : ''}</div>`;
    render($('[data-kpis]', root), html`
      ${kpi('Status', result ? (result.ok ? 'Ready' : 'Needs fixes') : 'Not run', result ? (result.ok ? 'ok' : 'err') : 'muted', result ? `${result.deep ? 'Deep' : 'Fast'} · ${fmtAgo(result.at)} by ${result.by}` : 'Run the validator')}
      ${kpi('Scenarios', features.reduce((n, f) => n + f.scenarios, 0), '', `${features.length} feature file${features.length === 1 ? '' : 's'}`)}
      ${kpi('Errors', errs ?? '–', errs ? 'err' : '', 'Block execution and PR')}
      ${kpi('Warnings', warns ?? '–', warns ? 'warn' : '', 'Fix when you can')}
      ${kpi('Discovered tests', result?.project?.tests ?? '–', '', 'playwright --list')}`);
  };

  const drawList = () => {
    render($('[data-list]', root), features.length ? html`<div class="list">${features.map((f) => {
      const r = featureResult(f.file);
      const st = !r ? ['radio_button_unchecked', 'muted', 'Not validated'] : !r.ok ? ['cancel', 'err', `${r.errors} error${r.errors === 1 ? '' : 's'}`] : r.warnings ? ['warning', 'warn', `${r.warnings} warning${r.warnings === 1 ? '' : 's'}`] : ['check_circle', 'ok', 'Passed'];
      return html`<button data-file="${f.file}" class="list-item ${f.file === selected ? 'selected' : ''}">${icon(st[0], `sm ${st[1]}`)}
        <div class="col grow" style="gap:0;min-width:0"><span class="label-lg truncate">${f.name}</span><span class="muted body-sm truncate">${f.scenarios} scenario${f.scenarios === 1 ? '' : 's'} · ${st[2]}</span></div></button>`;
    })}</div>` : empty('description', 'No feature files', 'Generate or approve automated test cases first.', html`<a class="btn" href="#${wfBase(platform)}/generate">Generate</a>`));
    const proj = result?.project;
    render($('[data-project]', root), proj ? html`<div class="label-md muted" style="margin-bottom:6px">Project checks</div>${checksView(proj)}`
      : html`<div class="muted body-sm">${icon('info', 'sm')} Deep checks (step code, generation, discovery) run with <b>Deep checks</b> on.</div>`);
  };

  const drawDetail = async () => {
    const box = $('[data-detail]', root);
    if (!selected) { render(box, html`<div class="card-body grow">${empty('fact_check', 'Nothing to validate')}</div>`); return; }
    const f = features.find((x) => x.file === selected);
    const r = featureResult(selected);
    render(box, html`<div class="card-head">${icon('description', 'sm')}<span class="h-sm grow truncate">${f?.name ?? selected}</span><span class="mono-sm muted truncate">${selected}</span></div><div class="card-body grow">${raw('<div class="spinner"></div>')}</div>`);
    let text = '';
    try { text = (await api(pp(`/bdd/file?path=${encodeURIComponent(selected)}`))).text; } catch (e) { text = `# ${e.message}`; }
    const issueLines = new Map();
    for (const c of r?.checks ?? []) for (const i of c.issues) if (i.line) issueLines.set(i.line, i.level === 'error' ? 'err' : (issueLines.get(i.line) ?? 'warn'));
    const src = text.split('\n').map((l, i) => {
      const cls = issueLines.get(i + 1);
      return `<div class="row top" style="gap:10px${cls ? `;background:var(--${cls === 'err' ? 'error' : 'warning'}-container, transparent)` : ''}"><span class="muted" style="width:28px;text-align:right;flex:none">${i + 1}</span><span style="white-space:pre-wrap">${esc(l) || ' '}</span></div>`;
    }).join('');
    const tcIds = [...new Set([...text.matchAll(/@([A-Z][A-Z0-9]*-TC-\d+)/g)].map((m) => m[1]))];
    render(box, html`<div class="card-head">${icon('description', 'sm')}<span class="h-sm grow truncate">${f?.name ?? selected}</span>
        <a class="btn sm" href="#/repository?feature=${encodeURIComponent(f?.name ?? '')}">${icon('edit', 'sm')} Edit cases</a></div>
      <div class="split grow" style="grid-template-columns:minmax(0,1fr) minmax(260px,340px);gap:0">
        <div class="scroll mono-sm" style="padding:12px 16px;border-right:1px solid var(--outline-variant)">${raw(src)}</div>
        <div class="scroll" style="padding:12px 16px">${r ? checksView(r) : html`<div class="muted body-sm">Not validated yet. Run the validator.</div>`}
          ${tcIds.length ? html`<div class="label-md muted" style="margin:14px 0 6px">Test cases</div><div class="row wrap gap-xs">${tcIds.map((id) => html`<span class="chip mono-sm">${id}</span>`)}</div>` : ''}</div>
      </div>
      <div class="card-foot"><span class="muted body-sm grow">Scenarios are generated from the test repository. Edit the cases, not this file.</span>
        ${result?.ok ? html`<a class="btn primary" href="#${wfBase(platform)}/execute">${icon('play_circle', 'sm')} Continue to execute</a>` : ''}</div>`);
  };

  const drawAll = () => { drawKpis(); drawList(); drawDetail(); };
  drawAll();

  on(root, 'click', '[data-file]', (_e, b) => { selected = b.dataset.file; drawList(); drawDetail(); });
  on(root, 'click', '[data-run]', (_e, b) => busy(b, async () => {
    await api(pp('/testcases/sync'), { method: 'POST' }).catch(() => null);
    const fresh = await api(pp('/bdd/features'));
    features.splice(0, features.length, ...fresh.features);
    result = await api(pp('/bdd/validate-all'), { method: 'POST', body: { deep: $('[data-deep]', root).checked } });
    if (!features.some((f) => f.file === selected)) selected = features[0]?.file;
    if (!result.ok) selected = result.features.find((f) => !f.ok)?.file ?? selected;
    drawAll();
    if (result.ok) toast(`Validator passed in ${fmtMs(result.durationMs)}. Ready to execute.`, 'success');
    else toast('The validator found errors. Fix the highlighted cases and run it again.', 'error');
  }));
}
