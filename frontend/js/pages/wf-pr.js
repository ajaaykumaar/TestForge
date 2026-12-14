// Step 4: Raise PR. Commits the project's feature files and step definitions to testforge/<project>/<slug>
// and opens (or updates) a pull request. Gated on a passing deep validation newer than every file.
import { $, api, html, icon, render, busy, fmtAgo, formValues, runBadge, resultBar } from '../lib.js';
import { state, pp, can } from '../state.js';
import { workflowBar, PLATFORM_LABEL, wfBase } from '../components/workflow.js';

export default async function raisePr(root, ctx) {
  ctx.fill();
  const platform = ctx.params.platform;
  const p = state.project;
  const d = await api(pp('/delivery'));
  const g = d.gate;
  const gh = d.github ?? {};
  const ghReady = !!gh.configured;

  const check = (ok, label, detail, action) => html`<div class="row top gap-sm" style="padding:10px 0;border-bottom:1px solid var(--outline-variant)">${icon(ok ? 'check_circle' : 'cancel', `sm ${ok ? 'ok' : 'err'}`)}
    <div class="col grow" style="gap:2px"><span class="label-lg">${label}</span><span class="muted body-sm">${detail}</span></div>${action ?? ''}</div>`;
  const v = g.validation;
  const lr = g.lastRun;

  render(root, html`${ctx.head(`${PLATFORM_LABEL[platform]} · Raise pull request`, 'Delivery happens through a pull request only. TestForge never pushes to the base branch.')}
    ${workflowBar(platform, 'pr')}
    <div class="split grow" style="grid-template-columns:minmax(0,1fr) minmax(360px,440px)">
      <section class="card"><div class="card-head">${icon('rule', 'sm')}<span class="h-sm grow">Quality gate</span>${g.ok ? html`<span class="badge pass">Ready</span>` : html`<span class="badge fail">Blocked</span>`}</div>
        <div class="card-body scroll grow">
          ${check(!!v?.ok && v.deep, 'Test validator passed (deep)', v ? `${v.ok ? 'Passed' : 'Failed'} ${fmtAgo(v.at)} by ${v.by} · ${v.features} feature(s), ${v.errors} error(s), ${v.warnings} warning(s)` : 'Not run yet', html`<a class="btn sm" href="#${wfBase(platform)}/validate">Validate</a>`)}
          ${check(!g.problems.some((x) => x.includes('changed after')), 'Validation is current', 'No feature or step file changed after the last validation')}
          ${check(g.files.length > 0, 'Files to deliver', `${g.files.filter((f) => f.endsWith('.feature')).length} feature file(s), ${g.files.filter((f) => f.endsWith('.ts')).length} step file(s)`)}
          ${check(ghReady, 'GitHub repository linked', ghReady ? `${gh.repo} · base ${gh.baseBranch}${gh.canPush === false ? ' · token cannot push' : ''}` : gh.error || 'Set the repository and a GITHUB_TOKEN secret', ghReady ? '' : html`<a class="btn sm" href="#/settings/integrations">Link GitHub</a>`)}
          <div class="row top gap-sm" style="padding:10px 0">${icon(lr ? (lr.status === 'passed' ? 'check_circle' : 'info') : 'info', `sm ${lr?.status === 'passed' ? 'ok' : 'muted'}`)}
            <div class="col grow" style="gap:4px"><span class="label-lg">Last run (informational)</span>${lr ? html`<span class="row gap-sm">${runBadge(lr)}<a class="body-sm" href="#/runs/${lr.id}">${lr.label}</a><span class="muted body-sm">${fmtAgo(lr.createdAt)}</span></span><div style="max-width:320px">${resultBar(lr.counts)}</div>` : html`<span class="muted body-sm">No run yet. <a href="#${wfBase(platform)}/execute">Execute</a> before asking for review.</span>`}</div></div>
          ${g.problems.length ? html`<div class="callout warning" style="margin-top:12px">${icon('warning')}<div class="col gap-xs grow">${g.problems.map((x) => html`<span>${x}</span>`)}</div></div>` : ''}
          <div class="label-md muted" style="margin:16px 0 6px">Files (${g.files.length}) → <span class="mono-sm">${d.root}/</span></div>
          <div class="col mono-sm" style="gap:2px">${g.files.map((f) => html`<span class="truncate">${f}</span>`)}</div>
        </div></section>
      <form class="card" novalidate><div class="card-head">${icon('merge', 'sm')}<span class="h-sm grow">Pull request</span></div>
        <div class="card-body scroll grow col gap-md">
          <div class="field"><label>Branch</label><div class="row gap-xs"><span class="mono-sm muted">testforge/${p.id}/</span><input class="input grow" name="slug" value="${d.suggestedBranch.split('/').pop()}" pattern="[a-z0-9-]+" required></div><span class="hint">Lower-case letters, digits and dashes. Re-using a branch updates its open PR.</span></div>
          <div class="field"><label>Title</label><input class="input" name="title" value="test(${p.key}): update ${p.name} test suite" maxlength="120"></div>
          <div class="field"><label>Notes for reviewers</label><textarea class="textarea" name="notes" rows="5" placeholder="What changed and why. Stories covered, known gaps."></textarea></div>
          <div class="field"><label>Reviewers</label><input class="input" name="reviewers" placeholder="GitHub usernames, comma separated"></div>
          <label class="check"><input type="checkbox" name="draft"> Open as draft</label>
          <div data-result></div>
        </div>
        <div class="card-foot"><span class="muted body-sm grow">${g.ok ? 'Gate passed.' : 'Resolve the gate first.'}</span>${can('run') ? html`<button class="btn primary" type="submit" ${g.ok && ghReady ? '' : 'disabled'}>${icon('merge', 'sm')} Raise PR</button>` : ''}</div></form>
    </div>`);

  const form = $('form', root);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = formValues(form);
    await busy($('button[type=submit]', form), async () => {
      const r = await api(pp('/delivery/pr'), { method: 'POST', body: { slug: val.slug, title: val.title, notes: val.notes, draft: !!val.draft, reviewers: String(val.reviewers || '').split(',').map((s) => s.trim()).filter(Boolean) } });
      render($('[data-result]', root), html`<div class="callout success">${icon('check_circle')}<div class="col gap-xs grow"><span>${r.pr.updated ? 'Updated' : 'Opened'} PR #${r.pr.number} from <span class="mono-sm">${r.branch}</span> (${r.files} files${r.commit.unchanged ? ', no changes since last commit' : ''}).</span>
        <a href="${r.pr.url}" target="_blank" rel="noopener">${icon('open_in_new', 'sm')} Open on GitHub</a></div></div>`);
    }, 'Pull request ready');
  });
}
