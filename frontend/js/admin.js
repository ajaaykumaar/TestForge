// TestForge Admin console (its own port): people and access, every project's health, what each QA is
// working on, story assignments (written back to Jira / GitHub) and the audit trail. Admins only.
import { $, $$, api, html, icon, render, raw, toast, busy, empty, loading, badge, fmtAgo, fmtDate, fmtPct, initials, modal, drawer, confirmDialog, onUnauthorized, debounce, checkResult, checkBadge } from './lib.js';
import { stackedColumns, wireTooltips } from './charts.js';

const root = document.getElementById('app');
const ROLE = { admin: 'Admin', runner: 'QA engineer', viewer: 'Viewer' };
const PLATFORM = { web: 'Web', android: 'Android', ios: 'iOS' };
const NAV = [
  ['/overview', 'Overview', 'dashboard'],
  ['/projects', 'Projects', 'folder'],
  ['/team', 'Team & access', 'group'],
  ['/assignments', 'Assignments', 'assignment_ind'],
  ['/sso', 'Single sign-on', 'key'],
  ['/checks', 'Connection checks', 'network_check'],
  ['/audit', 'Audit log', 'policy'],
];
let me = null;
let wsPort = 4000;
let timer = null;

async function boot() {
  let auth;
  try { auth = await api('/auth/status'); } catch { return render(root, html`<div class="auth-wrap">${empty('cloud_off', 'Server unreachable', 'Reload when TestForge is running.')}</div>`); }
  wsPort = auth.workspacePort ?? 4000;
  if (!auth.authenticated) return login();
  if (auth.user?.role !== 'admin') {
    return render(root, html`<div class="auth-wrap"><div class="auth-card col gap-md">${empty('lock', 'Admins only', `${auth.user?.name ?? 'This account'} is not an admin. Use the QA workspace instead.`)}<button class="btn" data-out>Sign out</button></div></div>`), $('[data-out]', root).addEventListener('click', logout);
  }
  me = auth.user;
  onUnauthorized(() => location.reload());
  shell();
  window.addEventListener('hashchange', route);
  route();
}

function login() {
  render(root, html`<div class="auth-wrap"><div class="auth-card col gap-lg">
    <div class="row gap-md"><div class="brand-mark">${icon('admin_panel_settings')}</div><div class="col" style="gap:0"><span class="h-md">TestForge Admin</span><span class="muted body-sm">People, projects and progress</span></div></div>
    <form class="card" novalidate><div class="card-body col gap-md"><h1 class="h-md">Admin sign in</h1>
      <div class="field"><label for="un">Username or email</label><input id="un" class="input" name="username" autocomplete="username" required></div>
      <div class="field"><label for="pw">Password</label><input id="pw" class="input" type="password" name="password" autocomplete="current-password" required></div>
      <button class="btn primary" type="submit">Sign in</button>
      <p class="muted body-sm" style="margin:0">Single sign-on: <a href="${location.protocol}//${location.hostname}:${workspacePort()}/">sign in on the workspace</a>, then reload this page.</p>
      <div class="callout error" data-err hidden>${icon('error')}<div class="grow" data-err-text></div></div></div></form></div></div>`);
  const form = $('form', root);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/auth/login', { method: 'POST', body: { username: form.elements.username.value, password: form.elements.password.value } }); location.reload(); }
    catch (err) { $('[data-err]', form).hidden = false; $('[data-err-text]', form).textContent = err.message; }
  });
}
async function logout() { await api('/auth/logout', { method: 'POST' }).catch(() => {}); location.reload(); }

function shell() {
  render(root, html`<div class="app">
    <nav class="nav" aria-label="Admin"><div class="nav-brand"><div class="brand-mark">${icon('admin_panel_settings')}</div><span class="h-sm grow">TestForge Admin</span></div>
      <div class="nav-scroll"><div class="nav-group"><div class="nav-items">${NAV.map(([p, l, ic]) => html`<a class="nav-item" href="#${p}" data-path="${p}">${icon(ic, 'sm')}<span class="truncate">${l}</span></a>`)}</div></div>
        <div class="nav-group"><div class="nav-items"><a class="nav-item" href="${location.protocol}//${location.hostname}:${workspacePort()}/" target="_blank" rel="noopener">${icon('open_in_new', 'sm')}<span>Open QA workspace</span></a></div></div></div>
      <div class="nav-foot"><div class="avatar">${initials(me.name)}</div><div class="col grow" style="gap:0"><span class="label-lg truncate">${me.name}</span><span class="label-sm muted">Admin</span></div>
        <button class="btn ghost icon-only sm" data-out aria-label="Sign out" title="Sign out">${icon('logout', 'sm')}</button></div></nav>
    <div class="main"><header class="topbar"><div class="crumbs grow"></div><button class="btn ghost sm" data-refresh>${icon('refresh', 'sm')} Refresh</button></header>
      <main class="content" id="page" tabindex="-1"></main></div></div>`);
  $('[data-out]', root).addEventListener('click', logout);
  $('[data-refresh]', root).addEventListener('click', route);
}
const workspacePort = () => wsPort;

