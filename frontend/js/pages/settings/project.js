// Project settings: everything chosen in the wizard except the app type (fixed once created).
import { $, api, html, icon, render, formValues, busy } from '../../lib.js';
import { state, putProject } from '../../state.js';
import { TOOLS, TYPE_LABEL } from '../project-wizard.js';

export default async function projectSettings(el) {
  const p = state.project;
  const meta = await api('/projects/meta');
  const mobile = !p.platforms.includes('web');
  const tools = mobile ? meta.mobileTools : meta.webTools;
  render(el, html`<form class="grid g2" style="max-width:1080px" novalidate>
    <section class="card"><div class="card-head">${icon('badge', 'sm')}<span class="h-sm">General</span></div><div class="card-body grid g2">
      <div class="field"><label>Name</label><input class="input" name="name" value="${p.name}" required></div>
      <div class="field"><label>Key</label><input class="input mono" name="key" value="${p.key}" maxlength="10"></div>
      <div class="field" style="grid-column:1/-1"><label>Description</label><textarea class="textarea" rows="2" name="description">${p.description}</textarea></div>
      <div class="field"><label>Type of app</label><input class="input" disabled value="${p.platforms.map((x) => (x === 'ios' ? 'iOS' : x[0].toUpperCase() + x.slice(1))).join(' + ')}"><span class="hint">Fixed after creation.</span></div>
      ${mobile ? html`<div class="field"><label>Platforms</label><div class="row gap-md" style="height:32px">${['android', 'ios'].map((x) => html`<label class="check"><input type="checkbox" name="platforms[]" value="${x}" ${p.platforms.includes(x) ? 'checked' : ''}> ${x === 'ios' ? 'iOS' : 'Android'}</label>`)}</div></div>`
      : html`<div class="field"><label>Base URL</label><input class="input mono" name="baseUrl" value="${p.baseUrl}"></div>`}
    </div></section>
    <section class="card"><div class="card-head">${icon('build', 'sm')}<span class="h-sm">Tools & framework</span></div><div class="card-body grid g2">
      <div class="field"><label>Automation tool</label><select class="select" name="tool">${tools.map((t) => html`<option value="${t}" ${t === p.tool ? 'selected' : ''}>${TOOLS[t].name}</option>`)}</select>${mobile ? html`<span class="hint">Mobile projects use Appium.</span>` : ''}</div>
      <div class="field"><label>Language</label><select class="select" name="language">${(meta.languages[p.tool] || []).map((l) => html`<option value="${l}" ${l === p.language ? 'selected' : ''}>${l === 'java' ? 'Java' : 'TypeScript'}</option>`)}</select></div>
      <label class="row" style="grid-column:1/-1;justify-content:space-between"><span class="col" style="gap:0"><span class="label-lg">Cucumber BDD</span><span class="muted body-sm">Gherkin feature files + step definitions</span></span><span class="switch"><input type="checkbox" name="bdd" ${p.bdd ? 'checked' : ''}><span></span></span></label>
      ${mobile && p.platforms.includes('android') ? html`<div class="field"><label>Android package</label><input class="input mono" name="androidPackage" value="${p.app.androidPackage ?? ''}"></div><div class="field"><label>Android activity</label><input class="input mono" name="androidActivity" value="${p.app.androidActivity ?? ''}" placeholder=".MainActivity"></div>` : ''}
      ${mobile && p.platforms.includes('ios') ? html`<div class="field"><label>iOS bundle id</label><input class="input mono" name="iosBundleId" value="${p.app.iosBundleId ?? ''}"></div>` : ''}
    </div></section>
    <section class="card"><div class="card-head">${icon('category', 'sm')}<span class="h-sm">Types of testing</span></div><div class="card-body row wrap gap-md">
      ${meta.testTypes.map((t) => html`<label class="check"><input type="checkbox" name="testTypes[]" value="${t}" ${p.testTypes.includes(t) ? 'checked' : ''}> ${TYPE_LABEL[t] ?? t}</label>`)}</div></section>
    <section class="card"><div class="card-head">${icon('hub', 'sm')}<span class="h-sm">Board & repository</span></div><div class="card-body grid g2">
      <div class="field"><label>Board</label><select class="select" name="trackerKind"><option value="">None</option><option value="jira" ${p.tracker.kind === 'jira' ? 'selected' : ''}>Jira</option><option value="github-issues" ${p.tracker.kind === 'github-issues' ? 'selected' : ''}>GitHub Issues</option></select></div>
      <div class="field"><label>Jira project key / GitHub repo</label><input class="input mono" name="trackerRef" value="${p.tracker.projectKey ?? p.tracker.repo ?? ''}"></div>
      <div class="field"><label>Code repository (PRs)</label><input class="input mono" name="repoName" value="${p.repo.name ?? ''}" placeholder="owner/repo"></div>
      <div class="field"><label>Base branch</label><input class="input mono" name="baseBranch" value="${p.repo.baseBranch ?? ''}" placeholder="main"></div>
    </div></section>
    <div class="row" style="grid-column:1/-1"><span class="spacer"></span><button class="btn primary" type="submit">${icon('save', 'sm')} Save project</button></div></form>`);
  const form = $('form', el);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = formValues(form);
    const body = {
      name: v.name, key: v.key, description: v.description, tool: v.tool, language: v.language, bdd: v.bdd, testTypes: v.testTypes,
      ...(mobile ? { platforms: v.platforms, app: { androidPackage: v.androidPackage, androidActivity: v.androidActivity, iosBundleId: v.iosBundleId } } : { baseUrl: v.baseUrl }),
      tracker: v.trackerKind ? { kind: v.trackerKind, ...(v.trackerKind === 'jira' ? { projectKey: v.trackerRef } : { repo: v.trackerRef }) } : {},
      repo: { name: v.repoName || undefined, baseBranch: v.baseBranch || undefined },
    };
    const r = await busy($('[type=submit]', form), () => api(`/projects/${p.id}`, { method: 'PATCH', body }), 'Project saved');
    if (r) putProject(r);
  });
}
