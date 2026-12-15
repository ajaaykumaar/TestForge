// TestForge Admin console (its own port): people and access, every project's health, what each QA is
// working on, story assignments (written back to Jira / GitHub) and the audit trail. Admins only.
import { $, $$, api, html, icon, render, raw, toast, busy, empty, loading, badge, fmtAgo, fmtDate, fmtPct, initials, modal, drawer, confirmDialog, onUnauthorized, debounce } from './lib.js';
import { stackedColumns, wireTooltips } from './charts.js';

const root = document.getElementById('app');
const ROLE = { admin: 'Admin', runner: 'QA engineer', viewer: 'Viewer' };
const PLATFORM = { web: 'Web', android: 'Android', ios: 'iOS' };
const NAV = [
  ['/overview', 'Overview', 'dashboard'],
  ['/projects', 'Projects', 'folder'],
  ['/team', 'Team & access', 'group'],
  ['/assignments', 'Assignments', 'assignment_ind'],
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

const PAGES = { '/overview': overview, '/projects': projectsPage, '/team': teamPage, '/assignments': assignmentsPage, '/audit': auditPage };
boot();