async function route() {
  clearInterval(timer);
  $$('.overlay,.drawer,.menu').forEach((x) => x.remove());
  const path = (location.hash.slice(1) || '/overview').split('?')[0];
  const [, section, id] = path.split('/');
  const item = NAV.find(([p]) => p === `/${section}`) ?? NAV[0];
  $$('.nav-item[data-path]', root).forEach((a) => a.toggleAttribute('aria-current', a.dataset.path === item[0]));
  render($('.crumbs', root), html`<span>Admin</span>${icon('chevron_right', 'sm muted')}<b>${item[1]}</b>`);
  const old = $('#page', root);
  const page = old.cloneNode(false);
  old.replaceWith(page);
  page.classList.add('fill');
  render(page, loading());
  try { await PAGES[item[0]](page, id); }
  catch (e) { render(page, empty('error', 'Could not load', e.message)); }
}
const head = (title, sub, actions = '') => html`<div class="page-head"><div class="col grow" style="gap:2px"><h1 class="h-md">${title}</h1><span class="sub">${sub}</span></div>${actions}</div>`;
const kpi = (label, value, cls = '', sub = '') => html`<div class="card kpi grow"><span class="label">${label}</span><span class="value ${cls}">${value}</span>${sub ? html`<span class="muted label-sm">${sub}</span>` : ''}</div>`;
const bar = (a, b) => html`<div class="row gap-xs" style="min-width:110px"><div class="bar grow"><span class="p" style="width:${b ? (a / b) * 100 : 0}%"></span></div><span class="label-sm muted">${a}/${b}</span></div>`;

// ── Overview ────────────────────────────────────────────────────────
async function overview(page) {
  let days = Number(sessionStorage.getItem('tf.admin.days') || 7);
  const draw = async () => {
    const d = await api(`/admin/overview?days=${days}`);
    const t = d.totals;
    const st = d.storage ?? {};
    const storage = st.kind === 'postgres' ? `PostgreSQL (${st.database})` : 'JSON files';
    render(page, html`${st.lastError ? html`<div class="callout error" style="margin-bottom:12px">${icon('database')}<span class="body-sm">Changes are not reaching the database (${st.pending} waiting): ${st.lastError}. They are kept in memory and retried.</span></div>` : ''}${head('Overview', `All projects and people, last ${days} days. Storage: ${storage}. Refreshes every minute.`, html`<div class="seg" data-days>${[7, 14, 30].map((n) => html`<button type="button" data-v="${n}" aria-pressed="${n === days}">${n} days</button>`)}</div>`)}
      <div class="row gap-md" style="margin-bottom:12px">${kpi('Projects', t.projects)}${kpi('Active people', t.users)}${kpi('Test cases', t.cases, '', `${t.automated} automated`)}${kpi('Runs', t.runs)}${kpi('Pass rate', fmtPct(t.passRate, 1), t.passRate == null ? '' : t.passRate >= 95 ? 'ok' : t.passRate >= 80 ? 'warn' : 'err')}${kpi('Open defects', t.openDefects, t.criticalDefects ? 'err' : '', `${t.criticalDefects} critical`)}${kpi('Stories covered', `${t.storiesCovered}/${t.stories}`, '', `${t.storiesUnassigned} unassigned`)}</div>
      <div class="grid grow" style="grid-template-columns:1.4fr 1fr;grid-template-rows:auto 1fr;gap:12px;min-height:0">
        <section class="card"><div class="card-head">${icon('bar_chart', 'sm')}<span class="h-sm grow">Runs per day, all projects</span></div><div class="card-body" data-chart>${raw(stackedColumns(d.trend.map((x) => ({ label: x.day.slice(5), date: x.day, passed: x.passed, failed: x.failed })), [{ key: 'passed', label: 'Passed / flaky', color: 'var(--success)' }, { key: 'failed', label: 'Failed / errored', color: 'var(--error)' }], { height: 130, title: 'Runs per day' }))}</div></section>
        <section class="card" style="grid-row:span 2;min-height:0;display:flex;flex-direction:column"><div class="card-head">${icon('group', 'sm')}<span class="h-sm grow">What the team is working on</span><a class="label-md" href="#/team">Team</a></div>
          <div class="list scroll grow">${d.team.filter((u) => !u.disabled).map((u) => html`<a class="list-item" href="#/team/${u.id}" style="align-items:flex-start"><div class="avatar">${initials(u.name)}</div>
            <span class="grow col" style="gap:2px;min-width:0"><span class="row gap-xs"><span class="label-lg">${u.name}</span><span class="muted label-sm">${ROLE[u.role]}</span></span>
              <span class="body-sm truncate">${u.workingOn.length ? u.workingOn.map((s) => `${s.key} ${s.title}`).join(' · ') : html`<span class="muted">No open stories</span>`}</span>
              <span class="muted label-sm">${u.stories.done}/${u.stories.total} stories done${u.stories.overdue ? html` · <span class="err">${u.stories.overdue} overdue</span>` : ''} · ${u.runs} runs · ${u.casesAuthored} cases written · ${u.defectsLogged} bugs logged</span></span>
            <span class="muted label-sm">${u.lastActiveAt ? fmtAgo(u.lastActiveAt) : 'never'}</span></a>`)}</div></section>
        <section class="card" style="min-height:0;display:flex;flex-direction:column"><div class="card-head">${icon('folder', 'sm')}<span class="h-sm grow">Projects</span><a class="label-md" href="#/projects">All</a></div>
          <div class="card-body flush scroll grow"><table class="table"><thead><tr><th>Project</th><th>Pass rate</th><th>Cases passing</th><th>Stories covered</th><th>Defects</th><th>Last run</th></tr></thead><tbody>
          ${d.projects.map((p) => html`<tr><td><span class="label-lg">${p.name}</span><div class="muted label-sm">${p.platforms.map((x) => PLATFORM[x]).join(' + ')} · ${p.tool}</div></td>
            <td>${p.passRate == null ? html`<span class="muted">–</span>` : html`<span class="${p.passRate >= 95 ? 'ok' : p.passRate >= 80 ? 'warn' : 'err'}">${fmtPct(p.passRate, 1)}</span>`}</td>
            <td>${bar(p.passing, p.cases)}</td><td>${bar(p.storiesCovered, p.stories)}</td>
            <td>${p.openDefects}${p.criticalDefects ? html` <span class="err label-sm">${p.criticalDefects} crit</span>` : ''}</td><td>${p.lastRun ? html`${badge(p.lastRun.status)} <span class="muted label-sm">${fmtAgo(p.lastRun.at)}</span>` : html`<span class="muted">never</span>`}</td></tr>`)}</tbody></table></div></section>
      </div>`);
    wireTooltips($('[data-chart]', page));
    $('[data-days]', page).addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { days = Number(b.dataset.v); sessionStorage.setItem('tf.admin.days', String(days)); draw(); } });
  };
  await draw();
  timer = setInterval(() => page.isConnected && !document.hidden && draw().catch(() => {}), 60_000);
}

