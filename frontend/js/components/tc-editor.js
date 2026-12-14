// Test case editor drawer: manual view (steps/expected) + automated view (Gherkin) with live validation.
import { $, $$, api, html, icon, render, on, drawer, busy, debounce, badge, formValues, toast } from '../lib.js';
import { state, pp, can } from '../state.js';
import { TYPE_LABEL } from '../pages/project-wizard.js';

const PRIORITIES = ['Critical', 'High', 'Medium', 'Low'];
const STATUSES = ['draft', 'reviewed', 'approved', 'rejected', 'obsolete'];

/** Fast-validation result → compact checklist. Exported for the Validate page. */
export function checksView(v) {
  if (!v) return '';
  const ic = { pass: ['check_circle', 'ok'], fail: ['cancel', 'err'], warn: ['warning', 'warn'], skip: ['remove_circle', 'muted'] };
  return html`<div class="col gap-xs">${v.checks.map((c) => html`<div class="col" style="gap:2px"><div class="row gap-xs">${icon(ic[c.status][0], `sm ${ic[c.status][1]}`)}<span class="label-lg grow">${c.label}</span>${c.detail ? html`<span class="muted label-sm">${c.detail}</span>` : ''}</div>
    ${c.issues.slice(0, 8).map((i) => html`<div class="body-sm ${i.level === 'error' ? 'err' : 'warn'}" style="padding-left:22px;white-space:pre-wrap">${i.line ? html`<span class="mono-sm muted">L${i.line}</span> ` : ''}${i.message}</div>`)}
    ${c.issues.length > 8 ? html`<div class="muted body-sm" style="padding-left:22px">+${c.issues.length - 8} more</div>` : ''}</div>`)}</div>`;
}

/**
 * Opens the editor. tc = existing case or partial defaults for a new one. Resolves via onSaved(case).
 */
