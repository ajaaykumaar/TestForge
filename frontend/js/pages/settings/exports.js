// Exports: test cases (Excel/CSV/Markdown/JSON/feature files), automation projects per tool, Postman collections.
import { $, api, html, icon, render, on, busy, download, formValues } from '../../lib.js';
import { state, pp } from '../../state.js';
import { TYPE_LABEL } from '../project-wizard.js';

export default async function exportsTab(el) {
  const p = state.project;
  const { targets } = await api(pp('/exports/targets'));
  render(el, html`<div class="grid" style="grid-template-columns:repeat(3,minmax(0,1fr));max-width:1280px">
    <section class="card"><div class="card-head">${icon('filter_alt', 'sm')}<span class="h-sm">Which test cases</span></div><form class="card-body col gap-md" data-filter>
      <div class="field"><span class="label">Status</span><div class="row wrap gap-md">${['draft', 'reviewed', 'approved'].map((s) => html`<label class="check"><input type="checkbox" name="status[]" value="${s}" ${s !== 'draft' ? 'checked' : ''}> ${s[0].toUpperCase() + s.slice(1)}</label>`)}</div></div>
      <div class="field"><span class="label">Types (none = all)</span><div class="row wrap gap-md">${p.testTypes.map((t) => html`<label class="check"><input type="checkbox" name="types[]" value="${t}"> ${TYPE_LABEL[t] ?? t}</label>`)}</div></div>
      <p class="muted body-sm" style="margin:0">Rejected and obsolete cases are never exported.</p></form></section>
    <section class="card"><div class="card-head">${icon('table_view', 'sm')}<span class="h-sm">Test cases</span></div><div class="card-body col gap-sm">
      ${[['xlsx', 'Excel workbook', 'table_view', 'Cases + summary sheet, filters, frozen header'], ['csv', 'CSV', 'csv', 'For Jira Xray, Zephyr, TestRail or TestLink import'], ['feature', 'Gherkin feature files (zip)', 'description', 'One .feature per feature/module'], ['md', 'Markdown', 'article', 'Readable document for reviews'], ['json', 'JSON', 'data_object', 'Full fidelity, for other tools']]
        .map(([f, l, ic, d]) => html`<button class="choice" data-cases="${f}" style="text-align:left;align-items:center;padding:10px">${icon(ic, 'info')}<span class="col grow" style="gap:0"><b class="label-lg">${l}</b><span class="muted body-sm">${d}</span></span>${icon('download', 'sm muted')}</button>`)}</div></section>
    <section class="card"><div class="card-head">${icon('code', 'sm')}<span class="h-sm">Test scripts & API</span></div><div class="card-body col gap-md">
      <div class="field"><label>Automation project</label><select class="select" data-target>${targets.map((t) => html`<option value="${t.id}" ${t.default ? 'selected' : ''}>${t.label}${t.default ? ' (project tool)' : ''}</option>`)}</select>
        <span class="hint">Runnable Cucumber project: feature files + step definitions for the chosen tool, config, README.</span></div>
      <button class="btn primary" data-scripts>${icon('folder_zip', 'sm')} Download test scripts</button>
      <hr class="divider">
      <div class="col gap-xs"><b class="label-lg">API collection</b><span class="muted body-sm">Postman v2.1 collection from API test cases (requests, headers, bodies, pm.test assertions). Import it into Postman, Insomnia, Bruno or run with Newman.</span></div>
      <button class="btn" data-postman>${icon('api', 'sm')} Download Postman collection</button>
      <div class="row gap-sm"><button class="btn ghost grow" data-tfapi>${icon('integration_instructions', 'sm')} TestForge API (Postman)</button><button class="btn ghost grow" data-oas>${icon('description', 'sm')} TestForge API (OpenAPI)</button></div>
    </div></section></div>`);
  const qs = () => {
    const v = formValues($('[data-filter]', el));
    return `status=${(v.status ?? []).join(',')}&types=${(v.types ?? []).join(',')}&drafts=${(v.status ?? []).includes('draft')}`;
  };
  on(el, 'click', '[data-cases]', (_e, b) => busy(b, () => download(pp(`/exports/cases?format=${b.dataset.cases}&${qs()}`)), 'Export downloaded'));
  $('[data-scripts]', el).onclick = (e) => busy(e.currentTarget, () => download(pp(`/exports/scripts?target=${$('[data-target]', el).value}&${qs()}`)), 'Scripts downloaded');
  $('[data-postman]', el).onclick = (e) => busy(e.currentTarget, () => download(pp(`/exports/postman?${qs()}`)), 'Collection downloaded');
  $('[data-tfapi]', el).onclick = (e) => busy(e.currentTarget, () => download('/openapi/postman.json', 'testforge-api.postman_collection.json'), 'Collection downloaded');
  $('[data-oas]', el).onclick = (e) => busy(e.currentTarget, () => download('/openapi.json', 'testforge-openapi.json'), 'OpenAPI downloaded');
}