// ── Projects ────────────────────────────────────────────────────────
async function projectsPage(page) {
  const d = await api('/admin/overview?days=30');
  render(page, html`${head('Projects', 'Health of every project over the last 30 days. Open one in the QA workspace to work in it.')}
    <section class="card grow"><div class="card-body flush scroll grow"><table class="table"><thead><tr><th>Project</th><th>Type</th><th>Board</th><th>Cases</th><th>Automated</th><th>Approved</th><th>Executed</th><th>Runs (30d)</th><th>Pass rate</th><th>Open defects</th><th>Stories</th><th>Agents</th></tr></thead><tbody>
    ${d.projects.map((p) => html`<tr><td><span class="label-lg">${p.name}</span><div class="muted mono-sm">${p.key} · ${p.id}</div></td><td>${p.platforms.map((x) => PLATFORM[x]).join(' + ')}<div class="muted label-sm">${p.tool}</div></td>
      <td>${p.tracker?.kind ? html`${p.tracker.kind === 'jira' ? 'Jira' : 'GitHub'} <span class="mono-sm muted">${p.tracker.projectKey ?? p.tracker.repo ?? 'default'}</span>` : html`<span class="muted">none</span>`}</td>
      <td class="num">${p.cases}</td><td>${bar(p.automated, p.cases)}</td><td>${bar(p.approved, p.cases)}</td><td>${bar(p.executed, p.cases)}</td><td class="num">${p.runs}</td>
      <td>${p.passRate == null ? '–' : fmtPct(p.passRate, 1)}</td><td>${p.openDefects}</td><td>${p.storiesCovered}/${p.stories}${p.storiesUnassigned ? html`<div class="muted label-sm">${p.storiesUnassigned} unassigned</div>` : ''}</td><td class="num">${p.agents}</td></tr>`)}</tbody></table></div></section>`);
}

