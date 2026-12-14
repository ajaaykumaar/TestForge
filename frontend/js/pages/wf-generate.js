// Step 1 — Generate test cases (web, Android or iOS): from stories, from a requirement document, or by type of testing.
import { $, $$, api, html, icon, render, on, busy, badge, empty, fmtAgo, formValues, toast } from '../lib.js';
import { state, pp, can } from '../state.js';
import { workflowBar, PLATFORM_LABEL, wfBase } from '../components/workflow.js';
import { openCaseEditor } from '../components/tc-editor.js';
import { TYPE_LABEL } from './project-wizard.js';

export default async function generate(root, ctx) {
  ctx.fill();
  const platform = ctx.params.platform;
  const p = state.project;
  const [providers, work, plans] = await Promise.all([
    api('/ai/providers').catch(() => []), api('/workitems').catch(() => ({ stories: [] })), api('/testplans').catch(() => []),
  ]);
  const ready = providers.filter((x) => x.ready);
  let tab = ctx.query.mode || 'story';
  let lastBatch = [];

  render(root, html`${ctx.head(`${PLATFORM_LABEL[platform]} · Generate test cases`, `AI writes manual steps and Cucumber scenarios against ${p.name}'s step catalogue. Every case starts as a draft for review.`)}
    ${workflowBar(platform, 'generate')}
    ${ready.length ? '' : html`<div class="callout warning" style="margin-bottom:12px">${icon('warning')}<span class="grow">No AI account is connected. Connect Claude, Copilot, Gemini, Grok or another provider to generate automated cases. Documents can still be turned into manual cases.</span><a class="btn sm" href="#/settings/ai">Connect AI</a></div>`}
    <div class="split grow" style="grid-template-columns:minmax(380px,460px) minmax(0,1fr)">
      <form class="card" novalidate><div class="tabs" role="tablist" style="padding:0 8px">
          ${[['story', 'From stories', 'view_kanban'], ['document', 'From a document', 'description'], ['area', 'By type of testing', 'category']].map(([id, l, ic]) => html`<button type="button" role="tab" data-tab="${id}" aria-selected="${tab === id}">${icon(ic, 'sm')}${l}</button>`)}</div>
        <div class="card-body scroll grow col gap-md" data-src></div>
        <div class="card-body col gap-md" style="border-top:1px solid var(--outline-variant)">
          <div class="field"><span class="label">Types of testing</span><div class="row wrap gap-md">${p.testTypes.map((t) => html`<label class="check"><input type="checkbox" name="types[]" value="${t}" ${['story', 'regression'].includes(t) ? 'checked' : ''}> ${TYPE_LABEL[t] ?? t}</label>`)}</div></div>
          <div class="grid g3"><div class="field"><label>Max cases</label><input class="input" type="number" name="maxCases" value="15" min="1" max="60"></div>
            <div class="field"><label>Feature / module</label><input class="input" name="feature" placeholder="auto"></div>
            <div class="field"><label>AI provider</label><select class="select" name="provider"><option value="">Default</option>${ready.map((x) => html`<option value="${x.id}">${x.name}</option>`)}</select></div></div>
        </div>
        <div class="card-foot"><span class="muted body-sm grow">Platform: <b>${PLATFORM_LABEL[platform]}</b> · ${p.bdd ? 'Cucumber BDD' : 'specs'}</span>${can('run') ? html`<button class="btn primary" type="submit" data-go>${icon('auto_awesome', 'sm')} Generate</button>` : ''}</div></form>
      <section class="card"><div class="card-head">${icon('inventory_2', 'sm')}<span class="h-sm grow">Generated in this session</span><a class="label-md" href="#/repository?status=draft">Review all drafts</a></div>
        <div class="card-body flush scroll grow" data-out>${empty('auto_awesome', 'Nothing generated yet', 'Pick a source on the left and generate. Then review, approve and continue to validation.')}</div>
        <div class="card-foot" data-next hidden><span class="muted body-sm grow">Next: run the Test validator on the generated scenarios.</span><a class="btn primary" href="#${wfBase(platform)}/validate">${icon('fact_check', 'sm')} Validate</a></div></section>
    </div>`);
  const form = $('form', root);
  const stories = (work.stories ?? []).filter((s) => !s.project || s.project === p.id);

  const drawSource = () => {
    $$('[data-tab]', root).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    const box = $('[data-src]', root);
    if (tab === 'story') render(box, stories.length
      ? html`<div class="input-icon">${icon('search', 'sm')}<input class="input" placeholder="Filter stories" data-sq></div><div class="list card" style="max-height:none">${stories.map((s) => html`<label class="list-item" data-story-row><input type="checkbox" name="storyKeys[]" value="${s.key}" ${ctx.query.story === s.key ? 'checked' : ''}>
          <div class="col grow" style="gap:0"><span class="row gap-xs"><b class="mono-sm">${s.key}</b>${s.epic ? html`<span class="muted label-sm">${s.epic}</span>` : ''}</span><span class="body-sm truncate">${s.title ?? '(untitled)'}</span></div>${s.criteria ? html`<span class="badge info" title="Has acceptance criteria">AC</span>` : ''}</label>`)}</div>`
      : empty('view_kanban', 'No stories imported', 'Link Jira or GitHub and import epics and stories from the Backlog.', html`<a class="btn" href="#/backlog">Open backlog</a>`));
    else if (tab === 'document') render(box, html`<div class="field"><label>Requirement document</label><select class="select" name="testPlanId"><option value="">Choose an analysed document…</option>${plans.map((d) => html`<option value="${d.id}" ${ctx.query.plan === d.id ? 'selected' : ''}>${d.doc} · ${d.requirements} reqs · ${fmtAgo(d.createdAt)}</option>`)}</select><span class="hint">Upload new PRD / BRD / FRD files on the <a href="#/documents">Documents</a> page.</span></div>
      <div class="field"><label>…or paste requirements</label><textarea class="textarea" name="text" rows="8" placeholder="As a shopper I can apply one promo code per order…"></textarea></div>
      ${ready.length ? '' : html`<label class="check"><input type="checkbox" name="manualOnly" checked disabled> Create manual cases (rules-based, no AI)</label>`}`);
    else render(box, html`<div class="field"><label>Area / feature under test *</label><textarea class="textarea" name="text" rows="8" placeholder="Checkout: cart review, promo codes, shipping options, card payment with 3-D Secure, order confirmation email.">${ctx.query.text ?? ''}</textarea><span class="hint">Pick Smoke, Sanity or Regression below to control depth.</span></div>`);
  };
  drawSource();
  on(root, 'click', '[data-tab]', (_e, b) => { tab = b.dataset.tab; drawSource(); });
  on(root, 'input', '[data-sq]', (e) => { const q = e.target.value.toLowerCase(); $$('[data-story-row]', root).forEach((r) => { r.hidden = !r.textContent.toLowerCase().includes(q); }); });

  const drawOut = () => render($('[data-out]', root), html`<table class="table interactive"><thead><tr><th>ID</th><th>Title</th><th>Type</th><th>Priority</th><th>Steps</th><th>Status</th></tr></thead><tbody>
    ${lastBatch.map((c) => html`<tr data-id="${c.id}"><td class="mono-sm">${c.id}</td><td class="truncate" style="max-width:340px">${c.title}</td><td>${TYPE_LABEL[c.type] ?? c.type}</td><td>${c.priority}</td><td class="num">${c.gherkin.length || c.steps.length}</td><td>${badge(c.status)}</td></tr>`)}</tbody></table>`);
  on(root, 'click', '[data-out] tr[data-id]', (_e, tr) => openCaseEditor(lastBatch.find((c) => c.id === tr.dataset.id), { onSaved: (c) => { lastBatch = lastBatch.map((x) => (x.id === c.id ? c : x)); drawOut(); } }));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = formValues(form);
    const types = v.types ?? [];
    if (!types.length) return toast('Choose at least one type of testing.', 'warning');
    const base = { types, maxCases: v.maxCases, feature: v.feature || undefined, provider: v.provider || undefined, platforms: platform === 'web' ? ['web'] : [platform] };
    let call;
    if (tab === 'story') { if (!v.storyKeys?.length) return toast('Select at least one story.', 'warning'); call = () => api(pp('/testcases/generate'), { method: 'POST', body: { ...base, mode: 'story', storyKeys: v.storyKeys } }); }
    else if (tab === 'document') {
      if (!v.testPlanId && !v.text?.trim()) return toast('Choose a document or paste requirements.', 'warning');
      call = ready.length ? () => api(pp('/testcases/generate'), { method: 'POST', body: { ...base, mode: 'document', testPlanId: v.testPlanId || undefined, text: v.text } })
        : () => (v.testPlanId ? api(pp('/testcases/from-plan'), { method: 'POST', body: { testPlanId: v.testPlanId, feature: v.feature, platforms: base.platforms } }) : Promise.reject(new Error('Without an AI account, choose an analysed document.')));
    } else { if (!v.text?.trim()) return toast('Describe the area to test.', 'warning'); call = () => api(pp('/testcases/generate'), { method: 'POST', body: { ...base, mode: 'area', text: v.text } }); }
    render($('[data-out]', root), html`<div class="empty"><span class="spinner"></span><div class="h-sm">Designing test cases…</div><div class="body-sm">The AI drafts cases, the validator checks every step, and unbound steps get one repair round. This takes 20–90 seconds.</div></div>`);
    const r = await busy($('[data-go]', root), call);
    if (!r) { render($('[data-out]', root), empty('error', 'Generation failed', 'See the message above, adjust the input and try again.')); return; }
    lastBatch = [...r.created, ...lastBatch];
    drawOut();
    $('[data-next]', root).hidden = false;
    toast(`${r.created.length} test case(s) created${r.provider ? ` by ${r.provider}` : ''}${r.unresolved ? ` · ${r.unresolved} step issue(s) to fix in validation` : ''}`, r.unresolved ? 'warning' : 'success', 6000);
    for (const n of r.notes ?? []) toast(n, 'info', 8000);
  });
}
