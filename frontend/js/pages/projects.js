// All projects the user can open. Admins create/delete here.
import { api, html, icon, render, on, confirmDialog, busy, fmtAgo, empty } from '../lib.js';
import { state, setProject, dropProject, can } from '../state.js';
import { TOOLS } from './project-wizard.js';

const PIC = { web: 'language', android: 'android', ios: 'phone_iphone' };

export default async function projects(root, ctx) {
  const draw = () => render(root, html`${ctx.head('Projects', `${state.projects.length} project(s) you can access`, can('admin') ? html`<a class="btn primary" href="#/projects/new">${icon('add', 'sm')} New project</a>` : '')}
    ${state.projects.length ? html`<div class="grid g3">${state.projects.map((p) => html`<div class="card interactive ${p.id === state.project?.id ? 'selected' : ''}" data-open="${p.id}">
      <div class="card-body col gap-sm"><div class="row"><span class="brand-mark">${icon(PIC[p.platforms[0]])}</span><div class="col grow" style="gap:0"><span class="h-sm truncate">${p.name}</span><span class="muted mono-sm">${p.key} · ${p.id}</span></div>
        ${p.id === state.project?.id ? html`<span class="badge pass">ACTIVE</span>` : ''}</div>
        <div class="row wrap gap-xs">${p.platforms.map((x) => html`<span class="chip">${icon(PIC[x], 'sm')}${x === 'ios' ? 'iOS' : x[0].toUpperCase() + x.slice(1)}</span>`)}<span class="chip">${TOOLS[p.tool]?.name ?? p.tool}</span>${p.bdd ? html`<span class="chip">Cucumber</span>` : ''}</div>
        <span class="muted body-sm truncate">${p.description || (p.baseUrl || p.app?.androidPackage || p.app?.iosBundleId || '')}</span></div>
      <div class="card-foot"><span class="muted mono-sm grow">created ${fmtAgo(p.createdAt)} by ${p.createdBy}</span>
        ${can('admin') ? html`<button class="btn ghost sm icon-only" data-del="${p.id}" aria-label="Delete ${p.name}" title="Delete project">${icon('delete', 'sm')}</button>` : ''}</div></div>`)}</div>`
    : empty('folder_off', 'No projects yet', can('admin') ? 'Create a project to start testing.' : 'An admin has not given you access to any project yet.')}`);
  draw();
  on(root, 'click', '[data-open]', (e, el) => {
    if (e.target.closest('[data-del]')) return;
    setProject(el.dataset.open);
    ctx.navigate('/dashboard');
  });
  on(root, 'click', '[data-del]', async (_e, el) => {
    const p = state.projects.find((x) => x.id === el.dataset.del);
    if (!(await confirmDialog(`Delete ${p.name}?`, 'The project disappears for everyone. Runs and reports already on disk are kept, but no longer listed.', { confirmLabel: 'Delete project' }))) return;
    if (await busy(el, () => api(`/projects/${p.id}`, { method: 'DELETE' }), 'Project deleted')) { dropProject(p.id); draw(); }
  });
}