// ── Team & access ───────────────────────────────────────────────────
async function teamPage(page, openId) {
  const [{ users }, { projects }, d] = await Promise.all([api('/users'), api('/projects'), api('/admin/overview?days=7')]);
  const act = new Map(d.team.map((u) => [u.id, u]));
  const pname = (id) => (id === '*' ? 'All projects' : projects.find((p) => p.id === id)?.name ?? id);
  render(page, html`${head('Team & access', 'Add people, choose their role and which projects they can open, and see what they are doing.', html`<button class="btn primary" data-add>${icon('person_add', 'sm')} Add person</button>`)}
    <section class="card grow"><div class="card-body flush scroll grow"><table class="table interactive"><thead><tr><th>Person</th><th>Role</th><th>Projects</th><th>Board identities</th><th>Stories</th><th>Runs (7d)</th><th>Last active</th><th>Status</th></tr></thead><tbody>
    ${users.map((u) => { const a = act.get(u.id); return html`<tr data-user="${u.id}"><td><div class="row gap-sm"><div class="avatar">${initials(u.name)}</div><div class="col" style="gap:0"><span class="label-lg">${u.name}</span><span class="muted mono-sm">${u.username}${u.email ? ` · ${u.email}` : ''}</span></div></div></td>
      <td>${badge(ROLE[u.role] ?? u.role, u.role === 'admin' ? 'info' : '')}</td><td class="truncate" style="max-width:220px">${u.role === 'admin' ? 'All projects' : u.projects.map(pname).join(', ') || html`<span class="warn">none</span>`}</td>
      <td class="mono-sm">${u.tracker?.jira ? `Jira ${u.tracker.jira}` : ''}${u.tracker?.jira && u.tracker?.github ? ' · ' : ''}${u.tracker?.github ? `GH ${u.tracker.github}` : ''}${!u.tracker?.jira && !u.tracker?.github ? html`<span class="muted">–</span>` : ''}</td>
      <td>${a ? `${a.stories.done}/${a.stories.total}` : '–'}${a?.stories.overdue ? html` <span class="err label-sm">${a.stories.overdue} late</span>` : ''}</td><td class="num">${a?.runs ?? 0}</td><td>${a?.lastActiveAt ? fmtAgo(a.lastActiveAt) : html`<span class="muted">never</span>`}</td>
      <td>${u.disabled ? badge('disabled', 'fail') : badge('active', 'pass')}</td></tr>`; })}</tbody></table></div></section>`);

  const userForm = async (u) => modal({
    title: u ? `Edit ${u.name}` : 'Add person', subtitle: u ? `@${u.username}` : 'They sign in to the QA workspace with these details.', wide: true, submitLabel: u ? 'Save' : 'Add person',
    fields: [
      ...(u ? [] : [{ name: 'username', label: 'Username', required: true, placeholder: 'priya.s' }]),
      { name: 'name', label: 'Full name', value: u?.name, required: true },
      { name: 'email', label: 'Email', type: 'email', value: u?.email },
      { name: 'role', label: 'Role', type: 'select', value: u?.role ?? 'runner', options: [['runner', 'QA engineer: generate, validate, run, heal, log bugs'], ['viewer', 'Viewer: read-only'], ['admin', 'Admin: everything, plus this console']] },
      { name: 'password', label: u ? 'New password (leave empty to keep)' : 'Temporary password', type: 'password', required: !u, hint: 'At least 10 characters.' },
      { name: 'jira', label: 'Jira account id (for assignments)', value: u?.tracker?.jira, mono: true, placeholder: '5b10ac8d82e05b22cc7d4ef5' },
      { name: 'github', label: 'GitHub login (for assignments)', value: u?.tracker?.github, mono: true },
      { name: 'projects', label: 'Projects they can open', type: 'multi', full: true, value: u?.projects ?? [], options: [['*', 'All projects'], ...projects.map((p) => [p.id, p.name])] },
      ...(u ? [{ name: 'disabled', label: 'Account disabled (cannot sign in)', type: 'switch', value: u.disabled, full: true }] : []),
    ],
    onSubmit: (v) => {
      const body = { name: v.name, email: v.email, role: v.role, projects: v.projects ?? [], tracker: { jira: v.jira || undefined, github: v.github || undefined }, ...(v.password ? { password: v.password } : {}), ...(u ? { disabled: !!v.disabled } : { username: v.username }) };
      return u ? api(`/users/${u.id}`, { method: 'PATCH', body }) : api('/users', { method: 'POST', body });
    },
  });

  const openPerson = async (id) => {
    const u = users.find((x) => x.id === id);
    if (!u) return;
    const p = await api(`/admin/people/${id}`);
    drawer({
      title: u.name, subtitle: `${ROLE[u.role]} · @${u.username}${u.lastLoginAt ? ` · signed in ${fmtAgo(u.lastLoginAt)}` : ''}`, wide: true,
      body: html`<div class="col gap-md">
        <div class="row gap-md">${kpi('Stories', `${p.stories.done}/${p.stories.total}`, '', p.stories.overdue ? `${p.stories.overdue} overdue` : 'done / assigned')}${kpi('Runs (30d)', p.runs)}${kpi('Cases written', p.casesAuthored)}${kpi('Manual executed', p.casesExecuted)}${kpi('Bugs logged', p.defectsLogged)}</div>
        <section class="card"><div class="card-head">${icon('assignment_ind', 'sm')}<span class="h-sm">Assigned stories</span></div><div class="list">${p.storiesList.length ? p.storiesList.map((s) => html`<div class="list-item"><span class="mono-sm">${s.key}</span><span class="grow truncate body-sm">${s.title}</span>${s.dueAt ? html`<span class="muted label-sm">due ${new Date(s.dueAt).toLocaleDateString()}</span>` : ''}${s.status ? badge(s.status, '') : ''}</div>`) : html`<div class="muted body-sm" style="padding:12px">None.</div>`}</div></section>
        <section class="card"><div class="card-head">${icon('monitoring', 'sm')}<span class="h-sm">Recent runs</span></div><div class="list">${p.recentRuns.length ? p.recentRuns.map((r) => html`<div class="list-item">${badge(r.status)}<span class="grow truncate body-sm">${r.label}</span><span class="muted label-sm">${r.project} · ${fmtAgo(r.at)}</span></div>`) : html`<div class="muted body-sm" style="padding:12px">None.</div>`}</div></section>
        <section class="card"><div class="card-head">${icon('policy', 'sm')}<span class="h-sm">Recent actions</span></div><div class="list">${p.audit.length ? p.audit.map((a) => html`<div class="list-item"><span class="mono-sm">${a.method}</span><span class="grow truncate mono-sm">${a.path}</span><span class="${a.status >= 400 ? 'err' : 'muted'} label-sm">${a.status}</span><span class="muted label-sm">${fmtAgo(a.ts)}</span></div>`) : html`<div class="muted body-sm" style="padding:12px">None.</div>`}</div></section></div>`,
      foot: html`${u.id === me.id ? '' : html`<button class="btn danger" data-del>${icon('person_remove', 'sm')} Remove</button>`}<span class="grow"></span><button class="btn primary" data-edit>${icon('edit', 'sm')} Edit access</button>`,
      onMount: (el) => {
        $('[data-edit]', el).addEventListener('click', async () => { if (await userForm(u)) { toast('Saved', 'success'); location.hash = '#/team'; route(); } });
        $('[data-del]', el)?.addEventListener('click', async () => { if (await confirmDialog(`Remove ${u.name}?`, 'They can no longer sign in. Their past runs and cases keep their name.', { confirmLabel: 'Remove' })) { await api(`/users/${u.id}`, { method: 'DELETE' }); toast('Removed', 'success'); location.hash = '#/team'; route(); } });
      },
      onClose: () => { if (location.hash.startsWith('#/team/')) history.replaceState(null, '', '#/team'); },
    });
  };
  $('[data-add]', page).addEventListener('click', async () => { if (await userForm()) { toast('Person added', 'success'); route(); } });
  page.addEventListener('click', (e) => { const r = e.target.closest('[data-user]'); if (r) openPerson(r.dataset.user); });
  if (openId) openPerson(openId);
}

