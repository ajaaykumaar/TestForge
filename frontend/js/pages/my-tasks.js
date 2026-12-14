// My tasks: everything waiting on the signed-in QA in this project: assigned stories, cases to review,
// manual cases not yet executed and open defects they own or reported. Four panels, no page scroll.
import { api, html, icon, render, empty, badge } from '../lib.js';
import { state, pp } from '../state.js';
import { wfBase } from '../components/workflow.js';

const SEV = { critical: 'fail', major: 'fail', minor: 'flaky', trivial: '' };

export default async function myTasks(root, ctx) {
  ctx.fill();
  const d = await api(pp('/my-tasks'));
  const base = wfBase(state.project.platforms[0]);
  const panel = (title, ic, count, body, link) => html`<section class="card" style="min-height:0;display:flex;flex-direction:column">
    <div class="card-head">${icon(ic, 'sm')}<span class="h-sm grow">${title}</span>${badge(String(count), count ? 'info' : '')}${link ? html`<a class="btn sm ghost" href="#${link[0]}">${link[1]}</a>` : ''}</div>
    <div class="card-body flush scroll grow">${body}</div></section>`;

  render(root, html`${ctx.head('My tasks', `Work assigned to ${d.me.name} in ${state.project.name}.`)}
    <div class="grid g2 grow" style="min-height:0;grid-template-rows:1fr 1fr">
      ${panel('Assigned stories', 'view_kanban', d.stories.length, d.stories.length ? html`<div class="list">${d.stories.map((s) => html`<div class="list-item">
          <span class="grow col" style="gap:0"><span class="mono-sm">${s.url ? html`<a href="${s.url}" target="_blank" rel="noopener">${s.key}</a>` : s.key}${s.status ? html` · <span class="muted">${s.status}</span>` : ''}${s.dueAt ? html` · <span class="muted">due ${new Date(s.dueAt).toLocaleDateString()}</span>` : ''}</span><span class="truncate body-sm">${s.title}</span></span>
          ${s.cases ? html`<span class="label-sm muted">${s.done}/${s.cases} passed</span>` : html`<a class="btn sm" href="#${base}/generate?mode=story&story=${encodeURIComponent(s.key)}">${icon('auto_awesome', 'sm')} Generate</a>`}
          <a class="btn sm ghost" href="#/traceability?tab=signoff&q=${encodeURIComponent(s.key)}" title="Sign-off">${icon('task_alt', 'sm')}</a></div>`)}</div>`
        : empty('view_kanban', 'No stories assigned', 'Stories assigned to you on the board, or by an admin, show here.'), ['/backlog', 'Backlog'])}
      ${panel('Cases to review', 'rate_review', d.review.length, d.review.length ? html`<div class="list">${d.review.map((c) => html`<a class="list-item" href="#/repository?id=${c.id}"><span class="mono-sm">${c.id}</span><span class="grow truncate body-sm">${c.title}</span>${badge(c.status, '')}</a>`)}</div>`
        : empty('rate_review', 'Nothing to review', 'Draft cases assigned to you show here.'), ['/repository?status=draft', 'Repository'])}
      ${panel('Manual cases to execute', 'touch_app', d.manual.length, d.manual.length ? html`<div class="list">${d.manual.map((c) => html`<a class="list-item" href="#/manual"><span class="mono-sm">${c.id}</span><span class="grow truncate body-sm">${c.title}</span><span class="chip">${c.type}</span></a>`)}</div>`
        : empty('touch_app', 'No manual cases pending'), ['/manual', 'Manual execution'])}
      ${panel('My defects', 'bug_report', d.defects.length, d.defects.length ? html`<div class="list">${d.defects.map((x) => html`<a class="list-item" href="#/defects"><span class="mono-sm">${x.id}</span><span class="grow truncate body-sm">${x.title}</span>${badge(x.severity, SEV[x.severity])}${badge(x.status, '')}${x.reportedByMe ? html`<span class="muted label-sm">reported</span>` : ''}</a>`)}</div>`
        : empty('bug_report', 'No open defects', 'Bugs assigned to you or reported by you show here.'), ['/defects', 'Defects'])}
    </div>`);
}
