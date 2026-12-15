// Jira & GitHub: tracker boards (stories, bugs, sign-off), the GitHub repository PRs go to, and this project's
// board mapping. Tokens are stored as encrypted secrets; values are never sent back to the browser.
import { $, $$, api, html, icon, render, busy, badge, fmtAgo, modal, toast, checkResult } from '../../lib.js';
import { state, can, putProject } from '../../state.js';

const TRACKER_FIELDS = {
  jira: [
    ['baseUrl', 'Jira URL', 'https://your-company.atlassian.net'], ['project', 'Default project key', 'SHOP'], ['email', 'Account email (Cloud)', 'qa@company.com'],
    ['deployment', 'Deployment', '', [['cloud', 'Jira Cloud'], ['datacenter', 'Data Center / Server']]],
    ['storyTypes', 'Story issue types', 'Story,Task'], ['bugType', 'Bug issue type', 'Bug'], ['sprintField', 'Sprint field', 'customfield_10020'], ['criteriaField', 'Acceptance criteria field', 'customfield_10035 (optional)'],
  ],
  'github-issues': [
    ['repo', 'Default repository', 'owner/repo'], ['epicLabel', 'Epic label', 'epic'], ['storyLabel', 'Story label', 'story'], ['keyPrefix', 'Key prefix', 'GH'], ['bugLabels', 'Bug labels', 'bug,testforge'],
  ],
};
const TOKEN = { jira: ['JIRA_API_TOKEN', 'API token from id.atlassian.com → Security → API tokens (Cloud) or a personal access token (Data Center).'], 'github-issues': ['GITHUB_ISSUES_TOKEN', 'Fine-grained token with Issues: read & write on the repository. Falls back to GITHUB_TOKEN.'] };