// ── Assignments ─────────────────────────────────────────────────────
async function assignmentsPage(page) {
  let d = await api('/admin/assignments');
  const f = { q: '', project: '', who: '' };
  const sel = new Set();
  render(page, html`${head('Assignments', 'Give stories to QA engineers with a due date. The board (Jira / GitHub) is updated too when you tick "Also assign on the board".')}
    <div class="row gap-md wrap" style="margin-bottom:12px">
      <select class="select" data-fp style="width:200px"><option value="">All projects</option>${[...new Map(d.stories.map((s) => [s.project, s.projectName]))].map(([id, n]) => html`<option value="${id}">${n}</option>`)}</select>
      <select class="select" data-fw style="width:200px"><option value="">Anyone</option><option value="-">Unassigned</option>${d.people.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select>
      <div class="input-icon grow" style="max-width:320px">${icon('search', 'sm')}<input class="input" placeholder="Search key or title" data-fq></div>
      <span class="spacer"></span><span class="muted body-sm" data-count></span><button class="btn primary" data-assign disabled>${icon('assignment_ind', 'sm')} Assign selected</button></div>
    <section class="card grow"><div class="card-body flush scroll grow" data-table></div></section>`);
  const draw = () => {
    const rows = d.stories.filter((s) => (!f.project || s.project === f.project) && (!f.who || (f.who === '-' ? !s.owner : s.ownerId === f.who)) && (!f.q || `${s.key} ${s.title}`.toLowerCase().includes(f.q)));
    const today = new Date().toISOString();
    render($('[data-table]', page), rows.length ? html`<table class="table"><thead><tr><th style="width:32px"><input type="checkbox" data-all aria-label="Select all"></th><th>Story</th><th>Title</th><th>Project</th><th>Board status</th><th>QA owner</th><th>Due</th><th>Testing</th></tr></thead><tbody>
      ${rows.map((s) => html`<tr><td><input type="checkbox" data-sel="${s.key}" ${sel.has(s.key) ? 'checked' : ''} aria-label="Select ${s.key}"></td><td class="mono-sm">${s.url ? html`<a href="${s.url}" target="_blank" rel="noopener">${s.key}</a>` : s.key}</td>
        <td class="truncate" style="max-width:340px">${s.title}</td><td>${s.projectName}</td><td>${s.status ? badge(s.status, '') : '–'}${s.boardAssignee ? html`<div class="muted label-sm">${s.boardAssignee}</div>` : ''}</td>
        <td>${s.owner ? html`<span class="row gap-xs"><span class="avatar" style="width:22px;height:22px;font-size:10px">${initials(s.owner)}</span>${s.owner}</span>` : html`<span class="muted">Unassigned</span>`}</td>
        <td>${s.dueAt ? html`<span class="${s.dueAt < today && s.passing < s.cases ? 'err' : ''}">${new Date(s.dueAt).toLocaleDateString()}</span>` : html`<span class="muted">–</span>`}</td><td>${s.cases ? bar(s.passing, s.cases) : html`<span class="muted label-sm">no cases yet</span>`}</td></tr>`)}</tbody></table>`
      : empty('assignment_ind', d.stories.length ? 'No stories match' : 'No stories imported', d.stories.length ? 'Change the filters.' : 'QA engineers import epics and stories on the Backlog page of a project.'));
    $('[data-count]', page).textContent = sel.size ? `${sel.size} selected` : '';
    $('[data-assign]', page).disabled = !sel.size;
  };
  draw();
  page.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.sel) { t.checked ? sel.add(t.dataset.sel) : sel.delete(t.dataset.sel); return draw(); }
    if ('all' in t.dataset) { $$('[data-sel]', page).forEach((c) => (t.checked ? sel.add(c.dataset.sel) : sel.delete(c.dataset.sel))); return draw(); }
    if ('fp' in t.dataset) { f.project = t.value; draw(); }
    if ('fw' in t.dataset) { f.who = t.value; draw(); }
  });
  $('[data-fq]', page).addEventListener('input', debounce((e) => { f.q = e.target.value.toLowerCase(); draw(); }, 150));
  $('[data-assign]', page).addEventListener('click', async () => {
    const ready = d.trackers.filter((t) => t.ready).map((t) => t.name).join(' / ');
    const v = await modal({
      title: `Assign ${sel.size} stor${sel.size === 1 ? 'y' : 'ies'}`, submitLabel: 'Assign',
      fields: [
        { name: 'userId', label: 'QA owner', type: 'select', options: [['', 'Unassign'], ...d.people.map((p) => [p.id, `${p.name} · ${ROLE[p.role]}`])] },
        { name: 'dueAt', label: 'Due date', type: 'date' },
        { name: 'writeBack', label: ready ? `Also assign on the board (${ready})` : 'Also assign on the board (no board connected)', type: 'switch', value: !!ready, hint: 'Uses the person\'s Jira account id or GitHub login from their profile.' },
      ],
      onSubmit: (x) => api('/admin/assignments', { method: 'POST', body: { stories: [...sel], userId: x.userId || null, dueAt: x.dueAt || null, writeBack: !!x.writeBack } }),
    });
    if (!v?.results) return;
    const bad = v.results.filter((r) => !r.ok);
    const notes = v.results.filter((r) => r.board && !/^(assigned|unassigned)/.test(r.board));
    toast(`${v.results.length - bad.length} assigned${bad.length ? `, ${bad.length} failed: ${bad.map((r) => `${r.key} (${r.error})`).join(', ')}` : ''}${notes.length ? `. Board: ${notes.map((r) => `${r.key} ${r.board}`).join('; ')}` : ''}`, bad.length || notes.length ? 'warning' : 'success');
    sel.clear();
    d = await api('/admin/assignments');
    draw();
  });
}