export function openCaseEditor(tc = {}, { onSaved } = {}) {
  const p = state.project;
  const isNew = !tc.id;
  const editable = can('run');
  let steps = (tc.steps?.length ? tc.steps : [{ action: '', expected: '' }]).map((s) => ({ ...s }));
  const stepRows = () => html`${steps.map((s, i) => html`<div class="row top gap-xs" data-row="${i}"><span class="mono-sm muted" style="width:18px;padding-top:8px">${i + 1}</span>
    <textarea class="textarea" rows="1" style="min-height:32px" data-step="action" placeholder="Action">${s.action}</textarea><textarea class="textarea" rows="1" style="min-height:32px" data-step="expected" placeholder="Expected result">${s.expected}</textarea>
    <button class="btn ghost icon-only sm" type="button" data-del-step="${i}" aria-label="Remove step">${icon('close', 'sm')}</button></div>`)}`;

  const d = drawer({
    wide: true,
    title: isNew ? 'New test case' : `${tc.id} · ${tc.title}`,
    subtitle: isNew ? p.name : `v${tc.version} · ${tc.source?.kind ?? 'manual'} · updated ${new Date(tc.updatedAt).toLocaleString()}`,
    body: html`<form class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;align-items:start" novalidate>
      <div class="col gap-md">
        <div class="field"><label>Title *</label><input class="input" name="title" value="${tc.title ?? ''}" required placeholder="Shopper applies a valid promo code at checkout"></div>
        <div class="grid g3"><div class="field"><label>Type</label><select class="select" name="type">${p.testTypes.concat(tc.type && !p.testTypes.includes(tc.type) ? [tc.type] : []).map((t) => html`<option value="${t}" ${t === (tc.type ?? 'regression') ? 'selected' : ''}>${TYPE_LABEL[t] ?? t}</option>`)}</select></div>
          <div class="field"><label>Priority</label><select class="select" name="priority">${PRIORITIES.map((x) => html`<option ${x === (tc.priority ?? 'Medium') ? 'selected' : ''}>${x}</option>`)}</select></div>
          <div class="field"><label>Status</label><select class="select" name="status">${STATUSES.map((x) => html`<option value="${x}" ${x === (tc.status ?? 'draft') ? 'selected' : ''}>${x[0].toUpperCase() + x.slice(1)}</option>`)}</select></div></div>
        <div class="grid g3"><div class="field"><label>Feature / module</label><input class="input" name="feature" value="${tc.feature ?? ''}" placeholder="Checkout"></div>
          <div class="field"><label>Story</label><input class="input mono" name="storyKey" value="${tc.storyKey ?? ''}" placeholder="SHOP-123"></div>
          <div class="field"><label>Automation</label><select class="select" name="automation">${[['automated', 'Automated'], ['manual', 'Manual'], ['not-automatable', 'Not automatable']].map(([v, l]) => html`<option value="${v}" ${v === (tc.automation ?? 'automated') ? 'selected' : ''}>${l}</option>`)}</select></div></div>
        ${p.platforms.length > 1 ? html`<div class="field"><span class="label">Platforms</span><div class="row gap-md">${p.platforms.map((x) => html`<label class="check"><input type="checkbox" name="platforms[]" value="${x}" ${(tc.platforms ?? p.platforms).includes(x) ? 'checked' : ''}> ${x === 'ios' ? 'iOS' : x[0].toUpperCase() + x.slice(1)}</label>`)}</div></div>` : ''}
        <div class="field"><label>Preconditions</label><textarea class="textarea" rows="2" name="preconditions">${tc.preconditions ?? ''}</textarea></div>
        <div class="field"><div class="row"><span class="label grow">Steps (manual execution)</span><button class="btn ghost sm" type="button" data-add-step>${icon('add', 'sm')} Step</button></div><div class="col gap-xs" data-steps>${stepRows()}</div></div>
        <div class="field"><label>Tags</label><input class="input mono" name="tags" value="${(tc.tags ?? []).join(', ')}" placeholder="negative, boundary"></div>
      </div>
      <div class="col gap-md">
        <div class="field"><div class="row"><label class="grow">Gherkin scenario (automation)</label><span class="muted label-sm">Given / When / Then using catalogue steps</span><button class="btn ghost sm" type="button" data-catalogue>${icon('menu_book', 'sm')} Steps</button></div>
          <textarea class="textarea mono" name="gherkin" rows="14" spellcheck="false" placeholder='Given I open the "/checkout" page&#10;When I fill "Promo code" with "SAVE10"&#10;And I click "Apply"&#10;Then I should see "10% off"'>${(tc.gherkin ?? []).join('\n')}</textarea></div>
        <section class="card"><div class="card-head">${icon('fact_check', 'sm')}<span class="h-sm grow">Validator</span><span data-vstate></span></div><div class="card-body scroll" style="max-height:320px" data-validation><span class="muted body-sm">Type a scenario to validate it.</span></div></section>
        ${tc.lastRun ? html`<div class="row body-sm muted">${icon('history', 'sm')} Last automated run ${badge(tc.lastRun.status)} <a href="#/runs/${tc.lastRun.runId}">${tc.lastRun.runId}</a></div>` : ''}
        ${tc.lastManual ? html`<div class="row body-sm muted">${icon('checklist', 'sm')} Last manual result ${badge(tc.lastManual.result)} by ${tc.lastManual.by}</div>` : ''}
      </div></form>`,
    foot: html`${!isNew && editable ? html`<button class="btn ghost" data-dup>${icon('content_copy', 'sm')} Duplicate</button>` : ''}<span class="spacer"></span><button class="btn ghost" data-cancel>Cancel</button>${editable ? html`<button class="btn primary" data-save>${icon('save', 'sm')} ${isNew ? 'Create test case' : 'Save changes'}</button>` : ''}`,
  });
  const el = d.el;
  const form = $('form', el);
  if (!editable) $$('input,select,textarea', form).forEach((x) => { x.disabled = true; });
  const readSteps = () => { steps = $$('[data-row]', form).map((r) => ({ action: $('[data-step=action]', r).value, expected: $('[data-step=expected]', r).value })); };
  const redrawSteps = () => render($('[data-steps]', form), stepRows());
  on(form, 'click', '[data-add-step]', () => { readSteps(); steps.push({ action: '', expected: '' }); redrawSteps(); $$('[data-step=action]', form).at(-1).focus(); });
  on(form, 'click', '[data-del-step]', (_e, b) => { readSteps(); steps.splice(+b.dataset.delStep, 1); if (!steps.length) steps.push({ action: '', expected: '' }); redrawSteps(); });
  $('[data-cancel]', el).onclick = d.close;

  const payload = () => {
    readSteps();
    const v = formValues(form);
    return {
      title: v.title, type: v.type, priority: v.priority, status: v.status, feature: v.feature, storyKey: v.storyKey, automation: v.automation, preconditions: v.preconditions,
      platforms: v.platforms ?? p.platforms, tags: (v.tags || '').split(',').map((t) => t.trim()).filter(Boolean),
      steps: steps.filter((s) => s.action.trim()), gherkin: v.gherkin.split('\n').filter((l) => l.trim()),
    };
  };
  const validate = debounce(async () => {
    const b = payload();
    const box = $('[data-validation]', el);
    if (!b.gherkin.length) { render(box, html`<span class="muted body-sm">${b.automation === 'automated' ? 'Add Gherkin steps to automate this case.' : 'Manual case: no scenario to validate.'}</span>`); render($('[data-vstate]', el), ''); return; }
    try {
      const v = await api(pp('/testcases/preview-validate'), { method: 'POST', body: { ...b, id: tc.id } });
      render(box, checksView(v));
      render($('[data-vstate]', el), v.ok ? badge(v.warnings ? `pass · ${v.warnings} warn` : 'pass', v.warnings ? 'flaky' : 'pass') : badge(`${v.errors} error${v.errors > 1 ? 's' : ''}`, 'fail'));
    } catch (e) { render(box, html`<div class="callout error">${icon('error')}<span>${e.message}</span></div>`); render($('[data-vstate]', el), ''); }
  }, 450);
  if (editable) { form.addEventListener('input', (e) => { if (e.target.name === 'gherkin' || e.target.name === 'title' || e.target.name === 'type') validate(); }); validate(); }

  $('[data-catalogue]', el).onclick = async () => {
    const { catalogue } = await api(pp('/bdd/steps'));
    const ta = form.elements.gherkin;
    const sub = drawer({ title: 'Step catalogue', subtitle: `${catalogue.length} steps available to ${p.name}`, body: html`<div class="input-icon">${icon('search', 'sm')}<input class="input" placeholder="Filter steps" data-q></div>
      <div class="list card" data-list>${catalogue.map((c, i) => html`<div class="list-item" data-i="${i}" title="Insert into scenario"><span class="badge" style="width:48px;justify-content:center">${c.keyword}</span><span class="mono-sm grow">${c.pattern}</span><span class="muted label-sm truncate" style="max-width:160px">${c.file.split('/').pop()}</span></div>`)}</div>` });
    $('[data-q]', sub.el).oninput = (e) => { const q = e.target.value.toLowerCase(); $$('[data-i]', sub.el).forEach((r) => { r.hidden = !r.textContent.toLowerCase().includes(q); }); };
    on(sub.el, 'click', '[data-i]', (_e, r) => {
      const c = catalogue[+r.dataset.i];
      const kw = c.keyword === 'Step' ? 'And' : c.keyword;
      const line = `${kw} ${c.pattern.replace(/\{string\}/g, '"…"').replace(/\{int\}/g, '1').replace(/\{word\}/g, 'button')}`;
      ta.value = (ta.value.trimEnd() ? ta.value.trimEnd() + '\n' : '') + line;
      sub.close(); ta.focus(); validate();
    });
  };
  const save = async (btn, asNew) => {
    const b = payload();
    const r = await busy(btn, () => (isNew || asNew ? api(pp('/testcases'), { method: 'POST', body: asNew ? { ...b, title: `${b.title} (copy)`, status: 'draft' } : b }) : api(pp(`/testcases/${tc.id}`), { method: 'PATCH', body: b })),
      (x) => `${x.id} ${isNew || asNew ? 'created' : 'saved'}`);
    if (r) { d.close(); onSaved?.(r); }
  };
  const saveBtn = $('[data-save]', el);
  if (saveBtn) saveBtn.onclick = () => save(saveBtn, false);
  const dup = $('[data-dup]', el);
  if (dup) dup.onclick = () => save(dup, true);
  setTimeout(() => form.elements.title.focus(), 50);
  return d;
}
export { toast };