export default async function integrationsTab(el) {
  const admin = can('admin');
  const load = () => Promise.all([api('/trackers'), admin ? api('/secrets').catch(() => []) : [], api('/github/status').catch(() => ({})), api('/integrations').catch(() => []), api('/chat').catch(() => []), admin ? api('/selftest').catch(() => []) : []]);
  let [trackers, secrets, gh, integrations, channels, checks] = await load();
  const lastCheck = (id) => checks.find((c) => c.id === id)?.last;
  // Tests the saved settings (read-only calls); the result stays under the card.
  const testBtn = (id) => admin ? html`<button type="button" class="btn sm" data-check="${id}" title="Signs in and reads what TestForge needs, using the saved settings. Nothing is changed.">${icon('network_check', 'sm')} Test connection</button>` : '';
  const slot = (id) => html`<div data-check-slot="${id}" style="grid-column:1/-1">${checkResult(lastCheck(id))}</div>`;
  const hasSecret = (k) => secrets.some((s) => s.key === k);
  const p = state.project;

  const draw = () => {
    const ghInt = integrations.find((i) => i.id === 'github') ?? { settings: {} };
    render(el, html`<div class="grid g2" style="max-width:1280px;align-items:start">
      ${trackers.map((t) => html`<section class="card" data-tracker="${t.id}">
        <div class="card-head">${icon(t.id === 'jira' ? 'view_kanban' : 'code', 'sm')}<span class="h-sm grow">${t.name}</span>${badge(t.ready ? 'connected' : t.enabled ? 'needs setup' : 'off', t.ready ? 'pass' : t.enabled ? 'flaky' : '')}
          <label class="switch" title="Enable"><input type="checkbox" data-enable ${t.enabled ? 'checked' : ''} ${admin ? '' : 'disabled'}><span></span></label></div>
        <div class="card-body grid g2">
          ${TRACKER_FIELDS[t.id].map(([k, label, ph, opts]) => html`<div class="field"><label>${label}</label>${opts
            ? html`<select class="select" name="${k}" ${admin ? '' : 'disabled'}>${opts.map(([v, l]) => html`<option value="${v}" ${t.settings[k] === v ? 'selected' : ''}>${l}</option>`)}</select>`
            : html`<input class="input mono" name="${k}" value="${t.settings[k] ?? ''}" placeholder="${ph}" ${admin ? '' : 'disabled'}>`}</div>`)}
          ${secretRow(TOKEN[t.id][0], TOKEN[t.id][1], hasSecret(TOKEN[t.id][0]) || (t.id === 'github-issues' && hasSecret('GITHUB_TOKEN')), admin)}
          ${t.problems.filter((x) => x !== 'disabled').length ? html`<div class="callout warn" style="grid-column:1/-1">${icon('info')}<span>${t.problems.filter((x) => x !== 'disabled').join(' · ')}</span></div>` : ''}
          ${slot(t.id)}
          ${admin ? html`<div class="row gap-sm" style="grid-column:1/-1"><span class="spacer"></span>${testBtn(t.id)}<button class="btn primary sm" data-save-tracker>${icon('save', 'sm')} Save</button></div>` : ''}
        </div></section>`)}

      <section class="card">
        <div class="card-head">${icon('merge', 'sm')}<span class="h-sm grow">GitHub repository (pull requests)</span>${badge(gh.configured ? 'connected' : 'needs setup', gh.configured ? 'pass' : 'flaky')}</div>
        <div class="card-body grid g2" data-gh>
          <div class="field"><label>Repository</label><input class="input mono" name="repo" value="${ghInt.settings.repo ?? ''}" placeholder="owner/repo" ${admin ? '' : 'disabled'}></div>
          <div class="field"><label>Base branch</label><input class="input mono" name="baseBranch" value="${ghInt.settings.baseBranch ?? ''}" placeholder="main" ${admin ? '' : 'disabled'}></div>
          <div class="field" style="grid-column:1/-1"><label>Projects folder in the repository</label><input class="input mono" name="projectsRoot" value="${ghInt.settings.projectsRoot ?? 'framework/projects'}" ${admin ? '' : 'disabled'}><span class="hint">Features and step definitions are committed under &lt;folder&gt;/&lt;project id&gt;/ on a testforge/… branch.</span></div>
          ${secretRow('GITHUB_TOKEN', 'Fine-grained token with Contents and Pull requests: read & write.', hasSecret('GITHUB_TOKEN') || gh.hasToken, admin)}
          ${slot('github')}
          ${admin ? html`<div class="row gap-sm" style="grid-column:1/-1"><span class="spacer"></span>${testBtn('github')}<button class="btn primary sm" data-save-gh>${icon('save', 'sm')} Save</button></div>` : ''}
        </div></section>

      <section class="card">
        <div class="card-head">${icon('hub', 'sm')}<span class="h-sm grow">This project's board</span><span class="muted body-sm">${p?.name ?? ''}</span></div>
        <div class="card-body grid g2" data-board>
          <div class="field"><label>Board</label><select class="select" name="kind" ${can('admin') ? '' : 'disabled'}><option value="">None</option>${trackers.map((t) => html`<option value="${t.id === 'jira' ? 'jira' : 'github-issues'}" ${p?.tracker?.kind === t.id ? 'selected' : ''}>${t.name}</option>`)}</select></div>
          <div class="field"><label>Jira project key / GitHub repo</label><input class="input mono" name="ref" value="${p?.tracker?.projectKey ?? p?.tracker?.repo ?? ''}" placeholder="Uses the default above when empty" ${can('admin') ? '' : 'disabled'}></div>
          <p class="muted body-sm" style="grid-column:1/-1;margin:0">Epics and stories are imported from this board on the Backlog page; bugs and story sign-off are written back to it.</p>
          ${can('admin') ? html`<div class="row" style="grid-column:1/-1"><span class="spacer"></span><button class="btn primary sm" data-save-board>${icon('save', 'sm')} Save</button></div>` : ''}
        </div></section>

      <section class="card">
        <div class="card-head">${icon('notifications', 'sm')}<span class="h-sm grow">Team chat notifications</span></div>
        <div class="card-body col gap-sm">${channels.map((c) => html`<div class="row gap-sm" data-channel="${c.id}">
          <span class="grow col" style="gap:0"><span class="label-lg">${c.name}</span><span class="muted body-sm">${c.ready ? `Events: ${c.settings.events ?? ''}` : c.problems.join(' · ') || 'Disabled'}</span></span>
          ${admin ? html`<button class="btn sm ghost" data-secret="${c.secret}" data-help="Incoming webhook URL for ${c.name}.">${icon('key', 'sm')} Webhook</button><button class="btn sm" data-test-chat ${c.ready ? '' : 'disabled'}>Test</button>` : ''}
          <label class="switch"><input type="checkbox" data-chat-enable ${c.enabled ? 'checked' : ''} ${admin ? '' : 'disabled'}><span></span></label></div>`)}
          <div class="row gap-sm" data-bs><span class="grow col" style="gap:0"><span class="label-lg">BrowserStack (cloud devices)</span><span class="muted body-sm">${hasSecret('BROWSERSTACK_USERNAME') && hasSecret('BROWSERSTACK_ACCESS_KEY') ? 'Credentials saved' : 'BROWSERSTACK_USERNAME and BROWSERSTACK_ACCESS_KEY'}</span></span>
          ${admin ? html`<button class="btn sm ghost" data-secret="BROWSERSTACK_USERNAME" data-help="BrowserStack user name.">${icon('key', 'sm')} User</button><button class="btn sm ghost" data-secret="BROWSERSTACK_ACCESS_KEY" data-help="BrowserStack access key.">${icon('key', 'sm')} Key</button>${testBtn('browserstack')}` : ''}</div>
          ${slot('browserstack')}
        </div></section>
    </div>
    ${admin ? '' : html`<p class="muted body-sm">Only admins can change integrations.</p>`}`);
  };

  const refresh = async () => { [trackers, secrets, gh, integrations, channels, checks] = await load(); draw(); };
  const values = (box) => Object.fromEntries($$('input[name],select[name]', box).map((i) => [i.name, i.value.trim()]));
  draw();

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.check) {
      const id = b.dataset.check;
      const r = await busy(b, () => api(`/selftest/${id}`, { method: 'POST' }));
      if (!r) return;
      checks = checks.map((c) => (c.id === id ? { ...c, last: r } : c));
      render($(`[data-check-slot="${id}"]`, el), checkResult(r));
      toast(r.level === 'ok' ? 'Connection works' : r.level === 'warn' ? 'Connected, with warnings' : 'Connection check failed', r.level === 'fail' ? 'error' : r.level === 'warn' ? 'warning' : 'success');
      return;
    }
    if (b.dataset.secret) {
      const key = b.dataset.secret;
      const v = await modal({ title: `Set ${key}`, subtitle: b.dataset.help, fields: [{ name: 'value', label: 'Value', type: 'password', required: true }], submitLabel: 'Save secret' });
      if (!v) return;
      await busy(b, () => api('/secrets', { method: 'POST', body: { key, value: v.value } }), `${key} saved`);
      return refresh();
    }
    const tr = b.closest('[data-tracker]');
    if ('saveTracker' in b.dataset && tr) {
      const body = { ...values(tr), enabled: $('[data-enable]', tr).checked };
      await busy(b, () => api(`/trackers/${tr.dataset.tracker}`, { method: 'PATCH', body }), 'Saved');
      return refresh();
    }
    if ('saveGh' in b.dataset) {
      const v = values($('[data-gh]', el));
      await busy(b, () => api('/integrations/github', { method: 'PATCH', body: { enabled: true, settings: v } }), 'Saved');
      return refresh();
    }
    if ('saveBoard' in b.dataset) {
      const v = values($('[data-board]', el));
      const tracker = v.kind ? { kind: v.kind, ...(v.kind === 'jira' ? { projectKey: v.ref || undefined } : { repo: v.ref || undefined }) } : {};
      const r = await busy(b, () => api(`/projects/${p.id}`, { method: 'PATCH', body: { tracker } }), 'Board saved');
      if (r) putProject(r);
      return;
    }
    if ('testChat' in b.dataset) return busy(b, () => api(`/chat/${b.closest('[data-channel]').dataset.channel}/test`, { method: 'POST' }), 'Test message sent');
  });
  el.addEventListener('change', async (e) => {
    const t = e.target;
    if ('chatEnable' in t.dataset) {
      try { await api(`/chat/${t.closest('[data-channel]').dataset.channel}`, { method: 'PATCH', body: { enabled: t.checked } }); await refresh(); } catch (err) { toast(err.message, 'error'); t.checked = !t.checked; }
    }
  });
}

function secretRow(key, help, set, admin) {
  return html`<div class="field" style="grid-column:1/-1"><label>${key}</label><div class="row gap-sm">
    <span class="grow row gap-xs">${set ? html`${icon('check_circle', 'sm ok')}<span class="body-sm">Saved (encrypted)</span>` : html`${icon('error', 'sm warn')}<span class="body-sm muted">Not set</span>`}</span>
    ${admin ? html`<button type="button" class="btn sm" data-secret="${key}" data-help="${help}">${icon('key', 'sm')} ${set ? 'Replace' : 'Set'} token</button>` : ''}</div>
    <span class="hint">${help}</span></div>`;
}