// ── Audit ───────────────────────────────────────────────────────────
async function auditPage(page) {
  const [entries, { users }] = await Promise.all([api('/audit?limit=1000'), api('/users')]);
  let q = '';
  let who = '';
  render(page, html`${head('Audit log', 'Every change made through TestForge: who, what, when and from where. Denied attempts are included.')}
    <div class="row gap-md" style="margin-bottom:12px"><select class="select" data-who style="width:200px"><option value="">Everyone</option>${[...new Set(entries.map((e) => e.actor))].map((a) => html`<option>${a}</option>`)}</select>
      <div class="input-icon grow" style="max-width:360px">${icon('search', 'sm')}<input class="input" placeholder="Filter by path, method or status" data-q></div><span class="muted body-sm">${entries.length} entries · ${users.length} people</span></div>
    <section class="card grow"><div class="card-body flush scroll grow" data-table></div></section>`);
  const draw = () => {
    const rows = entries.filter((e) => (!who || e.actor === who) && (!q || `${e.method} ${e.path} ${e.status} ${e.detail ?? ''}`.toLowerCase().includes(q))).slice(0, 500);
    render($('[data-table]', page), html`<table class="table"><thead><tr><th>When</th><th>Who</th><th>Role</th><th>Action</th><th>Path</th><th>Result</th><th>IP</th></tr></thead><tbody>
      ${rows.map((e) => html`<tr><td title="${e.ts}">${fmtDate(e.ts)}</td><td>${e.actor}</td><td class="muted">${ROLE[e.role] ?? e.role}</td><td class="mono-sm">${e.method}</td><td class="mono-sm truncate" style="max-width:420px">${e.path}${e.detail ? html` <span class="muted">· ${e.detail}</span>` : ''}</td>
        <td>${badge(String(e.status), e.status >= 400 ? 'fail' : 'pass')}</td><td class="muted mono-sm">${e.ip ?? ''}</td></tr>`)}</tbody></table>`);
  };
  draw();
  $('[data-who]', page).addEventListener('change', (e) => { who = e.target.value; draw(); });
  $('[data-q]', page).addEventListener('input', debounce((e) => { q = e.target.value.toLowerCase(); draw(); }, 150));
}

// ── Single sign-on ──────────────────────────────────────────────────
const SSO_KINDS = [['google', 'Google'], ['entra', 'Microsoft Entra ID'], ['okta', 'Okta'], ['oidc', 'Other OpenID Connect provider']];
const SSO_HELP = {
  google: 'Google Cloud console › APIs & Services › Credentials › OAuth client ID (Web application). Google sends no groups: restrict by domain and set roles with rules on email.',
  entra: 'Entra admin center › App registrations › New registration (single tenant), Web redirect URI below, a client secret, and the tenant id from Overview. For roles, add app roles or the groups claim (Token configuration) and map "roles" or "groups".',
  okta: 'Okta admin › Applications › Create App Integration › OIDC, Web Application. For roles add a groups claim to the authorization server and the "groups" scope here.',
  oidc: 'Any OpenID Connect provider with discovery (/.well-known/openid-configuration), e.g. Keycloak, Auth0, Authentik, PingFederate.',
};
async function ssoPage(page) {
  const projects = (await api('/projects').catch(() => ({ projects: [] }))).projects;
  let base = '';
  const draw = async () => {
    const d = await api('/sso');
    base = d.redirectBase;
    const redirect = (id) => `${d.redirectBase}/api/auth/sso/${id}/callback`;
    render(page, html`${head('Single sign-on', 'Let people sign in with Google, Microsoft Entra ID, Okta or another OpenID Connect provider, with roles from their groups.', html`<button class="btn primary" data-add>${icon('add', 'sm')} Add provider</button>`)}
      <div class="col gap-md scroll grow">
      ${d.providers.length ? d.providers.map((p) => html`<section class="card"><div class="card-head">${icon('key', 'sm')}<div class="col grow" style="gap:0"><span class="h-sm">${p.name}</span><span class="muted body-sm">${SSO_KINDS.find((k) => k[0] === p.kind)[1]} · ${p.issuer}</span></div>
          ${p.enabled ? badge('on', 'pass') : badge('off', 'muted')}
          <button class="btn sm" data-test="${p.id}">${icon('network_check', 'sm')} Test</button><button class="btn sm" data-edit="${p.id}">${icon('edit', 'sm')} Edit</button><button class="btn ghost icon-only sm" data-del="${p.id}" aria-label="Delete ${p.name}">${icon('delete', 'sm')}</button></div>
        <div class="card-body"><dl class="kv">
          <dt>Redirect URI</dt><dd class="mono-sm">${redirect(p.id)}</dd>
          <dt>Client</dt><dd class="mono-sm">${p.clientId}${p.hasSecret ? ' · secret stored' : ' · public client (PKCE)'}</dd>
          <dt>Sessions</dt><dd>Sign-ins last ${p.sessionHours} h · API tokens pause ${p.tokenDays ? `after ${p.tokenDays} days without a sign-in here` : 'never'}</dd>
          <dt>Who can sign in</dt><dd>${p.allowedDomains.length ? `Verified emails at ${p.allowedDomains.join(', ')}` : 'Anyone the provider signs in'}${p.autoCreate ? '; accounts are created on first sign-in' : '; existing TestForge accounts only'}</dd>
          <dt>Roles</dt><dd>${p.rules.length ? p.rules.map((r) => html`<span class="chip" style="margin-right:4px">${r.claim} = ${r.value} → ${ROLE[r.role]}</span>`) : ''} ${p.defaultRole === 'none' ? 'Nobody else' : `Otherwise ${ROLE[p.defaultRole]}`}${p.syncRole === 'always' ? ' · updated at every sign-in' : ' · set when the account is created'}</dd>
        </dl></div></section>`) : html`<section class="card">${empty('key', 'No sign-on providers', 'Add one to let people use their organization account. Password sign-in keeps working.')}</section>`}
      <section class="card"><div class="card-head">${icon('password', 'sm')}<span class="h-sm grow">Password sign-in</span></div><div class="card-body col gap-sm">
        <label class="check"><input type="radio" name="pl" value="all" ${d.passwordLogin === 'all' ? 'checked' : ''}> Everyone can still sign in with a password</label>
        <label class="check"><input type="radio" name="pl" value="admins" ${d.passwordLogin === 'admins' ? 'checked' : ''}> Only admins (a way in if the provider is down); everyone else uses single sign-on</label>
        <p class="muted body-sm" style="margin:0">Service tokens (CI, MCP) are not affected. Redirect URIs use <code>TF_PUBLIC_URL</code> when it is set.</p></div></section></div>`);
  };
  const form = async (p) => {
    const kind = p?.kind ?? 'google';
    const fields = (k) => [
      ...(p ? [] : [{ name: 'kind', label: 'Provider', type: 'select', value: k, options: SSO_KINDS }]),
      { name: 'name', label: 'Button label', value: p?.name ?? SSO_KINDS.find((x) => x[0] === k)[1], hint: 'Shown as "Sign in with …"' },
      ...(p ? [] : [{ name: 'id', label: 'Id', value: k, mono: true, hint: 'Part of the redirect URI; cannot change later' }]),
      ...(k === 'entra' ? [{ name: 'tenant', label: 'Directory (tenant) id', value: p?.tenant, mono: true, required: true }] : []),
      ...(k === 'okta' ? [{ name: 'domain', label: 'Okta domain', value: p?.domain, placeholder: 'acme.okta.com', required: true }, { name: 'authServer', label: 'Authorization server', value: p?.authServer ?? 'default', hint: 'Empty: the org server (no custom group claims)' }] : []),
      ...(k === 'oidc' ? [{ name: 'issuer', label: 'Issuer URL', value: p?.issuer, placeholder: 'https://sso.acme.com/realms/acme', required: true }] : []),
      { name: 'clientId', label: 'Client id', value: p?.clientId, mono: true, required: true },
      { name: 'clientSecret', label: 'Client secret', type: 'password', placeholder: p?.hasSecret ? 'Stored; type to replace' : 'Encrypted at rest', hint: 'Leave empty for a public client (PKCE only)' },
      { name: 'scopes', label: 'Scopes', value: (p?.scopes ?? ['openid', 'email', 'profile']).join(' '), mono: true },
      { name: 'allowedDomains', label: 'Allowed email domains', value: (p?.allowedDomains ?? []).join(', '), placeholder: 'acme.com', hint: 'Empty: anyone the provider signs in' },
      { name: 'defaultRole', label: 'Role when no rule matches', type: 'select', value: p?.defaultRole ?? 'viewer', options: [['viewer', 'Viewer'], ['runner', 'QA engineer'], ['admin', 'Admin'], ['none', 'Not allowed in']] },
      { name: 'rules', label: 'Role rules', type: 'textarea', rows: 3, mono: true, full: true, value: (p?.rules ?? []).map((r) => `${r.claim}=${r.value} -> ${r.role}`).join('\n'), placeholder: 'groups=qa-leads -> admin\ngroups=qa-* -> runner\nemail=*@contractor.com -> viewer', hint: 'One per line: claim=value -> viewer | runner | admin. * matches anything; the highest matching role wins.' },
      { name: 'defaultProjects', label: 'Projects for new accounts', value: (p?.defaultProjects ?? ['*']).join(', '), hint: `* = all, or ids: ${projects.map((x) => x.id).join(', ')}` },
      { name: 'autoCreate', label: 'Create accounts on first sign-in', type: 'switch', value: p?.autoCreate ?? true },
      { name: 'syncRole', label: 'Update the role at every sign-in', type: 'switch', value: p?.syncRole === 'always', hint: 'Off: rules only set the role of new accounts' },
      { name: 'sessionHours', label: 'Sign-in lasts (hours)', type: 'number', value: p?.sessionHours ?? 12, hint: '1–168. Then the provider is asked again, so someone it no longer accepts is out' },
      { name: 'tokenDays', label: 'Pause API tokens after (days)', type: 'number', value: p?.tokenDays ?? 30, hint: 'Without a sign-in through this provider. 0 = never. Not for people who may still use a password' },
      ...(k === 'entra' ? [{ name: 'trustEmail', label: 'Trust the email Entra sends', type: 'switch', value: !!p?.trustEmail, hint: 'Entra does not mark emails verified. Only for single-tenant apps whose users cannot change their email.' }] : []),
      { name: 'enabled', label: 'Show on the sign-in page', type: 'switch', value: p?.enabled ?? true },
    ];
    const toBody = (v) => ({
      ...v, syncRole: v.syncRole ? 'always' : 'create', sessionHours: Number(v.sessionHours), tokenDays: Number(v.tokenDays),
      rules: String(v.rules ?? '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
        const m = /^([^=\s]+)\s*=\s*(.+?)\s*->\s*(viewer|runner|admin)$/i.exec(l);
        if (!m) throw new Error(`Rule "${l}": write claim=value -> role`);
        return { claim: m[1], value: m[2], role: m[3].toLowerCase() };
      }),
    });
    const open = (k) => modal({
      title: p ? `Edit ${p.name}` : 'Add sign-on provider', wide: true,
      body: html`<div class="callout info">${icon('info')}<span class="body-sm">${SSO_HELP[k]} Redirect URI to register: <code>${base}/api/auth/sso/${p?.id ?? '<id>'}/callback</code>.</span></div>`,
      fields: fields(k), submitLabel: p ? 'Save' : 'Add provider',
      onMount: (f) => f.elements.kind?.addEventListener('change', (e) => { const k2 = e.target.value; f.querySelector('[data-x]').click(); open(k2).then(done); }),
      onSubmit: (v) => (p ? api(`/sso/providers/${p.id}`, { method: 'PUT', body: toBody(v) }) : api('/sso/providers', { method: 'POST', body: toBody(v) })),
    });
    const done = (r) => { if (r) { toast(p ? 'Provider saved' : 'Provider added: register the redirect URI at the provider, then Test', 'ok'); draw(); } };
    open(kind).then(done);
  };
  page.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-add],[data-edit],[data-test],[data-del]');
    if (!t) return;
    if (t.dataset.add !== undefined) return form();
    const d = await api('/sso');
    const p = d.providers.find((x) => x.id === (t.dataset.edit ?? t.dataset.test ?? t.dataset.del));
    if (t.dataset.edit) return form(p);
    if (t.dataset.test) return busy(t, async () => { const r = await api(`/sso/providers/${p.id}/test`, { method: 'POST' }); toast(html`Discovery OK: ${r.issuer}${r.pkce === false ? ' (no PKCE S256 advertised)' : ''}`, 'ok'); });
    if (t.dataset.del && await confirmDialog(`Delete ${p.name}?`, 'People who only sign in with it lose access until an admin sets a password for them. Their accounts are kept.', { confirmLabel: 'Delete' })) {
      await api(`/sso/providers/${p.id}`, { method: 'DELETE' }); draw();
    }
  });
  page.addEventListener('change', async (e) => {
    if (e.target.name !== 'pl') return;
    try { await api('/sso/settings', { method: 'PUT', body: { passwordLogin: e.target.value } }); toast('Saved', 'ok'); }
    catch (err) { toast(err.message, 'error'); }
    draw();
  });
  await draw();
}

// Connection checks: every integration's read-only sign-in check in one place. Checks that send a message or make a
// paid AI request run only from their own button.
async function checksPage(page) {
  let list = await api('/selftest');
  const draw = () => {
    const groups = [...new Set(list.map((c) => c.group))];
    const failing = list.filter((c) => c.configured && c.last?.level === 'fail').length;
    render(page, html`${head('Connection checks', 'Sign in to each integration and read what TestForge needs, without changing anything. Scheduled runs tell admins when a check starts failing.', html`<button class="btn primary" data-run-all>${icon('play_arrow', 'sm')} Run all checks</button>`)}
      <div class="col gap-md scroll grow">
      ${failing ? html`<div class="callout error" style="flex-shrink:0">${icon('error')}<span>${failing} check${failing > 1 ? 's' : ''} failed the last time ${failing > 1 ? 'they' : 'it'} ran.</span></div>` : ''}
      ${groups.map((g) => html`<section class="card" style="flex-shrink:0"><div class="card-head"><span class="h-sm grow">${g}</span></div><div class="card-body col gap-md">
        ${list.filter((c) => c.group === g).map((c) => html`<div class="col gap-sm" data-row="${c.id}" style="flex-shrink:0;border-bottom:1px solid var(--outline-variant);padding-bottom:12px">
          <div class="row gap-sm"><span class="grow col" style="gap:0"><span class="label-lg">${c.name}</span>
            <span class="muted body-sm">${!c.configured ? 'Not set up' : c.sends ? 'Sends a test message or makes a request: only runs from its button' : 'Read-only'}</span></span>
            ${c.last ? checkBadge(c.last.level) : badge(c.configured ? 'not checked' : 'off', 'muted')}
            <button class="btn sm" data-run="${c.id}">${icon(c.sends ? 'send' : 'network_check', 'sm')} ${c.sends ? 'Send test' : 'Check'}</button></div>
          ${c.last ? checkResult(c.last) : ''}</div>`)}
      </div></section>`)}</div>`);
  };
  draw();
  page.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.run) {
      const c = list.find((x) => x.id === b.dataset.run);
      if (c.sends && !(await confirmDialog(`Test ${c.name}?`, c.group === 'AI' ? 'This sends one short request to the provider (a few tokens).' : 'This posts a test message to the channel.', { confirmLabel: 'Send test', danger: false }))) return;
      const r = await busy(b, () => api(`/selftest/${c.id}`, { method: 'POST' }));
      if (r) { c.last = r; draw(); }
    }
    if ('runAll' in b.dataset) {
      const r = await busy(b, () => api('/selftest', { method: 'POST' }));
      if (r) { list = await api('/selftest'); draw(); toast(r.level === 'ok' ? `All ${r.results.length} checks passed` : r.level === 'warn' ? 'Checks passed with warnings' : 'Some checks failed', r.level === 'fail' ? 'error' : r.level === 'warn' ? 'warning' : 'success'); }
    }
  };
}

const PAGES = { '/checks': checksPage, '/overview': overview, '/projects': projectsPage, '/team': teamPage, '/assignments': assignmentsPage, '/audit': auditPage, '/sso': ssoPage };
boot();
